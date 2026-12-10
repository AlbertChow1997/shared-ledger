import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuditDoc, AuditOutcome } from '../db.js';
import { ID_PATTERN, newId } from '../ids.js';

const safeId = (value: unknown): string | null =>
  typeof value === 'string' && ID_PATTERN.test(value) ? value : null;

export function actionOf(req: FastifyRequest): string {
  return (!req.is404 && req.routeOptions.config?.operationId) || 'rejectedRequest';
}

export function outcomeFor(status: number, replayed: boolean): AuditOutcome {
  if (replayed) return 'REPLAY';
  if (status < 400) return 'SUCCESS';
  if (status === 401 || status === 403 || status === 404) return 'DENIED';
  return 'FAILURE';
}

/**
 * Builds an allowlisted audit event. Never include bodies, emails, passwords,
 * hashes, tokens, invitation codes, bill titles or amounts.
 */
export function buildAuditEvent(
  req: FastifyRequest,
  reply: FastifyReply,
  fields: { at: Date; outcome: AuditOutcome; httpStatus: number },
): AuditDoc {
  const params = (req.params ?? {}) as Record<string, unknown>;
  return {
    _id: newId('ev'),
    requestId: req.id,
    at: fields.at,
    actorId: req.audit.actorId,
    action: actionOf(req),
    groupId: req.audit.groupId ?? safeId(params.groupId),
    resourceId: req.audit.resourceId ?? safeId(params.entryId),
    outcome: fields.outcome,
    httpStatus: fields.httpStatus,
    durationMs: Math.max(0, Math.round(reply.elapsedTime)),
    exportedAt: null,
  };
}

/** Line written to the audit JSONL files and to the emergency spool. */
export function auditLine(e: AuditDoc): string {
  return JSON.stringify({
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
  });
}

/**
 * Instruments the request boundary: every request gets a server-side request
 * ID and exactly one audit event, including malformed and rejected requests.
 * Successful writes record their event inside their own transaction.
 */
export function registerAuditHooks(app: FastifyInstance) {
  app.decorateRequest('user', null);
  app.decorateRequest('audit', null as never);

  app.addHook('onRequest', async (req, reply) => {
    req.audit = { actorId: null, groupId: null, resourceId: null, written: false };
    reply.header('X-Request-Id', req.id);
    reply.header('Cache-Control', 'no-store');
  });

  app.addHook('onResponse', async (req, reply) => {
    if (req.audit?.written) return;
    const { cols, clock, config } = app.ctx;
    const replayed = reply.getHeader('Idempotency-Replayed') === 'true';
    const event = buildAuditEvent(req, reply, {
      at: clock.now(),
      outcome: outcomeFor(reply.statusCode, replayed),
      httpStatus: reply.statusCode,
    });
    try {
      await cols.auditEvents.insertOne(event);
    } catch (err) {
      // Database outage: keep the attempt in a protected local spool.
      req.log.error({ err, eventId: event._id }, 'ALERT audit insert failed; spooling');
      try {
        await mkdir(config.auditDir, { recursive: true });
        await appendFile(join(config.auditDir, 'emergency-spool.jsonl'), `${auditLine(event)}\n`, { mode: 0o600 });
      } catch (spoolErr) {
        req.log.fatal({ err: spoolErr, eventId: event._id, requestId: req.id }, 'ALERT audit gap: event lost');
      }
    }
  });
}
