import { MongoClient } from 'mongodb';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { ensureIndexes, waitForWritablePrimary } from './db.js';
import { AuditExporter } from './services/audit-exporter.js';

const config = loadConfig();
const client = new MongoClient(config.mongodbUri, { serverSelectionTimeoutMS: 5000 });

const { api, ops, ctx } = await buildApp({
  client,
  db: client.db(config.dbName),
  config,
  logger: { level: process.env.LOG_LEVEL ?? 'info', redact: ['req.headers.authorization', 'req.headers.cookie'] },
});
const log = api.log;

// Order matters: writable primary → indexes → routes.
await client.connect();
await waitForWritablePrimary(client, { log: (m) => log.info(m) });
await ensureIndexes(client.db(config.dbName));

const exporter = new AuditExporter(ctx.cols, config.auditDir, log, { retentionMs: config.auditRetentionMs });
exporter.start();

await ops.listen({ host: config.opsHost, port: config.opsPort });
await api.listen({ host: config.apiHost, port: config.apiPort });

// Model readiness is independent of the ledger: check on startup, then on a timer.
ctx.monitoring.start();

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, 'shutting down');
  await api.close();
  await ops.close();
  await ctx.monitoring.stop();
  await exporter.stop();
  await exporter.drain().catch((err) => log.error({ err }, 'ALERT final audit export failed'));
  await client.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
