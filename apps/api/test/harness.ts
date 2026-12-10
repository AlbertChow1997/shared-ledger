import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { MongoClient } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { AppContext } from '../src/context.js';
import { ensureIndexes } from '../src/db.js';

export const AUDIT_TOKEN = 'test-audit-token-0123456789';
export const MONITOR_TOKEN = 'test-monitor-token-0123456789';

export interface Harness {
  api: FastifyInstance;
  ops: FastifyInstance;
  ctx: AppContext;
  auditDir: string;
  close(): Promise<void>;
}

let replSet: MongoMemoryReplSet | undefined;

/** A fresh database on a shared single-node replica set (transactions need one). */
export async function startHarness(env: Record<string, string> = {}): Promise<Harness> {
  replSet ??= await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  const uri = replSet.getUri();
  const client = new MongoClient(uri);
  await client.connect();
  const dbName = `ledger_${randomUUID().replaceAll('-', '')}`;
  const db = client.db(dbName);
  await ensureIndexes(db);
  const auditDir = await mkdtemp(join(tmpdir(), 'ledger-audit-'));
  const config = loadConfig({
    MONGODB_URI: uri,
    MONGODB_DB: dbName,
    AUDIT_DIR: auditDir,
    AUDIT_TOKEN,
    MONITOR_TOKEN,
    // Nothing listens here, so a stray model call fails fast as UNREACHABLE.
    MODEL_BASE_URL: 'http://127.0.0.1:9',
    MONITOR_INTERVAL_MS: '0',
    ...env,
  });
  const { api, ops, ctx } = await buildApp({ client, db, config });
  await api.ready();
  await ops.ready();
  return {
    api,
    ops,
    ctx,
    auditDir,
    async close() {
      await api.close();
      await ops.close();
      await db.dropDatabase();
      await client.close();
    },
  };
}

export async function stopReplSet() {
  await replSet?.stop();
  replSet = undefined;
}

export interface Account {
  userId: string;
  token: string;
  name: string;
}

export class Client {
  constructor(private readonly api: FastifyInstance) {}

  async call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, opts: { token?: string; body?: unknown; key?: string; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { ...opts.headers };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    if (opts.key) headers['idempotency-key'] = opts.key;
    const res = await this.api.inject({
      method,
      url: `/api/v1${url}`,
      headers,
      ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
    });
    const json = res.body ? (res.json() as Record<string, any>) : null;
    return { status: res.statusCode, body: json as any, headers: res.headers };
  }

  async signUp(name: string): Promise<Account> {
    const email = `${name.toLowerCase()}@example.test`;
    const password = `correct horse battery ${name}`;
    const reg = await this.call('POST', '/auth/register', { body: { email, password, displayName: name } });
    if (reg.status !== 201) throw new Error(`register ${name}: ${reg.status} ${JSON.stringify(reg.body)}`);
    const login = await this.call('POST', '/auth/login', { body: { email, password } });
    if (login.status !== 200) throw new Error(`login ${name}: ${login.status}`);
    return { userId: reg.body.userId, token: login.body.accessToken, name };
  }

  /** Owner invites, invitee joins. */
  async invite(owner: Account, groupId: string, invitee: Account) {
    const inv = await this.call('POST', `/groups/${groupId}/invitations`, { token: owner.token });
    if (inv.status !== 201) throw new Error(`invite: ${inv.status}`);
    const join = await this.call('POST', '/memberships', { token: invitee.token, body: { inviteToken: inv.body.inviteToken } });
    if (join.status !== 201) throw new Error(`join: ${join.status} ${JSON.stringify(join.body)}`);
    return join.body;
  }
}

export const key = () => randomUUID();

/** Audit events are written after the response; wait until they land. */
export async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, timeoutMs = 3000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
}
