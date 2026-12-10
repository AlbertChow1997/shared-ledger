import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

export interface Config {
  mongodbUri: string;
  dbName: string;
  apiHost: string;
  apiPort: number;
  opsHost: string;
  opsPort: number;
  auditDir: string;
  modelBaseUrl: string;
  modelTimeoutMs: number;
  monitorProvider: 'local' | 'manolo';
  /** 0 disables the periodic check. Checks also run on startup, version change and demand. */
  monitorIntervalMs: number;
  /** Path to examples/monthly-v1.json; undefined uses the repository copy. */
  monitorSuitePath: string | undefined;
  /** A check older than this is treated as UNKNOWN. */
  checkStaleMs: number;
  suiteTimeoutMs: number;
  /** Bearer credential for monitoring routes on the private listener. */
  monitorToken: string | undefined;
  /** Bearer credential for the read-only audit reviewer. */
  auditToken: string | undefined;
  /** Bearer credential the app presents to the model service. */
  modelToken: string | undefined;
  /** HMAC key that binds pagination cursors. */
  cursorSecret: Buffer;
  timeZone: string;
  sessionTtlMs: number;
  inviteTtlMs: number;
  idempotencyTtlMs: number;
  auditRetentionMs: number;
}

type Env = Record<string, string | undefined>;

/** Reads NAME, or the contents of the file named by NAME_FILE (Docker secrets). */
export function readSecret(name: string, env: Env = process.env): string | undefined {
  const file = env[`${name}_FILE`];
  if (file) return readFileSync(file, 'utf8').trim() || undefined;
  return env[name] || undefined;
}

function int(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
  return value;
}

function provider(raw: string | undefined): 'local' | 'manolo' {
  const value = raw || 'local';
  if (value !== 'local' && value !== 'manolo') throw new Error('MONITOR_PROVIDER must be local or manolo');
  return value;
}

export function loadConfig(env: Env = process.env): Config {
  const mongodbUri = readSecret('MONGODB_URI', env);
  if (!mongodbUri) throw new Error('MONGODB_URI is required (use replicaSet=rs0)');
  const cursorSecret = readSecret('CURSOR_SECRET', env);
  return {
    mongodbUri,
    dbName: env.MONGODB_DB || 'ledger',
    apiHost: env.API_HOST || '127.0.0.1',
    apiPort: int(env, 'API_PORT', 8080),
    opsHost: env.OPS_HOST || '127.0.0.1',
    opsPort: int(env, 'OPS_PORT', 8081),
    auditDir: env.AUDIT_DIR || '/var/log/ledger',
    modelBaseUrl: env.MODEL_BASE_URL || 'http://model:8000',
    modelTimeoutMs: int(env, 'MODEL_TIMEOUT_MS', 2000),
    monitorProvider: provider(env.MONITOR_PROVIDER),
    monitorIntervalMs: int(env, 'MONITOR_INTERVAL_MS', 5 * 60 * 1000),
    monitorSuitePath: env.MONITOR_SUITE_PATH || undefined,
    checkStaleMs: 10 * 60 * 1000,
    suiteTimeoutMs: 15_000,
    monitorToken: readSecret('MONITOR_TOKEN', env),
    auditToken: readSecret('AUDIT_TOKEN', env),
    modelToken: readSecret('MODEL_TOKEN', env),
    // A per-process key is acceptable for the demo: cursors simply expire on restart.
    cursorSecret: cursorSecret ? Buffer.from(cursorSecret, 'utf8') : randomBytes(32),
    timeZone: 'Europe/Dublin',
    sessionTtlMs: 60 * 60 * 1000,
    inviteTtlMs: 24 * 60 * 60 * 1000,
    idempotencyTtlMs: 24 * 60 * 60 * 1000,
    auditRetentionMs: 30 * 24 * 60 * 60 * 1000,
  };
}
