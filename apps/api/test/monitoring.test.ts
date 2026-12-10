import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadSuite } from '../src/monitoring/suite.js';
import { canonicalJson } from '../src/services/canonical.js';
import { MODEL_TOKEN, referenceModel, startFakeModel } from './fake-model.js';
import { AUDIT_TOKEN, Client, type Harness, MONITOR_TOKEN, key, startHarness, stopReplSet } from './harness.js';

let fake: Awaited<ReturnType<typeof startFakeModel>>;
let h: Harness;

const ops = (harness: Harness, method: 'GET' | 'POST', url: string, token?: string, payload?: object) =>
  harness.ops.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(payload ? { payload } : {}) });
const run = (harness = h) => ops(harness, 'POST', '/internal/v1/model-checks', MONITOR_TOKEN, { suite: 'monthly-v1' });

beforeAll(async () => {
  fake = await startFakeModel();
  h = await startHarness({ MODEL_BASE_URL: fake.url, MODEL_TOKEN });
});

afterAll(async () => {
  await h?.close();
  await fake?.close();
  await stopReplSet();
});

describe('the synthetic suite', () => {
  it('is consistent with an independent reference implementation', () => {
    for (const c of loadSuite().cases) expect(canonicalJson(referenceModel(c.input))).toBe(canonicalJson(c.expected));
  });
});

describe('model-check routes', () => {
  it('returns 404 before the first check', async () => {
    expect((await ops(h, 'GET', '/internal/v1/model-checks/latest', MONITOR_TOKEN)).statusCode).toBe(404);
  });

  it('accept only the monitor credential', async () => {
    const c = new Client(h.api);
    const user = await c.signUp('Alice');
    expect((await ops(h, 'POST', '/internal/v1/model-checks', undefined, { suite: 'monthly-v1' })).statusCode).toBe(401);
    expect((await ops(h, 'POST', '/internal/v1/model-checks', user.token, { suite: 'monthly-v1' })).statusCode).toBe(401);
    expect((await ops(h, 'POST', '/internal/v1/model-checks', AUDIT_TOKEN, { suite: 'monthly-v1' })).statusCode).toBe(403);
    expect((await ops(h, 'POST', '/internal/v1/model-checks', MONITOR_TOKEN, { suite: 'other' })).statusCode).toBe(400);
    // The user API has no route for model checks at all.
    expect((await c.call('POST', '/internal/v1/model-checks', { token: user.token, key: key(), body: { suite: 'monthly-v1' } })).status).toBe(404);
  });

  it('a correct model passes 6/6 and the result is stored and served', async () => {
    const res = await run();
    expect(res.statusCode).toBe(201);
    const check = res.json();
    expect(check).toEqual({
      checkId: expect.stringMatching(/^ck_/),
      checkedAt: expect.any(String),
      source: 'LOCAL',
      status: 'PASS',
      modelVersion: 'seasonal-median-v1',
      suite: 'monthly-v1',
      passed: 6,
      total: 6,
      latencyMs: expect.any(Number),
      peakRssKiB: null,
      failedCases: [],
      reason: null,
    });
    expect((await ops(h, 'GET', '/internal/v1/model-checks/latest', MONITOR_TOKEN)).json()).toEqual(check);
    expect(await h.ctx.cols.modelChecks.findOne({ _id: check.checkId })).toMatchObject({ attemptedProvider: 'local' });
    expect(await h.ctx.monitoring.gate('seasonal-median-v1')).toMatchObject({ status: 'PASS', quarantined: false });
  });

  it('an unloaded model fails the probe without quarantining', async () => {
    fake.state.mode = 'unavailable';
    expect((await run()).json()).toMatchObject({ status: 'FAIL', reason: 'UNAVAILABLE', modelVersion: null, passed: 0 });
    expect((await h.ctx.monitoring.gate('seasonal-median-v1')).quarantined).toBe(false);
  });

  it('a healthy but wrong model fails and is quarantined until a fresh pass', async () => {
    fake.state.mode = 'ignore_current_month';
    const check = (await run()).json();
    expect(check).toMatchObject({ status: 'FAIL', reason: 'WRONG_OUTPUT', failedCases: ['recorded'], passed: 5 });
    expect(await h.ctx.monitoring.gate('seasonal-median-v1')).toMatchObject({ status: 'FAIL', quarantined: true });

    fake.state.mode = 'unavailable';
    await run(); // an outage does not lift the quarantine
    expect((await h.ctx.monitoring.gate('seasonal-median-v1')).quarantined).toBe(true);

    fake.state.mode = 'correct';
    await run();
    expect(await h.ctx.monitoring.gate('seasonal-median-v1')).toMatchObject({ status: 'PASS', quarantined: false });
  });

  it('treats stale, missing or mismatched evidence as UNKNOWN', async () => {
    expect((await h.ctx.monitoring.gate('seasonal-median-v2')).status).toBe('UNKNOWN');
    await h.ctx.cols.modelChecks.deleteMany({});
    expect((await h.ctx.monitoring.gate('seasonal-median-v1')).status).toBe('UNKNOWN');
    const latest = (await run()).json();
    await h.ctx.cols.modelChecks.updateOne({ _id: latest.checkId }, { $set: { checkedAt: new Date(Date.now() - 11 * 60 * 1000) } });
    expect((await h.ctx.monitoring.gate('seasonal-median-v1')).status).toBe('UNKNOWN');
  });
});

describe('providers', () => {
  it('MANOLO without configuration reports UNKNOWN / NONE, never a pass', async () => {
    const manolo = await startHarness({ MODEL_BASE_URL: fake.url, MODEL_TOKEN, MONITOR_PROVIDER: 'manolo' });
    try {
      const check = (await run(manolo)).json();
      expect(check).toMatchObject({ status: 'UNKNOWN', source: 'NONE', reason: 'PROVIDER_NOT_CONFIGURED', passed: 0, modelVersion: null });
      expect(await manolo.ctx.cols.modelChecks.findOne({ _id: check.checkId })).toMatchObject({ attemptedProvider: 'manolo' });
      expect((await manolo.ctx.monitoring.gate('seasonal-median-v1')).status).toBe('UNKNOWN');
    } finally {
      await manolo.close();
    }
  });

  it('an unreachable model service fails the check', async () => {
    const unreachable = await startHarness({ MODEL_TOKEN });
    try {
      expect((await run(unreachable)).json()).toMatchObject({ status: 'FAIL', reason: 'UNAVAILABLE', source: 'LOCAL' });
    } finally {
      await unreachable.close();
    }
  });
});
