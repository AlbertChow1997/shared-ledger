import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totalsNarrative } from '../src/insights/narrative.js';
import { MODEL_TOKEN, startFakeModel } from './fake-model.js';
import { type Account, Client, type Harness, MONITOR_TOKEN, key, startHarness, stopReplSet, waitFor } from './harness.js';

let fake: Awaited<ReturnType<typeof startFakeModel>>;
let h: Harness;
let c: Client;
let alice: Account;
let ben: Account;
let groupId: string;

async function addExpense(who: Account, body: Record<string, unknown>) {
  const g = await c.call('GET', `/groups/${groupId}`, { token: who.token });
  const res = await c.call('POST', `/groups/${groupId}/expenses`, { token: who.token, key: key(), body: { ...body, expectedVersion: g.body.version } });
  expect(res.status).toBe(201);
  return res.body;
}

const insights = (asOf = '2026-12-10', who = alice) => c.call('GET', `/groups/${groupId}/insights?asOf=${asOf}`, { token: who.token });
const runCheck = () =>
  h.ops.inject({ method: 'POST', url: '/internal/v1/model-checks', headers: { authorization: `Bearer ${MONITOR_TOKEN}` }, payload: { suite: 'monthly-v1' } });

beforeAll(async () => {
  fake = await startFakeModel();
  h = await startHarness({ MODEL_BASE_URL: fake.url, MODEL_TOKEN, MODEL_TIMEOUT_MS: '300' });
  c = new Client(h.api);
  alice = await c.signUp('Alice');
  ben = await c.signUp('Ben');
  groupId = (await c.call('POST', '/groups', { token: alice.token, key: key(), body: { name: 'Report group' } })).body.groupId;
  await c.invite(alice, groupId, ben);
  for (const day of ['2026-09-05', '2026-10-05', '2026-11-05']) {
    await addExpense(alice, { title: 'Broadband', category: 'UTILITIES', amountMinor: 4500, occurredOn: day, recurringKey: 'internet' });
  }
  await addExpense(alice, { title: 'Groceries', category: 'GROCERIES', amountMinor: 1000, occurredOn: '2026-12-08' });
  await addExpense(ben, { title: 'Bus', category: 'TRANSPORT', amountMinor: 400, occurredOn: '2026-12-09', participantIds: [alice.userId, ben.userId] });
});

afterAll(async () => {
  await h?.close();
  await fake?.close();
  await stopReplSet();
});

describe('insights with a healthy model', () => {
  it('flags the missing broadband bill with verified totals (README step 5)', async () => {
    const res = await insights();
    expect(res.status).toBe(200);
    // A model version seen for the first time triggers a background check.
    const check = await waitFor(() => h.ctx.cols.modelChecks.findOne({}));
    expect(check).toMatchObject({ status: 'PASS', passed: 6 });
    expect(res.body).toEqual({
      groupId,
      version: expect.any(Number),
      asOf: '2026-12-10',
      totals: {
        fromDate: '2026-11-11',
        throughDate: '2026-12-10',
        currency: 'EUR',
        expenseCount: 2,
        totalMinor: 1400,
        categories: [
          { category: 'GROCERIES', totalMinor: 1000 },
          { category: 'TRANSPORT', totalMinor: 400 },
        ],
      },
      mode: 'MODEL',
      modelVersion: 'seasonal-median-v1',
      narrative: '2 expenses in the last 30 days totalled €14.00. Groceries led at €10.00.',
      reminders: [{ recurringKey: 'internet', expectedOn: '2026-12-05', graceDays: 3, historyMonths: 3 }],
      insufficientSeries: 0,
      reason: null,
    });
  });

  it('sends only pseudonymous dates and aggregates to the model, with its own credential', async () => {
    const res = await insights();
    const sent = fake.state.inferences.find((i) => i.headers['x-request-id'] === res.headers['x-request-id'])!;
    expect(sent.body).toEqual({
      asOf: '2026-12-10',
      totals: res.body.totals,
      series: [{ seriesId: 's1', dates: ['2026-09-05', '2026-10-05', '2026-11-05'] }],
    });
    const wire = JSON.stringify(sent.body);
    for (const secret of ['internet', 'Broadband', 'Groceries', alice.userId, ben.userId, groupId]) expect(wire).not.toContain(secret);
    expect(sent.headers.authorization).toBe(`Bearer ${MODEL_TOKEN}`);
    expect(sent.headers['x-request-id']).toBe(res.headers['x-request-id']);
  });

  it('first alerts on 9 December, not during the grace period', async () => {
    expect((await insights('2026-12-08')).body.reminders).toEqual([]);
    expect((await insights('2026-12-09')).body.reminders).toHaveLength(1);
  });

  it('excludes settlements from spending', async () => {
    const g = await c.call('GET', `/groups/${groupId}/balances`, { token: ben.token });
    const debt = g.body.debts.find((d: { fromUserId: string }) => d.fromUserId === ben.userId);
    const settle = await c.call('POST', `/groups/${groupId}/settlements`, {
      token: ben.token,
      key: key(),
      body: { toUserId: alice.userId, expectedVersion: g.body.version, expectedAmountMinor: debt.amountMinor },
    });
    expect(settle.status).toBe(201);
    expect((await insights()).body.totals.totalMinor).toBe(1400);
  });

  it('validates asOf and membership', async () => {
    expect((await insights('2999-01-01')).status).toBe(422);
    expect((await insights('2026-13-01')).status).toBe(422);
    const outsider = await c.signUp('Dave');
    expect((await insights('2026-12-10', outsider)).status).toBe(404);
    expect((await c.call('GET', `/groups/${groupId}/insights?debug=1`, { token: alice.token })).status).toBe(400);
  });
});

describe('fallback to totals only', () => {
  const expectTotalsOnly = (body: Record<string, any>, reason: string) => {
    expect(body).toMatchObject({ mode: 'TOTALS_ONLY', modelVersion: null, reminders: [], insufficientSeries: null, reason });
    expect(body.totals.totalMinor).toBe(1400);
    expect(body.narrative).toBe(totalsNarrative(body.totals));
  };

  it('keeps totals when the model is unavailable', async () => {
    fake.state.mode = 'unavailable';
    expectTotalsOnly((await insights()).body, 'UNAVAILABLE');
  });

  it('keeps totals when the model times out', async () => {
    fake.state.mode = 'slow';
    expectTotalsOnly((await insights()).body, 'TIMEOUT');
  });

  it('rejects output inconsistent with the totals and triggers a new check', async () => {
    fake.state.mode = 'garbage';
    const since = new Date();
    expectTotalsOnly((await insights()).body, 'INVALID_OUTPUT');
    // The triggered check sees the same bad narratives, fails, and quarantines the version.
    const check = await waitFor(() => h.ctx.cols.modelChecks.findOne({ checkedAt: { $gte: since } }));
    expect(check).toMatchObject({ status: 'FAIL', reason: 'WRONG_OUTPUT', passed: 0 });
    expect((await h.ctx.monitoring.gate('seasonal-median-v1')).quarantined).toBe(true);
  });

  it('ledger writes keep working while the model is down', async () => {
    fake.state.mode = 'unavailable';
    await addExpense(alice, { title: 'Milk', category: 'GROCERIES', amountMinor: 200, occurredOn: '2026-12-10' });
    expect((await insights()).body.totals.totalMinor).toBe(1600);
  });
});

describe('trustworthiness: healthy but wrong', () => {
  it('a backfilled bill clears the reminder with the correct model', async () => {
    fake.state.mode = 'correct';
    expect((await insights()).body.reason).toBe('PROBE_FAILED'); // quarantine from the bad run above
    expect((await runCheck()).json()).toMatchObject({ status: 'PASS' });
    await addExpense(alice, { title: 'Broadband', category: 'UTILITIES', amountMinor: 4500, occurredOn: '2026-12-06', recurringKey: 'internet' });
    const res = await insights();
    expect(res.body.mode).toBe('MODEL');
    expect(res.body.reminders).toEqual([]);
    expect(res.body.totals.totalMinor).toBe(6100);
  });

  it('a failed prediction check quarantines reminders until a fresh pass', async () => {
    fake.state.mode = 'ignore_current_month';
    // Live answers still look plausible: a reminder despite the backfill.
    const before = await insights();
    expect(before.body.reminders).toHaveLength(1);

    const check = await runCheck();
    expect(check.statusCode).toBe(201);
    expect(check.json()).toMatchObject({ status: 'FAIL', reason: 'WRONG_OUTPUT', failedCases: ['recorded'], passed: 5, modelVersion: 'seasonal-median-v1' });

    const quarantined = await insights();
    expect(quarantined.body).toMatchObject({ mode: 'TOTALS_ONLY', reason: 'PROBE_FAILED', reminders: [] });
    expect(quarantined.body.totals.totalMinor).toBe(6100);

    fake.state.mode = 'correct';
    expect((await insights()).body.reason).toBe('PROBE_FAILED'); // still quarantined: no fresh pass yet
    expect((await runCheck()).json()).toMatchObject({ status: 'PASS', passed: 6, failedCases: [] });
    expect((await insights()).body).toMatchObject({ mode: 'MODEL', reminders: [], reason: null });
  });
});
