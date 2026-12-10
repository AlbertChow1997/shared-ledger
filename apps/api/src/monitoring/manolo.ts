import type { Clock } from '../clock.js';
import { newId } from '../ids.js';
import type { Check, CheckRequest, ModelMonitor } from './types.js';

/**
 * Placeholder for the MANOLO adapter. No organiser SDK or wire specification
 * has been supplied, so this reports an attempted check only: UNKNOWN with
 * source NONE. It never substitutes a local success for external evidence.
 *
 * When documentation arrives: map the official SDK/API results to Check here,
 * send only approved synthetic inputs or aggregate metrics, record source
 * MANOLO only for genuine provider results, and add adapter tests for real
 * success, timeout and malformed responses.
 */
export class ManoloMonitor implements ModelMonitor {
  readonly provider = 'manolo' as const;

  constructor(private readonly clock: Clock) {}

  async run(input: CheckRequest): Promise<Check> {
    return {
      checkId: newId('ck'),
      checkedAt: this.clock.now().toISOString(),
      source: 'NONE',
      status: 'UNKNOWN',
      modelVersion: null,
      suite: input.suite,
      passed: 0,
      total: 6,
      latencyMs: 0,
      peakRssKiB: null,
      failedCases: [],
      reason: 'PROVIDER_NOT_CONFIGURED',
    };
  }
}
