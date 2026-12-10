import { asciiCompare, type Share } from './split.js';

export type LedgerEntry =
  | { type: 'EXPENSE'; version: number; paidBy: string; shares: readonly Share[] }
  | { type: 'SETTLEMENT'; version: number; fromUserId: string; toUserId: string; amountMinor: number };

export interface Debt {
  fromUserId: string;
  toUserId: string;
  amountMinor: number;
}

/**
 * Replays entries in ascending version and returns positive net obligations.
 * Each non-payer owes their share to the payer. Opposing debts offset within
 * the same pair only; there is no simplification across people.
 */
export function computeDebts(entries: readonly LedgerEntry[]): Debt[] {
  // key "a\0b" with a < b: positive means a owes b.
  const net = new Map<string, number>();
  const owe = (debtor: string, creditor: string, amount: number) => {
    if (debtor === creditor || amount === 0) return;
    const forward = debtor < creditor;
    const key = forward ? `${debtor}\0${creditor}` : `${creditor}\0${debtor}`;
    net.set(key, (net.get(key) ?? 0) + (forward ? amount : -amount));
  };

  for (const e of [...entries].sort((x, y) => x.version - y.version)) {
    if (e.type === 'EXPENSE') {
      for (const s of e.shares) owe(s.userId, e.paidBy, s.amountMinor);
    } else {
      // The debtor paid the creditor, which cancels that much of the debt.
      owe(e.toUserId, e.fromUserId, e.amountMinor);
    }
  }

  const debts: Debt[] = [];
  for (const [key, value] of net) {
    if (value === 0) continue;
    const [a, b] = key.split('\0') as [string, string];
    debts.push(value > 0 ? { fromUserId: a, toUserId: b, amountMinor: value } : { fromUserId: b, toUserId: a, amountMinor: -value });
  }
  return debts.sort((x, y) => asciiCompare(x.fromUserId, y.fromUserId) || asciiCompare(x.toUserId, y.toUserId));
}

export function totalsFor(debts: readonly Debt[], userId: string) {
  let myPayableMinor = 0;
  let myReceivableMinor = 0;
  for (const d of debts) {
    if (d.fromUserId === userId) myPayableMinor += d.amountMinor;
    if (d.toUserId === userId) myReceivableMinor += d.amountMinor;
  }
  return { myPayableMinor, myReceivableMinor };
}
