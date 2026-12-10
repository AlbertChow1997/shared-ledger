import type { FastifyInstance } from 'fastify';
import type { Filter } from 'mongodb';
import type { AuditDoc } from '../db.js';
import { invalidRequest, unprocessable } from '../errors.js';
import { sha256 } from '../ids.js';
import { id, pageQuery, parseLimit } from '../schemas.js';
import { canonicalJson } from '../services/canonical.js';
import { decodeCursor, encodeCursor } from '../services/cursor.js';

interface AuditQuery {
  limit?: string;
  cursor?: string;
  actorId?: string;
  requestId?: string;
  from?: string;
  until?: string;
}

interface AuditCursor {
  k: 'audit';
  c: string;
  f: string;
  /** Snapshot upper bound (ISO) taken on the first page. */
  ub: string;
  la: string;
  li: string;
}

/** Read-only audit review on the private listener. */
export async function opsAuditRoutes(app: FastifyInstance) {
  const { cols, clock, config } = app.ctx;

  app.get<{ Querystring: AuditQuery }>(
    '/internal/v1/audit-events',
    {
      config: { operationId: 'readAudit', service: 'audit' },
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ...pageQuery,
            actorId: id,
            requestId: id,
            from: { type: 'string', format: 'date-time' },
            until: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
    async (req) => {
      const q = req.query;
      const limit = parseLimit(q.limit);
      const from = q.from ? new Date(q.from) : null;
      const until = q.until ? new Date(q.until) : null;
      if (from && until && from.getTime() >= until.getTime()) {
        throw unprocessable('INVALID_RANGE', '`from` must be earlier than `until`.');
      }
      const filters = { actorId: q.actorId ?? null, requestId: q.requestId ?? null, from: q.from ?? null, until: q.until ?? null };
      const filterDigest = sha256(canonicalJson(filters));
      const caller = req.audit.actorId ?? 'unknown';

      let upper = clock.now();
      let after: { at: Date; id: string } | null = null;
      if (q.cursor) {
        const c = decodeCursor<AuditCursor>(q.cursor, config.cursorSecret);
        if (c.k !== 'audit' || c.c !== caller || c.f !== filterDigest) {
          throw invalidRequest('The cursor does not match this request.');
        }
        upper = new Date(c.ub);
        after = { at: new Date(c.la), id: c.li };
      }

      const at: Record<string, Date> = { $lte: upper };
      if (from) at.$gte = from;
      if (until) at.$lt = until;
      const filter: Filter<AuditDoc> = { at };
      if (q.actorId) filter.actorId = q.actorId;
      if (q.requestId) filter.requestId = q.requestId;
      if (after) filter.$or = [{ at: { $lt: after.at } }, { at: after.at, _id: { $lt: after.id } }];

      const docs = await cols.auditEvents.find(filter).sort({ at: -1, _id: -1 }).limit(limit + 1).toArray();
      const page = docs.slice(0, limit);
      const last = page.at(-1);
      const nextCursor =
        docs.length > limit && last
          ? encodeCursor(
              { k: 'audit', c: caller, f: filterDigest, ub: upper.toISOString(), la: last.at.toISOString(), li: last._id } satisfies AuditCursor,
              config.cursorSecret,
            )
          : null;
      return {
        items: page.map((e) => ({
          eventId: e._id,
          requestId: e.requestId,
          at: e.at.toISOString(),
          actorId: e.actorId,
          action: e.action,
          groupId: e.groupId,
          resourceId: e.resourceId,
          outcome: e.outcome,
          httpStatus: e.httpStatus,
          durationMs: e.durationMs,
        })),
        nextCursor,
      };
    },
  );
}
