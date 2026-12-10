import { isCalendarDate } from '../clock.js';
import { expectedNarrativePrefix, EMPTY_NARRATIVE } from '../insights/narrative.js';
import { type Finding, type InferenceInput, ModelError, type ModelOutput } from './types.js';

const ID = /^[a-zA-Z0-9_-]{1,64}$/;

const isInt = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((k) => Object.hasOwn(value, k));
}

const invalid = (why: string) => new ModelError('INVALID_OUTPUT', `Rejected model output: ${why}`);

/**
 * Checks a live model response against the request it answers: exact shape,
 * known series IDs, dates in the current month, counts within bounds, and a
 * narrative consistent with the verified totals. Throws INVALID_OUTPUT.
 */
export function validateOutput(raw: unknown, input: InferenceInput): ModelOutput {
  if (!exactKeys(raw, ['modelVersion', 'narrative', 'findings', 'insufficientSeries'])) throw invalid('unexpected fields');
  const { modelVersion, narrative, findings, insufficientSeries } = raw;
  if (typeof modelVersion !== 'string' || !ID.test(modelVersion)) throw invalid('modelVersion');
  if (typeof narrative !== 'string' || narrative.length > 500) throw invalid('narrative');
  if (!Array.isArray(findings)) throw invalid('findings');
  if (!isInt(insufficientSeries, 0, input.series.length)) throw invalid('insufficientSeries');

  const t = input.totals;
  if (t.expenseCount === 0 ? narrative !== EMPTY_NARRATIVE : !narrative.startsWith(expectedNarrativePrefix(t.expenseCount, t.totalMinor))) {
    throw invalid('narrative does not match the verified totals');
  }

  const known = new Set(input.series.map((s) => s.seriesId));
  const month = input.asOf.slice(0, 7);
  const seen = new Set<string>();
  let previous = '';
  const out: Finding[] = [];
  for (const f of findings) {
    if (!exactKeys(f, ['seriesId', 'expectedOn', 'graceDays', 'historyMonths'])) throw invalid('finding fields');
    const { seriesId, expectedOn, graceDays, historyMonths } = f;
    if (typeof seriesId !== 'string' || !known.has(seriesId) || seen.has(seriesId)) throw invalid('unknown or repeated seriesId');
    if (seriesId < previous) throw invalid('findings are not sorted');
    if (typeof expectedOn !== 'string' || !isCalendarDate(expectedOn) || expectedOn.slice(0, 7) !== month || expectedOn > input.asOf) {
      throw invalid('expectedOn');
    }
    if (!isInt(graceDays, 0, 31) || !isInt(historyMonths, 3, 6)) throw invalid('graceDays or historyMonths');
    seen.add(seriesId);
    previous = seriesId;
    out.push({ seriesId, expectedOn, graceDays, historyMonths });
  }
  if (out.length + insufficientSeries > input.series.length) throw invalid('more results than series');
  return { modelVersion, narrative, findings: out, insufficientSeries };
}
