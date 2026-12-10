import type { Category, Share } from './types';

/** Formats integer cents as euros without floating-point arithmetic. */
export function euro(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 100).toLocaleString('en-IE');
  const cents = String(abs % 100).padStart(2, '0');
  return `${sign}€${whole}.${cents}`;
}

/** Parses "12", "12.5" or "12,50" into cents. Returns null if invalid. */
export function parseEuro(input: string): number | null {
  const m = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(input.trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

/** Same rule as the server: ASCII order, extra cents to the first IDs. Preview only. */
export function splitEqually(amountMinor: number, ids: readonly string[]): Share[] {
  if (amountMinor <= 0 || ids.length === 0) return [];
  const sorted = [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const base = Math.floor(amountMinor / sorted.length);
  const extra = amountMinor % sorted.length;
  return sorted.map((userId, i) => ({ userId, amountMinor: base + (i < extra ? 1 : 0) }));
}

export function todayDublin(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export function categoryLabel(c: Category): string {
  return c.charAt(0) + c.slice(1).toLowerCase();
}

export function formatDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-IE', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}
