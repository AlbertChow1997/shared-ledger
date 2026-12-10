import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Account, Client, type Harness, key, startHarness, stopReplSet } from './harness.js';

let h: Harness;
let c: Client;
let alice: Account;
let ben: Account;
let chloe: Account;
let groupId: string;

beforeAll(async () => {
  h = await startHarness();
  c = new Client(h.api);
  // Registration order fixes ID order, so Alice takes the extra cent as in the README.
  alice = await c.signUp('Alice');
  ben = await c.signUp('Ben');
  chloe = await c.signUp('Chloe');
});

afterAll(async () => {
  await h?.close();
  await stopReplSet();
});

describe('README walkthrough', () => {
  it('step 1: shows an empty home, then creates and joins Dublin Flat', async () => {
    const empty = await c.call('GET', '/home', { token: alice.token });
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ groups: [], defaultGroupId: null, activeGroupId: null, balances: null, recent: [] });

    const created = await c.call('POST', '/groups', { token: alice.token, key: key(), body: { name: 'Dublin Flat' } });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: 'Dublin Flat', currency: 'EUR', ownerId: alice.userId, version: 0 });
    groupId = created.body.groupId;

    await c.invite(alice, groupId, ben);
    const joined = await c.invite(alice, groupId, chloe);
    expect(joined.version).toBe(2);
    expect(joined.members.map((m: { displayName: string }) => m.displayName)).toEqual(['Alice', 'Ben', 'Chloe']);

    for (const who of [alice, ben, chloe]) {
      const me = await c.call('GET', '/me', { token: who.token });
      expect(me.body.defaultGroupId).toBe(groupId);
    }
  });

  it('step 2: Alice records €10.00 groceries split among everyone', async () => {
    const res = await c.call('POST', `/groups/${groupId}/expenses`, {
      token: alice.token,
      key: key(),
      body: { title: 'Groceries', category: 'GROCERIES', amountMinor: 1000, occurredOn: '2026-12-08', expectedVersion: 2 },
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ type: 'EXPENSE', version: 3, paidBy: alice.userId, createdBy: alice.userId, amountMinor: 1000 });
    expect(res.body.shares).toEqual([
      { userId: alice.userId, amountMinor: 334 },
      { userId: ben.userId, amountMinor: 333 },
      { userId: chloe.userId, amountMinor: 333 },
    ]);
  });

  it('step 3: Ben records a €4.00 bus fare for Alice and himself', async () => {
    const res = await c.call('POST', `/groups/${groupId}/expenses`, {
      token: ben.token,
      key: key(),
      body: {
        title: 'Bus',
        category: 'TRANSPORT',
        amountMinor: 400,
        occurredOn: '2026-12-09',
        participantIds: [alice.userId, ben.userId],
        expectedVersion: 3,
      },
    });
    expect(res.status).toBe(201);
    expect(res.body.version).toBe(4);
    expect(res.body.shares).toEqual([
      { userId: alice.userId, amountMinor: 200 },
      { userId: ben.userId, amountMinor: 200 },
    ]);

    // Chloe can read the fare but owes nothing for it.
    const read = await c.call('GET', `/groups/${groupId}/entries/${res.body.entryId}`, { token: chloe.token });
    expect(read.status).toBe(200);
    expect(read.body.title).toBe('Bus');

    const balances = await c.call('GET', `/groups/${groupId}/balances`, { token: ben.token });
    expect(balances.body).toEqual({
      groupId,
      version: 4,
      currency: 'EUR',
      debts: [
        { fromUserId: ben.userId, toUserId: alice.userId, amountMinor: 133 },
        { fromUserId: chloe.userId, toUserId: alice.userId, amountMinor: 333 },
      ],
      myPayableMinor: 133,
      myReceivableMinor: 0,
    });
  });

  let settlementKey: string;
  let settlement: Record<string, unknown>;

  it('step 4: Ben settles €1.33 with Alice', async () => {
    settlementKey = key();
    const res = await c.call('POST', `/groups/${groupId}/settlements`, {
      token: ben.token,
      key: settlementKey,
      body: { toUserId: alice.userId, expectedVersion: 4, expectedAmountMinor: 133 },
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ type: 'SETTLEMENT', version: 5, fromUserId: ben.userId, toUserId: alice.userId, amountMinor: 133 });
    settlement = res.body;

    const balances = await c.call('GET', `/groups/${groupId}/balances`, { token: ben.token });
    expect(balances.body.debts).toEqual([{ fromUserId: chloe.userId, toUserId: alice.userId, amountMinor: 333 }]);
    expect(balances.body.myPayableMinor).toBe(0);

    const page = await c.call('GET', `/groups/${groupId}/entries`, { token: chloe.token });
    expect(page.body.items.map((e: { type: string; version: number }) => [e.type, e.version])).toEqual([
      ['SETTLEMENT', 5],
      ['EXPENSE', 4],
      ['EXPENSE', 3],
    ]);
    expect(page.body.nextCursor).toBeNull();

    const home = await c.call('GET', '/home', { token: chloe.token });
    expect(home.body.activeGroupId).toBe(groupId);
    expect(home.body.balances.myPayableMinor).toBe(333);
    expect(home.body.recent).toHaveLength(3);
  });

  it('replays a retried settlement and refuses to clear the same debt twice', async () => {
    const body = { toUserId: alice.userId, expectedVersion: 4, expectedAmountMinor: 133 };
    const replay = await c.call('POST', `/groups/${groupId}/settlements`, { token: ben.token, key: settlementKey, body });
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body).toEqual(settlement);

    const reused = await c.call('POST', `/groups/${groupId}/settlements`, {
      token: ben.token,
      key: settlementKey,
      body: { ...body, expectedAmountMinor: 134 },
    });
    expect(reused.status).toBe(409);
    expect(reused.body.code).toBe('KEY_REUSED');

    const stale = await c.call('POST', `/groups/${groupId}/settlements`, { token: ben.token, key: key(), body });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('STALE_VERSION');

    const none = await c.call('POST', `/groups/${groupId}/settlements`, {
      token: ben.token,
      key: key(),
      body: { ...body, expectedVersion: 5 },
    });
    expect(none.status).toBe(409);
    expect(none.body.code).toBe('NO_DEBT');

    // Reversed direction: Alice owes Ben nothing either.
    const reversed = await c.call('POST', `/groups/${groupId}/settlements`, {
      token: alice.token,
      key: key(),
      body: { toUserId: ben.userId, expectedVersion: 5, expectedAmountMinor: 133 },
    });
    expect(reversed.body.code).toBe('NO_DEBT');
  });

  it('rejects a changed amount with DEBT_CHANGED', async () => {
    const res = await c.call('POST', `/groups/${groupId}/settlements`, {
      token: chloe.token,
      key: key(),
      body: { toUserId: alice.userId, expectedVersion: 5, expectedAmountMinor: 300 },
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('DEBT_CHANGED');
  });
});

describe('concurrency', () => {
  const settlementsFrom = async (userId: string) =>
    h.ctx.cols.entries.countDocuments({ groupId, type: 'SETTLEMENT', fromUserId: userId });

  it('identical concurrent settlements leave exactly one record', async () => {
    const k = key();
    const body = { toUserId: alice.userId, expectedVersion: 5, expectedAmountMinor: 333 };
    const results = await Promise.all([
      c.call('POST', `/groups/${groupId}/settlements`, { token: chloe.token, key: k, body }),
      c.call('POST', `/groups/${groupId}/settlements`, { token: chloe.token, key: k, body }),
    ]);
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    expect(results.filter((r) => r.headers['idempotency-replayed'] === 'true')).toHaveLength(1);
    expect(results[0]!.body.entryId).toBe(results[1]!.body.entryId);
    expect(await settlementsFrom(chloe.userId)).toBe(1);
  });

  it('concurrent settlements with different keys: one succeeds, one conflicts', async () => {
    const exp = await c.call('POST', `/groups/${groupId}/expenses`, {
      token: alice.token,
      key: key(),
      body: { title: 'Cleaning', category: 'OTHER', amountMinor: 900, occurredOn: '2026-12-10', expectedVersion: 6 },
    });
    expect(exp.status).toBe(201);
    const body = { toUserId: alice.userId, expectedVersion: 7, expectedAmountMinor: 300 };
    const before = await settlementsFrom(ben.userId);
    const results = await Promise.all([
      c.call('POST', `/groups/${groupId}/settlements`, { token: ben.token, key: key(), body }),
      c.call('POST', `/groups/${groupId}/settlements`, { token: ben.token, key: key(), body }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await settlementsFrom(ben.userId)).toBe(before + 1);
  });
});

describe('roster changes', () => {
  it('keeps past shares and invalidates a preview taken before a new member joined', async () => {
    const group = await c.call('GET', `/groups/${groupId}`, { token: alice.token });
    const versionBefore = group.body.version as number;
    const dana = await c.signUp('Dana');
    await c.invite(alice, groupId, dana);

    const old = await c.call('POST', `/groups/${groupId}/expenses`, {
      token: alice.token,
      key: key(),
      body: { title: 'Rent', category: 'RENT', amountMinor: 1200, occurredOn: '2026-12-10', expectedVersion: versionBefore },
    });
    expect(old.status).toBe(409);
    expect(old.body.code).toBe('STALE_VERSION');

    const page = await c.call('GET', `/groups/${groupId}/entries?type=EXPENSE&limit=100`, { token: dana.token });
    const groceries = page.body.items.find((e: { title: string }) => e.title === 'Groceries');
    expect(groceries.shares).toHaveLength(3); // Dana is not added to a past bill
    // Dana can read history from before she joined.
    expect(page.body.items.length).toBeGreaterThanOrEqual(3);

    const fresh = await c.call('POST', `/groups/${groupId}/expenses`, {
      token: alice.token,
      key: key(),
      body: { title: 'Rent', category: 'RENT', amountMinor: 1200, occurredOn: '2026-12-10', expectedVersion: versionBefore + 1 },
    });
    expect(fresh.status).toBe(201);
    expect(fresh.body.shares).toHaveLength(4);
  });
});

describe('pagination', () => {
  it('a cursor ignores entries added after the first page and never repeats', async () => {
    const solo = await c.call('POST', '/groups', { token: alice.token, key: key(), body: { name: 'Solo' } });
    const gid = solo.body.groupId as string;
    for (let v = 0; v < 5; v++) {
      const r = await c.call('POST', `/groups/${gid}/expenses`, {
        token: alice.token,
        key: key(),
        body: { title: `Item ${v + 1}`, category: 'OTHER', amountMinor: 100, occurredOn: '2026-12-01', expectedVersion: v },
      });
      expect(r.status).toBe(201);
    }

    const p1 = await c.call('GET', `/groups/${gid}/entries?limit=2`, { token: alice.token });
    expect(p1.body.items.map((e: { version: number }) => e.version)).toEqual([5, 4]);
    expect(p1.body.nextCursor).toEqual(expect.any(String));

    await c.call('POST', `/groups/${gid}/expenses`, {
      token: alice.token,
      key: key(),
      body: { title: 'Late', category: 'OTHER', amountMinor: 100, occurredOn: '2026-12-01', expectedVersion: 5 },
    });

    const p2 = await c.call('GET', `/groups/${gid}/entries?limit=2&cursor=${encodeURIComponent(p1.body.nextCursor)}`, { token: alice.token });
    expect(p2.body.items.map((e: { version: number }) => e.version)).toEqual([3, 2]);
    const p3 = await c.call('GET', `/groups/${gid}/entries?limit=2&cursor=${encodeURIComponent(p2.body.nextCursor)}`, { token: alice.token });
    expect(p3.body.items.map((e: { version: number }) => e.version)).toEqual([1]);
    expect(p3.body.nextCursor).toBeNull();

    // A cursor is bound to its filters.
    const mismatch = await c.call('GET', `/groups/${gid}/entries?limit=2&type=EXPENSE&cursor=${encodeURIComponent(p1.body.nextCursor)}`, {
      token: alice.token,
    });
    expect(mismatch.status).toBe(400);

    const refreshed = await c.call('GET', `/groups/${gid}/entries?limit=1`, { token: alice.token });
    expect(refreshed.body.items[0].version).toBe(6);
  });
});
