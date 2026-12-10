import type { ClientSession } from 'mongodb';
import type { Collections, EntryDoc, GroupDoc, UserDoc } from './db.js';
import { computeDebts, totalsFor } from './domain/balances.js';
import { notFound } from './errors.js';

// Explicit field-by-field mappers: nothing internal (hashes, digests, emails) can leak.

export const toMe = (u: Pick<UserDoc, '_id' | 'displayName' | 'defaultGroupId'>) => ({
  userId: u._id,
  displayName: u.displayName,
  defaultGroupId: u.defaultGroupId,
});

export function toGroup(g: GroupDoc, names: ReadonlyMap<string, string>) {
  return {
    groupId: g._id,
    name: g.name,
    currency: g.currency,
    ownerId: g.ownerId,
    version: g.version,
    members: g.memberIds.map((userId) => ({ userId, displayName: names.get(userId) ?? 'Unknown' })),
  };
}

export function toEntry(e: EntryDoc) {
  const base = {
    type: e.type,
    entryId: e._id,
    groupId: e.groupId,
    currency: e.currency,
    version: e.version,
    createdAt: e.createdAt.toISOString(),
    createdBy: e.createdBy,
  };
  if (e.type === 'SETTLEMENT') {
    return { ...base, fromUserId: e.fromUserId, toUserId: e.toUserId, amountMinor: e.amountMinor };
  }
  return {
    ...base,
    title: e.title,
    category: e.category,
    amountMinor: e.amountMinor,
    occurredOn: e.occurredOn,
    paidBy: e.paidBy,
    shares: e.shares.map((s) => ({ userId: s.userId, amountMinor: s.amountMinor })),
    ...(e.recurringKey ? { recurringKey: e.recurringKey } : {}),
  };
}

/** Display names for every member of the given groups, in one query. */
export async function memberNames(cols: Collections, groups: readonly GroupDoc[], session?: ClientSession) {
  const ids = [...new Set(groups.flatMap((g) => g.memberIds))];
  const users = await cols.users
    .find({ _id: { $in: ids } }, { projection: { displayName: 1 }, ...(session ? { session } : {}) })
    .toArray();
  return new Map(users.map((u) => [u._id, u.displayName]));
}

/** The group, if the caller is a member. Otherwise 404, so outsiders learn nothing. */
export async function requireMember(
  cols: Collections,
  groupId: string,
  userId: string,
  session?: ClientSession,
): Promise<GroupDoc> {
  const group = await cols.groups.findOne({ _id: groupId, memberIds: userId }, session ? { session } : {});
  if (!group) throw notFound();
  return group;
}

/** Entries up to and including a pinned group version, in ascending version. */
export function entriesUpTo(cols: Collections, groupId: string, version: number, session?: ClientSession) {
  return cols.entries
    .find({ groupId, version: { $lte: version } }, session ? { session } : {})
    .sort({ version: 1 })
    .toArray();
}

export function toBalances(group: GroupDoc, entries: readonly EntryDoc[], userId: string) {
  const debts = computeDebts(entries);
  return {
    groupId: group._id,
    version: group.version,
    currency: group.currency,
    debts,
    ...totalsFor(debts, userId),
  };
}
