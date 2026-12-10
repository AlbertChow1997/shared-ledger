import { describe, expect, it } from 'vitest';
import { computeDebts, totalsFor, type LedgerEntry } from '../src/domain/balances.js';
import { splitEqually } from '../src/domain/split.js';
import { canonicalJson } from '../src/services/canonical.js';
import { decodeCursor, encodeCursor } from '../src/services/cursor.js';

describe('splitEqually', () => {
  it('gives the extra cent to the first IDs in ASCII order', () => {
    expect(splitEqually(1000, ['u3', 'u1', 'u2'])).toEqual([
      { userId: 'u1', amountMinor: 334 },
      { userId: 'u2', amountMinor: 333 },
      { userId: 'u3', amountMinor: 333 },
    ]);
  });

  it('allows zero-cent shares and always sums to the amount', () => {
    const shares = splitEqually(2, ['a', 'b', 'c']);
    expect(shares.map((s) => s.amountMinor)).toEqual([1, 1, 0]);
    for (const amount of [1, 7, 99, 1000, 100_000_000]) {
      for (const n of [1, 2, 3, 7]) {
        const ids = Array.from({ length: n }, (_, i) => `m${i}`);
        expect(splitEqually(amount, ids).reduce((t, s) => t + s.amountMinor, 0)).toBe(amount);
      }
    }
  });

  it('uses byte order, not locale order', () => {
    expect(splitEqually(3, ['b', 'B', 'a']).map((s) => s.userId)).toEqual(['B', 'a', 'b']);
  });

  it('rejects non-positive amounts, empty and repeated participants', () => {
    expect(() => splitEqually(0, ['a'])).toThrow();
    expect(() => splitEqually(1.5, ['a'])).toThrow();
    expect(() => splitEqually(10, [])).toThrow();
    expect(() => splitEqually(10, ['a', 'a'])).toThrow();
  });
});

describe('computeDebts', () => {
  const groceries: LedgerEntry = {
    type: 'EXPENSE',
    version: 3,
    paidBy: 'u1',
    shares: splitEqually(1000, ['u1', 'u2', 'u3']),
  };
  const bus: LedgerEntry = { type: 'EXPENSE', version: 4, paidBy: 'u2', shares: splitEqually(400, ['u1', 'u2']) };
  const settle: LedgerEntry = { type: 'SETTLEMENT', version: 5, fromUserId: 'u2', toUserId: 'u1', amountMinor: 133 };

  it('reproduces the README walkthrough', () => {
    const before = computeDebts([groceries, bus]);
    expect(before).toEqual([
      { fromUserId: 'u2', toUserId: 'u1', amountMinor: 133 },
      { fromUserId: 'u3', toUserId: 'u1', amountMinor: 333 },
    ]);
    expect(totalsFor(before, 'u2')).toEqual({ myPayableMinor: 133, myReceivableMinor: 0 });
    expect(totalsFor(before, 'u1')).toEqual({ myPayableMinor: 0, myReceivableMinor: 466 });

    const after = computeDebts([settle, bus, groceries]); // order of input does not matter
    expect(after).toEqual([{ fromUserId: 'u3', toUserId: 'u1', amountMinor: 333 }]);
  });

  it('keeps payables equal to receivables', () => {
    const debts = computeDebts([groceries, bus]);
    const users = ['u1', 'u2', 'u3'];
    const pay = users.reduce((t, u) => t + totalsFor(debts, u).myPayableMinor, 0);
    const rec = users.reduce((t, u) => t + totalsFor(debts, u).myReceivableMinor, 0);
    expect(pay).toBe(rec);
  });

  it('does not simplify debts across people', () => {
    const a: LedgerEntry = { type: 'EXPENSE', version: 1, paidBy: 'x', shares: [{ userId: 'y', amountMinor: 100 }] };
    const b: LedgerEntry = { type: 'EXPENSE', version: 2, paidBy: 'y', shares: [{ userId: 'z', amountMinor: 100 }] };
    expect(computeDebts([a, b])).toEqual([
      { fromUserId: 'y', toUserId: 'x', amountMinor: 100 },
      { fromUserId: 'z', toUserId: 'y', amountMinor: 100 },
    ]);
  });
});

describe('helpers', () => {
  it('canonical JSON ignores key order', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: [2, { x: 2, y: 1 }] }, b: 1 }));
  });

  it('cursors are tamper-evident', () => {
    const secret = Buffer.from('k'.repeat(32));
    const c = encodeCursor({ k: 'entries', lv: 3 }, secret);
    expect(decodeCursor(c, secret)).toEqual({ k: 'entries', lv: 3 });
    const forged = encodeCursor({ k: 'entries', lv: 99 }, Buffer.from('x'.repeat(32)));
    expect(() => decodeCursor(forged, secret)).toThrow();
    expect(() => decodeCursor('garbage', secret)).toThrow();
  });
});
