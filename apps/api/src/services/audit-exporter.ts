import { mkdir, open, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import type { Collections } from '../db.js';
import { auditLine } from './audit.js';

const FILE = /^audit-(\d{4}-\d{2}-\d{2})\.jsonl$/;

/**
 * Background exporter: copies pending audit events from MongoDB to
 * `audit-YYYY-MM-DD.jsonl` (UTC day of the event), in (at, eventId) order.
 * Lines are flushed to disk before events are marked exported, and event IDs
 * already in a file are skipped, so a crash between the two steps never
 * produces duplicates. If the file is unavailable, events stay queued.
 */
export class AuditExporter {
  private readonly seen = new Map<string, Set<string>>();
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private lastPurge = 0;

  constructor(
    private readonly cols: Collections,
    private readonly dir: string,
    private readonly log: FastifyBaseLogger,
    private readonly opts: { intervalMs?: number; batchSize?: number; retentionMs?: number; now?: () => Date } = {},
  ) {}

  start(): void {
    const interval = this.opts.intervalMs ?? 1000;
    const tick = () => {
      this.running = this.exportOnce()
        .then(() => this.purgeIfDue())
        .catch((err) => this.log.error({ err }, 'ALERT audit export failed; events remain queued'))
        .finally(() => {
          this.running = undefined;
          if (this.timer) this.timer = setTimeout(tick, interval);
        });
    };
    this.timer = setTimeout(tick, interval);
  }

  async stop(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.running;
  }

  /** Exports one batch; returns how many events were marked exported. */
  async exportOnce(): Promise<number> {
    const batch = await this.cols.auditEvents
      .find({ exportedAt: null })
      .sort({ at: 1, _id: 1 })
      .limit(this.opts.batchSize ?? 500)
      .toArray();
    if (batch.length === 0) return 0;

    await mkdir(this.dir, { recursive: true });
    const byFile = new Map<string, typeof batch>();
    for (const e of batch) {
      const file = join(this.dir, `audit-${e.at.toISOString().slice(0, 10)}.jsonl`);
      byFile.set(file, [...(byFile.get(file) ?? []), e]);
    }

    for (const [file, events] of byFile) {
      const seen = await this.loadSeen(file);
      const fresh = events.filter((e) => !seen.has(e._id));
      if (fresh.length === 0) continue;
      const handle = await open(file, 'a', 0o640);
      try {
        await handle.appendFile(fresh.map(auditLine).join('\n') + '\n', 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      for (const e of fresh) seen.add(e._id);
    }

    const ids = batch.map((e) => e._id);
    await this.cols.auditEvents.updateMany({ _id: { $in: ids }, exportedAt: null }, { $set: { exportedAt: this.now() } });
    return batch.length;
  }

  /** Exports until nothing is pending. Useful in tests and on shutdown. */
  async drain(): Promise<void> {
    while ((await this.exportOnce()) > 0) {
      /* keep going */
    }
  }

  private now(): Date {
    return this.opts.now?.() ?? new Date();
  }

  private async loadSeen(file: string): Promise<Set<string>> {
    const cached = this.seen.get(file);
    if (cached) return cached;
    const ids = new Set<string>();
    let text = '';
    try {
      text = await readFile(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const id = (JSON.parse(line) as { eventId?: unknown }).eventId;
        if (typeof id === 'string') ids.add(id);
      } catch {
        // A torn final line from a crash: its event is still pending and will be rewritten.
      }
    }
    if (text && !text.endsWith('\n')) {
      const handle = await open(file, 'a', 0o640);
      try {
        await handle.appendFile('\n');
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    this.seen.set(file, ids);
    return ids;
  }

  /** Hourly: drop exported events and files past retention. Unexported events are never purged. */
  private async purgeIfDue(): Promise<void> {
    const retention = this.opts.retentionMs;
    const now = this.now();
    if (!retention || now.getTime() - this.lastPurge < 60 * 60 * 1000) return;
    this.lastPurge = now.getTime();
    const cutoff = new Date(now.getTime() - retention);
    await this.cols.auditEvents.deleteMany({ exportedAt: { $ne: null }, at: { $lt: cutoff } });
    const cutoffDay = cutoff.toISOString().slice(0, 10);
    for (const name of await readdir(this.dir).catch(() => [] as string[])) {
      const m = FILE.exec(name);
      if (m?.[1] && m[1] < cutoffDay) {
        await rm(join(this.dir, name));
        this.seen.delete(join(this.dir, name));
      }
    }
  }
}
