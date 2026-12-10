import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Account, Client, type Harness, key, startHarness, stopReplSet, waitFor } from './harness.js';

let h: Harness;
let c: Client;
let alice: Account;
let ben: Account;
let dave: Account;
let groupId: string;
let daveGroupId: string;
let daveEntryId: string;

beforeAll(async () => {
  h = await startHarness();
  c = new Client(h.api);
  alice = await c.signUp('Alice');
  ben = await c.signUp('Ben');
  dave = await c.signUp('Dave');

  groupId = (await c.call('POST', '/groups', { token: alice.token, key: key(), body: { name: 'Dublin Flat' } })).body.groupId;
  await c.invite(alice, groupId, ben);

  daveGroupId = (await c.call('POST', '/groups', { token: dave.token, key: key(), body: { name: 'Dave Only' } })).body.groupId;
  daveEntryId = (
    await c.call('POST', `/groups/${daveGroupId}/expenses`, {
      token: dave.token,
      key: key(),
      body: { title: 'Secret', category: 'OTHER', amountMinor: 500, occurredOn: '2026-12-01', expectedVersion: 0 },
    })
  ).body.entryId;
});

afterAll(async () => {
  await h?.close();
  await stopReplSet();
});

const expense = (over: Record<string, unknown> = {}) => ({
  title: 'Milk',
  category: 'GROCERIES',
  amountMinor: 250,
  occurredOn: '2026-12-05',
  expectedVersion: 1,
  ...over,
});

describe('identity', () => {
  it('rejects duplicate emails, short passwords and unknown fields', async () => {
    const dup = await c.call('POST', '/auth/register', {
      body: { email: ' ALICE@example.test ', password: 'another long password', displayName: 'A2' },
    });
    // Leading spaces fail the email format; the trimmed, lowercased duplicate conflicts.
    expect(dup.status).toBe(400);
    const dup2 = await c.call('POST', '/auth/register', {
      body: { email: 'ALICE@example.test', password: 'another long password', displayName: 'A2' },
    });
    expect(dup2.status).toBe(409);
    expect(dup2.body.code).toBe('ALREADY_EXISTS');

    const short = await c.call('POST', '/auth/register', { body: { email: 'x@example.test', password: 'short', displayName: 'X' } });
    expect(short.status).toBe(400);

    const extra = await c.call('POST', '/auth/register', {
      body: { email: 'y@example.test', password: 'a long enough password', displayName: 'Y', admin: true },
    });
    expect(extra.status).toBe(400);
    expect(extra.body).toMatchObject({ code: 'INVALID_REQUEST', requestId: expect.stringMatching(/^req_/) });
  });

  it('gives one generic answer for wrong passwords and unknown accounts', async () => {
    const wrong = await c.call('POST', '/auth/login', { body: { email: 'alice@example.test', password: 'definitely not it!!' } });
    const unknown = await c.call('POST', '/auth/login', { body: { email: 'nobody@example.test', password: 'definitely not it!!' } });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.message).toBe(unknown.body.message);
    expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('never stores the password or the raw session token', async () => {
    const user = await h.ctx.cols.users.findOne({ _id: alice.userId });
    expect(user?.passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(JSON.stringify(user)).not.toContain('correct horse');
    const sessions = await h.ctx.cols.sessions.find({ userId: alice.userId }).toArray();
    expect(sessions.some((s) => JSON.stringify(s).includes(alice.token))).toBe(false);
  });

  it('revokes the session on logout', async () => {
    const temp = await c.signUp('Temp');
    expect((await c.call('DELETE', '/auth/session', { token: temp.token })).status).toBe(204);
    expect((await c.call('GET', '/me', { token: temp.token })).status).toBe(401);
  });

  it('requires a session on every non-auth route', async () => {
    for (const [method, url] of [
      ['GET', '/me'],
      ['GET', '/home'],
      ['GET', `/groups/${groupId}`],
      ['POST', `/groups/${groupId}/settlements`],
    ] as const) {
      expect((await c.call(method, url)).status).toBe(401);
      expect((await c.call(method, url, { token: 'not-a-real-token-123456789' })).status).toBe(401);
    }
  });
});

describe('group boundaries', () => {
  it('hides other groups from outsiders with 404', async () => {
    expect((await c.call('GET', `/groups/${groupId}`, { token: dave.token })).status).toBe(404);
    expect((await c.call('GET', `/groups/${groupId}/balances`, { token: dave.token })).status).toBe(404);
    expect((await c.call('GET', `/home?groupId=${groupId}`, { token: dave.token })).status).toBe(404);
    expect((await c.call('PUT', '/me/default-group', { token: dave.token, body: { groupId } })).status).toBe(404);
    const write = await c.call('POST', `/groups/${groupId}/expenses`, { token: dave.token, key: key(), body: expense() });
    expect(write.status).toBe(404);
  });

  it('returns 404 for an entry of another group read through a valid group, and audits the denial', async () => {
    const res = await c.call('GET', `/groups/${groupId}/entries/${daveEntryId}`, { token: alice.token });
    expect(res.status).toBe(404);
    const requestId = res.headers['x-request-id'] as string;
    const event = await waitFor(() => h.ctx.cols.auditEvents.findOne({ requestId }));
    expect(event).toMatchObject({ actorId: alice.userId, action: 'getEntry', outcome: 'DENIED', httpStatus: 404, groupId, resourceId: daveEntryId });
  });

  it('lets only the owner invite', async () => {
    const res = await c.call('POST', `/groups/${groupId}/invitations`, { token: ben.token });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('consumes an invitation once and rejects existing members', async () => {
    const inv = await c.call('POST', `/groups/${groupId}/invitations`, { token: alice.token });
    const already = await c.call('POST', '/memberships', { token: ben.token, body: { inviteToken: inv.body.inviteToken } });
    expect(already.status).toBe(409);
    const ok = await c.call('POST', '/memberships', { token: dave.token, body: { inviteToken: inv.body.inviteToken } });
    expect(ok.status).toBe(201);
    const eve = await c.signUp('Eve');
    const reused = await c.call('POST', '/memberships', { token: eve.token, body: { inviteToken: inv.body.inviteToken } });
    expect(reused.status).toBe(404);
    // Dave's first group stays his default.
    expect((await c.call('GET', '/me', { token: dave.token })).body.defaultGroupId).toBe(daveGroupId);
  });
});

describe('expense validation', () => {
  const post = (body: unknown, k: string | null = key()) =>
    c.call('POST', `/groups/${groupId}/expenses`, { token: alice.token, body, ...(k ? { key: k } : {}) });

  it('requires a UUID Idempotency-Key', async () => {
    expect((await post(expense(), null)).status).toBe(400);
    expect((await post(expense(), 'not-a-uuid')).status).toBe(400);
  });

  it('maps business rules to 422 codes', async () => {
    expect((await post(expense({ amountMinor: 0 }))).body.code).toBe('INVALID_AMOUNT');
    expect((await post(expense({ amountMinor: 100_000_001 }))).body.code).toBe('INVALID_AMOUNT');
    expect((await post(expense({ occurredOn: '2026-02-30' }))).body.code).toBe('INVALID_DATE');
    expect((await post(expense({ occurredOn: '2999-01-01' }))).body.code).toBe('INVALID_DATE');
    expect((await post(expense({ participantIds: [] }))).body.code).toBe('INVALID_PARTICIPANTS');
    expect((await post(expense({ participantIds: null }))).body.code).toBe('INVALID_PARTICIPANTS');
    expect((await post(expense({ participantIds: [alice.userId, alice.userId] }))).body.code).toBe('INVALID_PARTICIPANTS');
    const outsider = await post(expense({ participantIds: [alice.userId, 'u_nobody'], expectedVersion: 2 }));
    expect(outsider.status).toBe(422);
    expect(outsider.body.code).toBe('INVALID_PARTICIPANTS');
  });

  it('rejects wrong types and unknown fields with 400', async () => {
    expect((await post(expense({ amountMinor: '250' }))).status).toBe(400);
    expect((await post(expense({ amountMinor: 2.5 }))).status).toBe(400);
    expect((await post(expense({ paidBy: ben.userId }))).status).toBe(400);
    const q = await c.call('GET', `/groups/${groupId}/balances?debug=1`, { token: alice.token });
    expect(q.status).toBe(400);
  });

  it('rejects a stale expected version', async () => {
    const res = await post(expense({ expectedVersion: 0 }));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('STALE_VERSION');
  });

  it('lets the payer exclude themselves', async () => {
    const group = await c.call('GET', `/groups/${groupId}`, { token: alice.token });
    const res = await post(expense({ participantIds: [ben.userId], expectedVersion: group.body.version }));
    expect(res.status).toBe(201);
    expect(res.body.shares).toEqual([{ userId: ben.userId, amountMinor: 250 }]);
  });

  it('rejects self-settlement with 422', async () => {
    const res = await c.call('POST', `/groups/${groupId}/settlements`, {
      token: alice.token,
      key: key(),
      body: { toUserId: alice.userId, expectedVersion: 1, expectedAmountMinor: 1 },
    });
    expect(res.status).toBe(422);
  });
});
