import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { MongoError, MongoServerError } from 'mongodb';
import { ApiError, conflict, invalidRequest, notFound, storageUnavailable } from './errors.js';

export function sendError(reply: FastifyReply, req: FastifyRequest, err: ApiError) {
  return reply.code(err.status).send({ code: err.code, message: err.message, requestId: req.id });
}

/** Maps every failure to the documented `{code, message, requestId}` shape. */
export function errorHandler(error: unknown, req: FastifyRequest, reply: FastifyReply) {
  if (error instanceof ApiError) return sendError(reply, req, error);

  const fe = error as FastifyError;
  if (fe.validation) return sendError(reply, req, invalidRequest(validationMessage(fe)));

  if (error instanceof MongoServerError && error.code === 11000) {
    return sendError(reply, req, conflict('ALREADY_EXISTS', 'The resource already exists.'));
  }
  if (error instanceof MongoError) {
    req.log.error({ err: error }, 'storage error');
    return sendError(reply, req, storageUnavailable());
  }

  // Body parsing, content type, size and other framework-level client errors.
  if (typeof fe.statusCode === 'number' && fe.statusCode >= 400 && fe.statusCode < 500) {
    return sendError(reply, req, invalidRequest());
  }

  req.log.error({ err: error }, 'unhandled error');
  return reply.code(500).send({ code: 'INTERNAL_ERROR', message: 'Unexpected error.', requestId: req.id });
}

export function notFoundHandler(req: FastifyRequest, reply: FastifyReply) {
  return sendError(reply, req, notFound());
}

function validationMessage(err: FastifyError): string {
  const first = err.validation?.[0];
  if (!first) return 'Fix the payload, cursor or required header.';
  const where = err.validationContext ?? 'request';
  const path = first.instancePath || '';
  if (first.keyword === 'additionalProperties') {
    return `Unknown field in ${where}: ${String((first.params as { additionalProperty?: string }).additionalProperty)}.`;
  }
  return `Invalid ${where}${path ? ` at ${path}` : ''}: ${first.message ?? 'invalid value'}.`;
}
