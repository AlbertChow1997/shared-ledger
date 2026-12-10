import type { Totals } from '../model/types.js';

export const EMPTY_NARRATIVE = 'No expenses in the last 30 days.';

/** €1,234.56: comma thousands separator, exactly two decimals, integer arithmetic only. */
export function money(minor: number): string {
  const whole = Math.floor(minor / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `€${whole}.${String(minor % 100).padStart(2, '0')}`;
}

const titleCase = (code: string) => code.charAt(0) + code.slice(1).toLowerCase();

/** The sentence any valid narrative must start with, given verified totals. */
export function expectedNarrativePrefix(expenseCount: number, totalMinor: number): string {
  return `${expenseCount} ${expenseCount === 1 ? 'expense' : 'expenses'} in the last 30 days totalled ${money(totalMinor)}.`;
}

/**
 * Deterministic app-generated summary, used in TOTALS_ONLY mode. Same fixed
 * format as the model's narrative, so the UI reads the same either way.
 */
export function totalsNarrative(t: Totals): string {
  if (t.expenseCount === 0) return EMPTY_NARRATIVE;
  const leader = t.categories[0];
  const head = expectedNarrativePrefix(t.expenseCount, t.totalMinor);
  return leader ? `${head} ${titleCase(leader.category)} led at ${money(leader.totalMinor)}.` : head;
}
