import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditExporter } from '../src/services/audit-exporter.js';
import { AUDIT_TOKEN, type Account, Client, type Harness, MONITOR_TOKEN, key, startHarness, stopReplSet, waitFor } from './harness.js';

let h: Harness;
let c: Client;
let alice: Account;
let groupId: string;
let expenseRequestId: string;

const silent = Fastify({ logger: false }).log;

beforeAll(async () => {
  h = await startHarness();
  c = new Client(h.api);
  alice = await c.signUp('Alice');
  groupId = (await c.call('POST', '/groups', { token: alice.token, key: key(), body: { name: 'Flat' } })).body.groupId;
  const res = await c.call('POST', `/groups/${groupId}/expenses`, {
    token: alice.token,
    key: key(),
    body: { title: 'Groceries', category: 'GROCERIES', amountMinor: 1234, occurredOn: '2026-12-08', expectedVersion: 0 },
  });
  expenseRequestId = res.headers['x-request-id'] as string;
  await c.call('GET', `/groups/${groupId}/balances`, { token: alice.token });
  await c.call('POST', '/auth/login', { body: { email: 'alice@example.test', password: 'wrong password here!!' } });
  await c.call('GET', '/no/such/route');
});

afterAll(async () => {
  await h?.close();
  await stopReplSet();
});

const ops = (url: string, token?: string) =>
  h.ops.inject({ method: 'GET', url, headers: token ? { authorization: `Bearer ${token}` } : {} });

describe('audit events', () => {
  it('records a successful write inside its own transaction, exactly once', async () => {
    const events = await h.ctx.cols.auditEvents.find({ requestId: expenseRequestId }).toArray();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'createExpense', outcome: 'SUCCESS', httpStatus: 201, actorId: alice.userId, groupId });
    expect(events[0]!.resourceId).toMatch(/^e_/);
  });

  it('records reads, failed logins and unrouted requests', async () => {
    const actions = await waitFor(async () => {
      const all = await h.ctx.cols.auditEvents.find().toArray();
      const set = new Set(all.map((e) => `${e.action}:${e.outcome}`));
      return set.has('getBalances:SUCCESS') && set.has('login:DENIED') && set.has('rejectedRequest:DENIED') ? set : null;
    });
    expect(actions.has('register:SUCCESS')).toBe(true);
    const failedLogin = await h.ctx.cols.auditEvents.findOne({ action: 'login', outcome: 'DENIED' });
    expect(failedLogin?.actorId).toBeNull();
  });

  it('exports JSONL without duplicates or sensitive data, even after a simulated crash', async () => {
    await waitFor(() => h.ctx.cols.auditEvents.findOne({ action: 'rejectedRequest' }));
    const exporter = new AuditExporter(h.ctx.cols, h.auditDir, silent);
    await exporter.drain();

    // Crash between flush and marking: events look pending again.
    await h.ctx.cols.auditEvents.updateMany({}, { $set: { exportedAt: null } });
    await new AuditExporter(h.ctx.cols, h.auditDir, silent).drain();

    const files = (await readdir(h.auditDir)).filter((f) => /^audit-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f));
    expect(files.length).toBeGreaterThan(0);
    const text = (await Promise.all(files.map((f) => readFile(join(h.auditDir, f), 'utf8')))).join('');
    const lines = text.trim().split('\n').map((l) => JSON.parse(l));
    const ids = lines.map((l) => l.eventId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(await h.ctx.cols.auditEvents.countDocuments());
    expect(await h.ctx.cols.auditEvents.countDocuments({ exportedAt: null })).toBe(0);

    for (const line of lines) {
      expect(Object.keys(line)).toEqual(['eventId', 'requestId', 'at', 'actorId', 'action', 'groupId', 'resourceId', 'outcome', 'httpStatus', 'durationMs']);
    }
    for (const secret of ['Groceries', '1234', 'alice@example.test', 'correct horse', alice.token, 'argon2']) {
      expect(text).not.toContain(secret);
    }
  });
});

describe('audit review endpoint', () => {
  it('accepts only the reviewer credential', async () => {
    expect((await ops('/internal/v1/audit-events')).statusCode).toBe(401);
    expect((await ops('/internal/v1/audit-events', alice.token)).statusCode).toBe(401);
    expect((await ops('/internal/v1/audit-events', MONITOR_TOKEN)).statusCode).toBe(403);
    const ok = await ops('/internal/v1/audit-events', AUDIT_TOKEN);
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
  });

  it('filters by actor, orders by time and pages with a bound cursor', async () => {
    const all = await h.ctx.cols.auditEvents.countDocuments({ actorId: alice.userId });
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string = `/internal/v1/audit-events?actorId=${alice.userId}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const page = (await ops(url, AUDIT_TOKEN)).json() as { items: Array<{ eventId: string; at: string; actorId: string }>; nextCursor: string | null };
      for (const e of page.items) expect(e.actorId).toBe(alice.userId);
      seen.push(...page.items.map((e) => e.eventId));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(all);
    expect(new Set(seen).size).toBe(all);

    const first = (await ops(`/internal/v1/audit-events?actorId=${alice.userId}&limit=1`, AUDIT_TOKEN)).json() as { nextCursor: string };
    const otherFilter = await ops(`/internal/v1/audit-events?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`, AUDIT_TOKEN);
    expect(otherFilter.statusCode).toBe(400);
  });

  it('rejects an inverted time range with 422 and audits the review itself', async () => {
    const res = await ops('/internal/v1/audit-events?from=2026-12-10T12:00:00Z&until=2026-12-10T11:00:00Z', AUDIT_TOKEN);
    expect(res.statusCode).toBe(422);
    const review = await waitFor(() => h.ctx.cols.auditEvents.findOne({ action: 'readAudit', actorId: 'svc_audit', outcome: 'SUCCESS' }));
    expect(review).toBeTruthy();
  });
});
