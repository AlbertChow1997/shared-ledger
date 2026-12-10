export interface Share {
  userId: string;
  amountMinor: number;
}

/** Byte-wise ascending order, which equals ASCII order for valid IDs. */
export function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Equal split in integer cents. Participants are sorted in ASCII order; each
 * gets floor(M / n) and the first M mod n get one extra cent. Zero shares are
 * valid. The result always sums to the amount.
 */
export function splitEqually(amountMinor: number, participantIds: readonly string[]): Share[] {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new RangeError('amountMinor must be a positive integer');
  }
  if (participantIds.length === 0) throw new RangeError('at least one participant is required');
  if (new Set(participantIds).size !== participantIds.length) throw new RangeError('participants must be unique');

  const ids = [...participantIds].sort(asciiCompare);
  const base = Math.floor(amountMinor / ids.length);
  const extra = amountMinor % ids.length;
  return ids.map((userId, i) => ({ userId, amountMinor: base + (i < extra ? 1 : 0) }));
}
