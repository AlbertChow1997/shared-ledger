import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { InferenceInput } from '../model/types.js';

export interface SuiteCase {
  id: string;
  input: InferenceInput;
  expected: unknown;
}

export interface Suite {
  suite: 'monthly-v1';
  modelVersion: string;
  cases: SuiteCase[];
}

/** examples/monthly-v1.json at the repository root; same depth from src/ and dist/. */
export const DEFAULT_SUITE_PATH = fileURLToPath(new URL('../../../../examples/monthly-v1.json', import.meta.url));

/** Loads the synthetic suite. Only approved synthetic inputs are ever sent by a monitor. */
export function loadSuite(path = DEFAULT_SUITE_PATH): Suite {
  const data = JSON.parse(readFileSync(path, 'utf8')) as Partial<Suite>;
  if (data.suite !== 'monthly-v1' || typeof data.modelVersion !== 'string' || !Array.isArray(data.cases) || data.cases.length !== 6) {
    throw new Error(`${path} is not a valid monthly-v1 suite with six cases`);
  }
  for (const c of data.cases) {
    if (typeof c?.id !== 'string' || !c.input || c.expected === undefined) throw new Error(`invalid case in ${path}`);
  }
  return data as Suite;
}
