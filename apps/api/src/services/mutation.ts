import type { FastifyReply, FastifyRequest } from 'fastify';
import { type ClientSession, MongoServerError, type TransactionOptions } from 'mongodb';
import type { Collections } from '../db.js';
import { conflict, invalidRequest } from '../errors.js';
import { newId } from '../ids.js';
import { buildAuditEvent } from './audit.js';
import { requestDigest } from './canonical.js';

export interface Tx {
  session: ClientSession;
  now: Date;
  cols: Collections;
}

export interface MutationResult<T> {
  status: number;
  body: T;
  groupId?: string | null;
  resourceId?: string | null;
}

const TXN: TransactionOptions = {
  readConcern: { level: 'snapshot' },
  writeConcern: { w: 'majority' },
  readPreference: 'primary',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function idempotencyKey(req: FastifyRequest): string {
  const raw = req.headers['idempotency-key'];
  if (typeof raw !== 'string' || !UUID.test(raw)) {
    throw invalidRequest('Send a new UUID in the Idempotency-Key header.');
  }
  return raw.toLowerCase();
}

function isIdempotencyDuplicate(err: unknown): boolean {
  return err instanceof MongoServerError && err.code === 11000 && Boolean(err.keyPattern?.key);
}

/**
 * Runs one write in a MongoDB transaction, in the documented order:
 * precheck (membership) → committed replay → work (version check, writes) →
 * idempotency record → audit event. All commit together or not at all.
 *
 * The driver retries transient conflicts; each retry re-reads, so a racing
 * duplicate turns into a replay and a stale version into a 409.
 */
export async function runMutation<T, P = undefined>(
  req: FastifyRequest,
  reply: FastifyReply,
  opts: {
    actorId: string;
    idempotent: boolean;
    precheck?: (tx: Tx) => Promise<P>;
    work: (tx: Tx, pre: P) => Promise<MutationResult<T>>;
  },
): Promise<FastifyReply> {
  const { client, cols, clock, config } = req.server.ctx;
  const { actorId } = opts;
  const key = opts.idempotent ? idempotencyKey(req) : null;
  const method = req.method;
  const path = req.url.split('?')[0] ?? req.url;
  const digest = key ? requestDigest(req.body) : '';
  req.audit.actorId = actorId;

  for (let attempt = 1; ; attempt++) {
    let outcome: (MutationResult<unknown> & { replayed: boolean }) | undefined;
    try {
      await client.withSession((session) =>
        session.withTransaction(async () => {
          outcome = undefined;
          const tx: Tx = { session, now: clock.now(), cols };
          const pre = (opts.precheck ? await opts.precheck(tx) : undefined) as P;

          if (key) {
            const prior = await cols.idempotency.findOne({ actorId, method, path, key }, { session });
            if (prior && prior.expiresAt > tx.now) {
              if (prior.requestDigest !== digest) {
                throw conflict('KEY_REUSED', 'This Idempotency-Key was used with a different payload.');
              }
              outcome = { status: prior.status, body: prior.body, replayed: true };
              return;
            }
            if (prior) await cols.idempotency.deleteOne({ _id: prior._id }, { session });
          }

          const result = await opts.work(tx, pre);
          req.audit.groupId = result.groupId ?? req.audit.groupId;
          req.audit.resourceId = result.resourceId ?? req.audit.resourceId;

          if (key) {
            await cols.idempotency.insertOne(
              {
                _id: newId('idem'),
                actorId,
                method,
                path,
                key,
                requestDigest: digest,
                status: result.status,
                body: result.body,
                createdAt: tx.now,
                expiresAt: new Date(tx.now.getTime() + config.idempotencyTtlMs),
              },
              { session },
            );
          }
          await cols.auditEvents.insertOne(
            buildAuditEvent(req, reply, { at: tx.now, outcome: 'SUCCESS', httpStatus: result.status }),
            { session },
          );
          outcome = { ...result, replayed: false };
        }, TXN),
      );
    } catch (err) {
      // Two identical first attempts can race on the idempotency index; the retry replays.
      if (key && attempt < 3 && isIdempotencyDuplicate(err)) continue;
      throw err;
    }

    if (!outcome) throw new Error('transaction finished without a result');
    if (outcome.replayed) {
      reply.header('Idempotency-Replayed', 'true');
    } else {
      req.audit.written = true;
    }
    reply.code(outcome.status);
    return outcome.status === 204 ? reply.send() : reply.send(outcome.body);
  }
}
