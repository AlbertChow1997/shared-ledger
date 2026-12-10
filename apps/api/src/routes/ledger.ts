import type { FastifyInstance } from 'fastify';
import { isCalendarDate, localDate } from '../clock.js';
import { CATEGORIES, type Category, type ExpenseDoc, type SettlementDoc } from '../db.js';
import { computeDebts } from '../domain/balances.js';
import { splitEqually } from '../domain/split.js';
import { conflict, invalidRequest, notFound, unprocessable } from '../errors.js';
import { newId } from '../ids.js';
import { groupParams, id, noQuery, pageQuery, parseLimit } from '../schemas.js';
import { decodeCursor, encodeCursor } from '../services/cursor.js';
import { runMutation } from '../services/mutation.js';
import { entriesUpTo, requireMember, toBalances, toEntry } from '../views.js';

const MAX_AMOUNT = 100_000_000;

interface NewExpense {
  title: string;
  category: Category;
  amountMinor: number;
  occurredOn: string;
  expectedVersion: number;
  participantIds?: string[] | null;
  recurringKey?: string;
}

interface NewSettlement {
  toUserId: string;
  expectedVersion: number;
  expectedAmountMinor: number;
}

interface EntriesCursor {
  k: 'entries';
  u: string;
  g: string;
  t: string | null;
  /** Group version when the first page was read. */
  ub: number;
  /** Version of the last item returned. */
  lv: number;
}

const staleVersion = () => conflict('STALE_VERSION', 'The group changed. Refresh and confirm again.');

export async function ledgerRoutes(app: FastifyInstance) {
  const { cols, clock, config } = app.ctx;

  app.post<{ Params: { groupId: string }; Body: NewExpense }>(
    '/groups/:groupId/expenses',
    {
      config: { operationId: 'createExpense' },
      schema: {
        params: groupParams,
        querystring: noQuery,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['title', 'category', 'amountMinor', 'occurredOn', 'expectedVersion'],
          properties: {
            title: { type: 'string', minLength: 1, maxLength: 100 },
            category: { type: 'string', enum: CATEGORIES },
            amountMinor: { type: 'integer' },
            occurredOn: { type: 'string', maxLength: 10 },
            expectedVersion: { type: 'integer', minimum: 0 },
            participantIds: { type: ['array', 'null'], items: id },
            recurringKey: { type: 'string', pattern: '^[a-z0-9_-]{1,40}$' },
          },
        },
      },
    },
    async (req, reply) => {
      const userId = req.user!.userId;
      const { groupId } = req.params;
      const body = req.body;

      if (body.amountMinor < 1 || body.amountMinor > MAX_AMOUNT) {
        throw unprocessable('INVALID_AMOUNT', 'The amount must be between €0.01 and €1,000,000.00.');
      }
      if (!isCalendarDate(body.occurredOn)) throw unprocessable('INVALID_DATE', 'occurredOn must be a date (YYYY-MM-DD).');
      if (body.occurredOn > localDate(clock.now(), config.timeZone)) {
        throw unprocessable('INVALID_DATE', 'The expense date cannot be in the future.');
      }
      const explicit = body.participantIds;
      if (explicit !== undefined) {
        if (explicit === null || explicit.length === 0 || new Set(explicit).size !== explicit.length) {
          throw unprocessable('INVALID_PARTICIPANTS', 'Select at least one participant, each once.');
        }
      }

      return runMutation(req, reply, {
        actorId: userId,
        idempotent: true,
        precheck: ({ session }) => requireMember(cols, groupId, userId, session),
        work: async ({ session, now }, group) => {
          if (group.version !== body.expectedVersion) throw staleVersion();
          const participants = explicit ?? group.memberIds;
          if (participants.some((p) => !group.memberIds.includes(p))) {
            throw unprocessable('INVALID_PARTICIPANTS', 'Every participant must be a current member.');
          }
          const version = group.version + 1;
          const bumped = await cols.groups.updateOne(
            { _id: groupId, version: group.version },
            { $inc: { version: 1 } },
            { session },
          );
          if (bumped.modifiedCount !== 1) throw staleVersion();

          const entry: ExpenseDoc = {
            _id: newId('e'),
            groupId,
            version,
            createdAt: now,
            createdBy: userId,
            currency: 'EUR',
            type: 'EXPENSE',
            title: body.title,
            category: body.category,
            amountMinor: body.amountMinor,
            occurredOn: body.occurredOn,
            paidBy: userId,
            shares: splitEqually(body.amountMinor, participants),
            ...(body.recurringKey ? { recurringKey: body.recurringKey } : {}),
          };
          await cols.entries.insertOne(entry, { session });
          return { status: 201, body: toEntry(entry), groupId, resourceId: entry._id };
        },
      });
    },
  );

  app.get<{ Params: { groupId: string }; Querystring: { limit?: string; cursor?: string; type?: 'EXPENSE' | 'SETTLEMENT' } }>(
    '/groups/:groupId/entries',
    {
      config: { operationId: 'listEntries' },
      schema: {
        params: groupParams,
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: { ...pageQuery, type: { type: 'string', enum: ['EXPENSE', 'SETTLEMENT'] } },
        },
      },
    },
    async (req) => {
      const userId = req.user!.userId;
      const { groupId } = req.params;
      const limit = parseLimit(req.query.limit);
      const type = req.query.type ?? null;
      // Authorise on every page; a cursor never grants access.
      const group = await requireMember(cols, groupId, userId);

      let upper = group.version;
      let below = Number.POSITIVE_INFINITY;
      if (req.query.cursor) {
        const c = decodeCursor<EntriesCursor>(req.query.cursor, config.cursorSecret);
        if (c.k !== 'entries' || c.u !== userId || c.g !== groupId || c.t !== type) {
          throw invalidRequest('The cursor does not match this request.');
        }
        upper = c.ub;
        below = c.lv;
      }

      const versionFilter = below === Number.POSITIVE_INFINITY ? { $lte: upper } : { $lte: upper, $lt: below };
      const docs = await cols.entries
        .find({ groupId, version: versionFilter, ...(type ? { type } : {}) })
        .sort({ version: -1 })
        .limit(limit + 1)
        .toArray();
      const page = docs.slice(0, limit);
      const last = page.at(-1);
      const nextCursor =
        docs.length > limit && last
          ? encodeCursor({ k: 'entries', u: userId, g: groupId, t: type, ub: upper, lv: last.version } satisfies EntriesCursor, config.cursorSecret)
          : null;
      return { items: page.map(toEntry), nextCursor };
    },
  );

  app.get<{ Params: { groupId: string; entryId: string } }>(
    '/groups/:groupId/entries/:entryId',
    {
      config: { operationId: 'getEntry' },
      schema: {
        params: { type: 'object', additionalProperties: false, required: ['groupId', 'entryId'], properties: { groupId: id, entryId: id } },
        querystring: noQuery,
      },
    },
    async (req) => {
      const { groupId, entryId } = req.params;
      await requireMember(cols, groupId, req.user!.userId);
      // Scoped by group: an entry ID from another group is simply not found.
      const entry = await cols.entries.findOne({ _id: entryId, groupId });
      if (!entry) throw notFound();
      return toEntry(entry);
    },
  );

  app.get<{ Params: { groupId: string } }>(
    '/groups/:groupId/balances',
    { config: { operationId: 'getBalances' }, schema: { params: groupParams, querystring: noQuery } },
    async (req) => {
      const userId = req.user!.userId;
      const group = await requireMember(cols, req.params.groupId, userId);
      return toBalances(group, await entriesUpTo(cols, group._id, group.version), userId);
    },
  );

  app.post<{ Params: { groupId: string }; Body: NewSettlement }>(
    '/groups/:groupId/settlements',
    {
      config: { operationId: 'settlePair' },
      schema: {
        params: groupParams,
        querystring: noQuery,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['toUserId', 'expectedVersion', 'expectedAmountMinor'],
          properties: {
            toUserId: id,
            expectedVersion: { type: 'integer', minimum: 0 },
            expectedAmountMinor: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
    async (req, reply) => {
      const userId = req.user!.userId;
      const { groupId } = req.params;
      const { toUserId, expectedVersion, expectedAmountMinor } = req.body;
      if (toUserId === userId) throw unprocessable('INVALID_PARTICIPANTS', 'You cannot settle with yourself.');

      return runMutation(req, reply, {
        actorId: userId,
        idempotent: true,
        precheck: ({ session }) => requireMember(cols, groupId, userId, session),
        work: async ({ session, now }, group) => {
          if (!group.memberIds.includes(toUserId)) {
            throw unprocessable('INVALID_PARTICIPANTS', 'The creditor must be a current member.');
          }
          if (group.version !== expectedVersion) throw staleVersion();

          // The server derives the debtor and recomputes the full net amount.
          const debts = computeDebts(await entriesUpTo(cols, groupId, group.version, session));
          const debt = debts.find((d) => d.fromUserId === userId && d.toUserId === toUserId);
          if (!debt) throw conflict('NO_DEBT', 'You owe this member nothing.');
          if (debt.amountMinor !== expectedAmountMinor) {
            throw conflict('DEBT_CHANGED', 'The amount changed. Refresh balances and confirm again.');
          }

          const bumped = await cols.groups.updateOne(
            { _id: groupId, version: group.version },
            { $inc: { version: 1 } },
            { session },
          );
          if (bumped.modifiedCount !== 1) throw staleVersion();
          const entry: SettlementDoc = {
            _id: newId('e'),
            groupId,
            version: group.version + 1,
            createdAt: now,
            createdBy: userId,
            currency: 'EUR',
            type: 'SETTLEMENT',
            fromUserId: userId,
            toUserId,
            amountMinor: debt.amountMinor,
          };
          await cols.entries.insertOne(entry, { session });
          return { status: 201, body: toEntry(entry), groupId, resourceId: entry._id };
        },
      });
    },
  );
}
