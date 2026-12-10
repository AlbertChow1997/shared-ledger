import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../clock.js';
import type { CheckDoc, Collections } from '../db.js';
import type { Check, CheckRequest, CheckStatus, ModelMonitor } from './types.js';

export interface Gate {
  /** Monitoring evidence for this model version: missing, stale or mismatched is UNKNOWN. */
  status: CheckStatus;
  /** A wrong-output failure for this version with no later pass: reminders must not be shown. */
  quarantined: boolean;
  latest: Check | null;
}

const toDoc = (c: Check, attemptedProvider: string): CheckDoc => ({
  _id: c.checkId,
  checkedAt: new Date(c.checkedAt),
  source: c.source,
  status: c.status,
  modelVersion: c.modelVersion,
  suite: c.suite,
  passed: c.passed,
  total: c.total,
  latencyMs: c.latencyMs,
  peakRssKiB: c.peakRssKiB,
  failedCases: c.failedCases,
  reason: c.reason,
  attemptedProvider,
});

const fromDoc = (d: CheckDoc): Check => ({
  checkId: d._id,
  checkedAt: d.checkedAt.toISOString(),
  source: d.source,
  status: d.status,
  modelVersion: d.modelVersion,
  suite: d.suite,
  passed: d.passed,
  total: d.total,
  latencyMs: d.latencyMs,
  peakRssKiB: d.peakRssKiB,
  failedCases: d.failedCases,
  reason: d.reason,
});

/**
 * Chooses no provider itself (that is configuration); stores every check,
 * passing or not, serves the latest, and answers whether reminders from a
 * given model version may be shown. Independent of ledger writes.
 */
export class MonitoringService {
  private inflight: Promise<Check> | null = null;
  private timer: NodeJS.Timeout | undefined;
  private lastSeenVersion: string | null = null;

  constructor(
    private readonly cols: Collections,
    private readonly monitor: ModelMonitor,
    private readonly clock: Clock,
    private readonly log: FastifyBaseLogger,
    private readonly opts: { staleMs: number; intervalMs: number },
  ) {}

  get provider() {
    return this.monitor.provider;
  }

  /** Runs the suite (at most one run at a time) and persists the result. */
  run(input: CheckRequest = { suite: 'monthly-v1' }): Promise<Check> {
    this.inflight ??= (async () => {
      const check = await this.monitor.run(input, new AbortController().signal);
      await this.cols.modelChecks.insertOne(toDoc(check, this.monitor.provider));
      const level = check.status === 'PASS' ? 'info' : 'warn';
      this.log[level](
        { checkId: check.checkId, status: check.status, reason: check.reason, failedCases: check.failedCases, modelVersion: check.modelVersion },
        'model check finished',
      );
      return check;
    })().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  /** Fire-and-forget run, e.g. after an invalid live response. */
  trigger(why: string): void {
    this.run().catch((err) => this.log.error({ err, why }, 'model check could not run'));
  }

  async latest(): Promise<Check | null> {
    const doc = await this.cols.modelChecks.find().sort({ checkedAt: -1, _id: -1 }).limit(1).next();
    return doc ? fromDoc(doc) : null;
  }

  async gate(modelVersion: string): Promise<Gate> {
    const latest = await this.latest();
    const fresh = latest !== null && this.clock.now().getTime() - Date.parse(latest.checkedAt) <= this.opts.staleMs;
    const status: CheckStatus =
      latest && fresh && latest.source !== 'NONE' && latest.modelVersion === modelVersion ? latest.status : 'UNKNOWN';
    // Availability failures do not quarantine; only a wrong answer does, until a fresh pass.
    const decisive = await this.cols.modelChecks
      .find({ modelVersion, $or: [{ status: 'PASS' }, { status: 'FAIL', reason: 'WRONG_OUTPUT' }] })
      .sort({ checkedAt: -1, _id: -1 })
      .limit(1)
      .next();
    return { status, quarantined: decisive?.status === 'FAIL', latest };
  }

  /** Called with the version of each live response; a new version triggers a check. */
  noteVersion(modelVersion: string): void {
    if (modelVersion === this.lastSeenVersion) return;
    this.lastSeenVersion = modelVersion;
    void this.latest()
      .then((l) => {
        if (!l || l.modelVersion !== modelVersion) this.trigger('model version changed');
      })
      .catch((err) => this.log.error({ err }, 'could not read latest model check'));
  }

  /** Runs on startup and, if configured, on a timer. */
  start(): void {
    this.trigger('startup');
    if (this.opts.intervalMs > 0) {
      this.timer = setInterval(() => this.trigger('timer'), this.opts.intervalMs);
      this.timer.unref();
    }
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    await this.inflight?.catch(() => undefined);
  }
}
