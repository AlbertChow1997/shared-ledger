import { performance } from 'node:perf_hooks';
import type { Clock } from '../clock.js';
import { newId } from '../ids.js';
import type { ModelClient } from '../model/client.js';
import { ModelError } from '../model/types.js';
import { canonicalJson } from '../services/canonical.js';
import type { Suite } from './suite.js';
import type { Check, CheckReason, CheckRequest, ModelMonitor } from './types.js';

/**
 * Reads model health, then runs the six synthetic requests through the real
 * inference endpoint and compares the full expected and observed output.
 * A healthy endpoint with a wrong answer is a FAIL.
 */
export class LocalMonitor implements ModelMonitor {
  readonly provider = 'local' as const;

  constructor(
    private readonly model: ModelClient,
    private readonly suite: Suite,
    private readonly clock: Clock,
    private readonly suiteTimeoutMs = 15_000,
  ) {}

  async run(input: CheckRequest, signal: AbortSignal): Promise<Check> {
    const started = performance.now();
    const budget = AbortSignal.any([signal, AbortSignal.timeout(this.suiteTimeoutMs)]);
    const base = {
      checkId: newId('ck'),
      checkedAt: this.clock.now().toISOString(),
      source: 'LOCAL' as const,
      suite: input.suite,
      total: 6 as const,
      peakRssKiB: null,
    };
    const elapsed = () => Math.round(performance.now() - started);

    let modelVersion: string | null;
    try {
      const health = await this.model.health({ signal: budget, requestId: `${base.checkId}_health` });
      modelVersion = health.modelVersion;
      if (health.status !== 'READY') {
        return { ...base, status: 'FAIL', modelVersion: null, passed: 0, failedCases: [], latencyMs: elapsed(), reason: 'UNAVAILABLE' };
      }
    } catch (err) {
      const reason: CheckReason = err instanceof ModelError && err.kind === 'TIMEOUT' ? 'TIMEOUT' : 'UNAVAILABLE';
      return { ...base, status: 'FAIL', modelVersion: null, passed: 0, failedCases: [], latencyMs: elapsed(), reason };
    }

    const failedCases: string[] = [];
    let timedOut = false;
    let unavailable = false;
    for (const c of this.suite.cases) {
      try {
        const observed = await this.model.infer(c.input, { signal: budget, requestId: `${base.checkId}_${c.id}` });
        if (canonicalJson(observed) !== canonicalJson(c.expected)) failedCases.push(c.id);
      } catch (err) {
        failedCases.push(c.id);
        if (err instanceof ModelError && err.kind === 'TIMEOUT') timedOut = true;
        else if (!(err instanceof ModelError && err.kind === 'INVALID_OUTPUT')) unavailable = true;
      }
    }

    const passed = this.suite.cases.length - failedCases.length;
    const reason: CheckReason | null = failedCases.length === 0 ? null : timedOut ? 'TIMEOUT' : unavailable ? 'UNAVAILABLE' : 'WRONG_OUTPUT';
    return { ...base, status: reason ? 'FAIL' : 'PASS', modelVersion, passed, failedCases, latencyMs: elapsed(), reason };
  }
}
