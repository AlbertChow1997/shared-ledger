import Fastify, { type FastifyInstance, type FastifyPluginAsync, type FastifyServerOptions } from 'fastify';
import type { Db, MongoClient } from 'mongodb';
import { type Clock, systemClock } from './clock.js';
import type { Config } from './config.js';
import type { AppContext, ServiceName } from './context.js';
import { collections } from './db.js';
import { forbidden, unauthorized } from './errors.js';
import { errorHandler, notFoundHandler } from './http.js';
import { newId, secretEquals, sha256 } from './ids.js';
import { groupRoutes } from './routes/groups.js';
import { identityRoutes } from './routes/identity.js';
import { insightRoutes } from './routes/insights.js';
import { ledgerRoutes } from './routes/ledger.js';
import { ModelClient } from './model/client.js';
import { LocalMonitor } from './monitoring/local.js';
import { ManoloMonitor } from './monitoring/manolo.js';
import { monitoringRoutes } from './monitoring/routes.js';
import { MonitoringService } from './monitoring/service.js';
import { loadSuite } from './monitoring/suite.js';
import type { ModelMonitor } from './monitoring/types.js';
import { opsAuditRoutes } from './routes/ops-audit.js';
import { registerAuditHooks } from './services/audit.js';
import { FixedWindowLimiter, Semaphore } from './services/limits.js';

export interface BuildOptions {
  client: MongoClient;
  db: Db;
  config: Config;
  clock?: Clock;
  logger?: FastifyServerOptions['logger'];
  /** Extra plugins for the private listener. Each route must set `config.service`. */
  opsPlugins?: FastifyPluginAsync[];
}

const BEARER = /^Bearer ([A-Za-z0-9._~+/=-]{1,512})$/;

function baseOptions(logger: BuildOptions['logger']): FastifyServerOptions {
  return {
    logger: logger ?? false,
    genReqId: () => newId('req'),
    bodyLimit: 64 * 1024,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, useDefaults: false, allErrors: false } },
  };
}

export async function buildApp(opts: BuildOptions): Promise<{ api: FastifyInstance; ops: FastifyInstance; ctx: AppContext }> {
  const api = Fastify(baseOptions(opts.logger));
  const { config } = opts;
  const clock = opts.clock ?? systemClock;
  const cols = collections(opts.db);
  const model = new ModelClient(config.modelBaseUrl, config.modelToken, config.modelTimeoutMs);
  // The provider comes from configuration only; the two are independent of ledger writes.
  const monitor: ModelMonitor =
    config.monitorProvider === 'manolo'
      ? new ManoloMonitor(clock)
      : new LocalMonitor(model, loadSuite(config.monitorSuitePath), clock, config.suiteTimeoutMs);
  const ctx: AppContext = {
    client: opts.client,
    cols,
    config,
    clock,
    limits: {
      loginBySource: new FixedWindowLimiter(30, 15 * 60 * 1000),
      loginByAccount: new FixedWindowLimiter(10, 15 * 60 * 1000),
      registerBySource: new FixedWindowLimiter(20, 60 * 60 * 1000),
    },
    hashing: new Semaphore(2),
    model,
    monitoring: new MonitoringService(cols, monitor, clock, api.log, {
      staleMs: config.checkStaleMs,
      intervalMs: config.monitorIntervalMs,
    }),
  };

  // Public listener: browser API under /api/v1 with user sessions.
  api.decorate('ctx', ctx);
  registerAuditHooks(api);
  api.setErrorHandler(errorHandler);
  api.setNotFoundHandler(notFoundHandler);
  api.addHook('onRequest', async (req) => {
    // Fail closed: every route needs a session unless it opts out.
    if (req.is404 || req.routeOptions.config?.auth === 'none') return;
    const m = BEARER.exec(req.headers.authorization ?? '');
    if (!m?.[1]) throw unauthorized();
    const session = await ctx.cols.sessions.findOne({ tokenDigest: sha256(m[1]) });
    if (!session || session.revokedAt || session.expiresAt <= ctx.clock.now()) throw unauthorized();
    req.user = { userId: session.userId, sessionId: session._id };
    req.audit.actorId = session.userId;
  });
  await api.register(
    async (v1) => {
      await v1.register(identityRoutes);
      await v1.register(groupRoutes);
      await v1.register(ledgerRoutes);
      await v1.register(insightRoutes);
    },
    { prefix: '/api/v1' },
  );

  // Private listener: operations, with separate service credentials only.
  const ops = Fastify(baseOptions(opts.logger));
  ops.decorate('ctx', ctx);
  registerAuditHooks(ops);
  ops.setErrorHandler(errorHandler);
  ops.setNotFoundHandler(notFoundHandler);
  ops.addHook('onRequest', async (req) => {
    if (req.is404) return;
    const wanted = req.routeOptions.config?.service;
    const m = BEARER.exec(req.headers.authorization ?? '');
    const presented = m?.[1];
    if (!wanted || !presented) throw unauthorized();
    const tokens: Record<ServiceName, string | undefined> = {
      audit: ctx.config.auditToken,
      monitor: ctx.config.monitorToken,
    };
    const matched = (Object.keys(tokens) as ServiceName[]).find((name) => {
      const expected = tokens[name];
      return expected !== undefined && secretEquals(presented, expected);
    });
    if (!matched) throw unauthorized(); // includes user session tokens
    req.audit.actorId = `svc_${matched}`;
    if (matched !== wanted) throw forbidden();
  });
  await ops.register(opsAuditRoutes);
  await ops.register(monitoringRoutes);
  for (const plugin of opts.opsPlugins ?? []) await ops.register(plugin);

  return { api, ops, ctx };
}
