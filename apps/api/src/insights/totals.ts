import { addDays, monthStart } from '../clock.js';
import type { Category, ExpenseDoc } from '../db.js';
import type { Series, Totals } from '../model/types.js';

/**
 * Exact 30-day spending (asOf − 29 … asOf inclusive) from expenses only.
 * Settlements never count. Categories: zero omitted, largest first, ties by code.
 */
export function computeTotals(expenses: readonly ExpenseDoc[], asOf: string): Totals {
  const fromDate = addDays(asOf, -29);
  const byCategory = new Map<Category, number>();
  let expenseCount = 0;
  let totalMinor = 0;
  for (const e of expenses) {
    if (e.occurredOn < fromDate || e.occurredOn > asOf) continue;
    expenseCount += 1;
    totalMinor += e.amountMinor;
    byCategory.set(e.category, (byCategory.get(e.category) ?? 0) + e.amountMinor);
  }
  const categories = [...byCategory]
    .filter(([, total]) => total > 0)
    .map(([category, total]) => ({ category, totalMinor: total }))
    .sort((a, b) => b.totalMinor - a.totalMinor || (a.category < b.category ? -1 : a.category > b.category ? 1 : 0));
  const sum = categories.reduce((s, c) => s + c.totalMinor, 0);
  if (sum !== totalMinor) throw new Error('category totals do not sum to the total');
  return { fromDate, throughDate: asOf, currency: 'EUR', expenseCount, totalMinor, categories };
}

/**
 * Pseudonymous recurring series: only dates, keyed by request-local IDs
 * (s1, s2, …). Covers six complete months before asOf plus the current month.
 * The key mapping stays in app memory and is discarded after the request.
 */
export function buildSeries(expenses: readonly ExpenseDoc[], asOf: string): { series: Series[]; keyById: Map<string, string> } {
  const start = monthStart(asOf, 6);
  const datesByKey = new Map<string, Set<string>>();
  for (const e of expenses) {
    if (!e.recurringKey || e.occurredOn < start || e.occurredOn > asOf) continue;
    const set = datesByKey.get(e.recurringKey) ?? new Set<string>();
    set.add(e.occurredOn);
    datesByKey.set(e.recurringKey, set);
  }
  const keys = [...datesByKey.keys()].sort();
  const keyById = new Map<string, string>();
  const series = keys.map((key, i) => {
    const seriesId = `s${i + 1}`;
    keyById.set(seriesId, key);
    return { seriesId, dates: [...datesByKey.get(key)!].sort() };
  });
  return { series, keyById };
}
