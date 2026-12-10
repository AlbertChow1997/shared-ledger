// Types from openapi.yaml: Check and CheckRequest.

export type CheckSource = 'LOCAL' | 'MANOLO' | 'NONE';
export type CheckStatus = 'PASS' | 'FAIL' | 'UNKNOWN';

/** Machine-readable reasons a check did not pass. */
export type CheckReason = 'WRONG_OUTPUT' | 'UNAVAILABLE' | 'TIMEOUT' | 'PROVIDER_NOT_CONFIGURED' | 'SUITE_INVALID';

export interface CheckRequest {
  suite: 'monthly-v1';
}

export interface Check {
  checkId: string;
  checkedAt: string;
  source: CheckSource;
  status: CheckStatus;
  modelVersion: string | null;
  suite: 'monthly-v1';
  passed: number;
  total: 6;
  latencyMs: number;
  peakRssKiB: number | null;
  failedCases: string[];
  reason: CheckReason | null;
}

/** Replaceable monitoring port (docs/MANOLO.md §3). Keep any external SDK behind one adapter. */
export interface ModelMonitor {
  readonly provider: 'local' | 'manolo';
  run(input: CheckRequest, signal: AbortSignal): Promise<Check>;
}
