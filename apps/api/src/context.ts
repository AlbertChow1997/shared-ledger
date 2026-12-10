import type { MongoClient } from 'mongodb';
import type { Clock } from './clock.js';
import type { Config } from './config.js';
import type { Collections } from './db.js';
import type { ModelClient } from './model/client.js';
import type { MonitoringService } from './monitoring/service.js';
import type { FixedWindowLimiter, Semaphore } from './services/limits.js';

export interface AppContext {
  client: MongoClient;
  cols: Collections;
  config: Config;
  clock: Clock;
  limits: {
    loginBySource: FixedWindowLimiter;
    loginByAccount: FixedWindowLimiter;
    registerBySource: FixedWindowLimiter;
  };
  /** Caps concurrent Argon2 work so interactive requests stay responsive. */
  hashing: Semaphore;
  model: ModelClient;
  monitoring: MonitoringService;
}

export interface AuthUser {
  userId: string;
  sessionId: string;
}

export interface AuditState {
  actorId: string | null;
  groupId: string | null;
  resourceId: string | null;
  /** True once a successful write committed its own event in the same transaction. */
  written: boolean;
}

export type ServiceName = 'audit' | 'monitor';

declare module 'fastify' {
  interface FastifyInstance {
    ctx: AppContext;
  }
  interface FastifyRequest {
    user: AuthUser | null;
    audit: AuditState;
  }
  interface FastifyContextConfig {
    /** Recorded as the audit action. */
    operationId?: string;
    /** Public API: 'none' for register/login; every other route requires a session. */
    auth?: 'user' | 'none';
    /** Private listener: which service credential the route accepts. */
    service?: ServiceName;
  }
}
