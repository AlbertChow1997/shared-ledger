import type { Db, MongoClient } from 'mongodb';

export type Category = 'RENT' | 'UTILITIES' | 'GROCERIES' | 'DINING' | 'TRANSPORT' | 'OTHER';
export const CATEGORIES: readonly Category[] = ['RENT', 'UTILITIES', 'GROCERIES', 'DINING', 'TRANSPORT', 'OTHER'];

export interface UserDoc {
  _id: string;
  /** Trimmed, lowercased email. The raw address is not stored. */
  emailNormalized: string;
  displayName: string;
  passwordHash: string;
  defaultGroupId: string | null;
  createdAt: Date;
}

export interface SessionDoc {
  _id: string;
  tokenDigest: string;
  userId: string;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
}

export interface GroupDoc {
  _id: string;
  name: string;
  ownerId: string;
  /** In join order. */
  memberIds: string[];
  currency: 'EUR';
  /** 0 at creation; +1 per new member, expense or settlement. */
  version: number;
  createdAt: Date;
}

export interface InvitationDoc {
  _id: string;
  tokenDigest: string;
  groupId: string;
  createdBy: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
  usedBy: string | null;
}

export interface ShareDoc {
  userId: string;
  amountMinor: number;
}

interface EntryBase {
  _id: string;
  groupId: string;
  version: number;
  createdAt: Date;
  createdBy: string;
  currency: 'EUR';
}

export interface ExpenseDoc extends EntryBase {
  type: 'EXPENSE';
  title: string;
  category: Category;
  amountMinor: number;
  occurredOn: string;
  paidBy: string;
  /** Snapshot taken at write time; never recomputed. */
  shares: ShareDoc[];
  recurringKey?: string;
}

export interface SettlementDoc extends EntryBase {
  type: 'SETTLEMENT';
  fromUserId: string;
  toUserId: string;
  amountMinor: number;
}

export type EntryDoc = ExpenseDoc | SettlementDoc;

export interface IdempotencyDoc {
  _id: string;
  actorId: string;
  method: string;
  path: string;
  key: string;
  requestDigest: string;
  status: number;
  body: unknown;
  createdAt: Date;
  expiresAt: Date;
}

export type AuditOutcome = 'SUCCESS' | 'FAILURE' | 'DENIED' | 'REPLAY';

export interface AuditDoc {
  /** The eventId. */
  _id: string;
  requestId: string;
  at: Date;
  actorId: string | null;
  action: string;
  groupId: string | null;
  resourceId: string | null;
  outcome: AuditOutcome;
  httpStatus: number;
  durationMs: number;
  exportedAt: Date | null;
}

export interface CheckDoc {
  /** The checkId. */
  _id: string;
  checkedAt: Date;
  source: 'LOCAL' | 'MANOLO' | 'NONE';
  status: 'PASS' | 'FAIL' | 'UNKNOWN';
  modelVersion: string | null;
  suite: 'monthly-v1';
  passed: number;
  total: 6;
  latencyMs: number;
  peakRssKiB: number | null;
  failedCases: string[];
  reason: 'WRONG_OUTPUT' | 'UNAVAILABLE' | 'TIMEOUT' | 'PROVIDER_NOT_CONFIGURED' | 'SUITE_INVALID' | null;
  /** Which provider was configured when the check was attempted. */
  attemptedProvider: string;
}

export function collections(db: Db) {
  return {
    users: db.collection<UserDoc>('users'),
    sessions: db.collection<SessionDoc>('sessions'),
    groups: db.collection<GroupDoc>('groups'),
    invitations: db.collection<InvitationDoc>('invitations'),
    entries: db.collection<EntryDoc>('entries'),
    idempotency: db.collection<IdempotencyDoc>('idempotency'),
    auditEvents: db.collection<AuditDoc>('auditEvents'),
    modelChecks: db.collection<CheckDoc>('modelChecks'),
  };
}

export type Collections = ReturnType<typeof collections>;

export async function ensureIndexes(db: Db): Promise<void> {
  const c = collections(db);
  await Promise.all([
    c.users.createIndex({ emailNormalized: 1 }, { unique: true }),
    c.sessions.createIndex({ tokenDigest: 1 }, { unique: true }),
    // TTL cleanup supplements the expiry check on every request.
    c.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    c.groups.createIndex({ memberIds: 1 }),
    c.invitations.createIndex({ tokenDigest: 1 }, { unique: true }),
    c.invitations.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 }),
    c.entries.createIndex({ groupId: 1, version: 1 }, { unique: true }),
    c.entries.createIndex({ groupId: 1, type: 1, occurredOn: 1 }),
    c.idempotency.createIndex({ actorId: 1, method: 1, path: 1, key: 1 }, { unique: true }),
    c.idempotency.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    c.auditEvents.createIndex({ at: -1, _id: -1 }),
    c.auditEvents.createIndex({ requestId: 1 }),
    c.auditEvents.createIndex({ actorId: 1, at: -1, _id: -1 }),
    c.auditEvents.createIndex({ exportedAt: 1, at: 1, _id: 1 }),
    c.modelChecks.createIndex({ checkedAt: -1, _id: -1 }),
    c.modelChecks.createIndex({ modelVersion: 1, checkedAt: -1, _id: -1 }),
  ]);
}

/** Blocks until the replica set has a writable primary, so transactions can run. */
export async function waitForWritablePrimary(
  client: MongoClient,
  { attempts = 60, delayMs = 1000, log = (_: string) => {} } = {},
): Promise<void> {
  for (let i = 1; i <= attempts; i++) {
    try {
      const hello = await client.db('admin').command({ hello: 1 });
      if (hello.isWritablePrimary && hello.setName) return;
      log(`waiting for writable primary (attempt ${i}, setName=${String(hello.setName)})`);
    } catch (err) {
      log(`waiting for MongoDB (attempt ${i}): ${(err as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }
  throw new Error('MongoDB replica set has no writable primary');
}
