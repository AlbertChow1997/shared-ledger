import type { FastifyInstance } from 'fastify';
import { notFound } from '../errors.js';
import { noQuery } from '../schemas.js';
import type { CheckRequest } from './types.js';

/** Private listener (8081) only; accepts the monitor credential and nothing else. */
export async function monitoringRoutes(app: FastifyInstance) {
  const { monitoring } = app.ctx;

  app.post<{ Body: CheckRequest }>(
    '/internal/v1/model-checks',
    {
      config: { operationId: 'runChecks', service: 'monitor' },
      schema: {
        querystring: noQuery,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['suite'],
          properties: { suite: { type: 'string', enum: ['monthly-v1'] } },
        },
      },
    },
    async (req, reply) => {
      // 201 even when the check itself FAILs: the result is stored either way.
      const check = await monitoring.run(req.body);
      req.audit.resourceId = check.checkId;
      return reply.code(201).send(check);
    },
  );

  app.get(
    '/internal/v1/model-checks/latest',
    { config: { operationId: 'getLatestCheck', service: 'monitor' }, schema: { querystring: noQuery } },
    async () => {
      const latest = await monitoring.latest();
      if (!latest) throw notFound('No model check has run yet.');
      return latest;
    },
  );
}
