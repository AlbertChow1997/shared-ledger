import type { FastifyInstance } from 'fastify';
import { conflict, forbidden, invalidRequest, notFound } from '../errors.js';
import { newId, newSecretToken, sha256 } from '../ids.js';
import { groupParams, id, noQuery } from '../schemas.js';
import { runMutation } from '../services/mutation.js';
import { entriesUpTo, memberNames, requireMember, toBalances, toEntry, toGroup } from '../views.js';

export async function groupRoutes(app: FastifyInstance) {
  const { cols, config } = app.ctx;

  app.get('/groups', { config: { operationId: 'listGroups' }, schema: { querystring: noQuery } }, async (req) => {
    const groups = await cols.groups.find({ memberIds: req.user!.userId }).sort({ createdAt: 1, _id: 1 }).toArray();
    const names = await memberNames(cols, groups);
    return { items: groups.map((g) => toGroup(g, names)) };
  });

  app.post<{ Body: { name: string } }>(
    '/groups',
    {
      config: { operationId: 'createGroup' },
      schema: {
        querystring: noQuery,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['name'],
          properties: { name: { type: 'string', minLength: 1, maxLength: 60 } },
        },
      },
    },
    async (req, reply) => {
      const userId = req.user!.userId;
      const name = req.body.name.trim();
      if (!name) throw invalidRequest('name must not be blank.');
      return runMutation(req, reply, {
        actorId: userId,
        idempotent: true,
        work: async ({ session, now }) => {
          const group = {
            _id: newId('g'),
            name,
            ownerId: userId,
            memberIds: [userId],
            currency: 'EUR' as const,
            version: 0,
            createdAt: now,
          };
          await cols.groups.insertOne(group, { session });
          // The first group created or joined becomes the default.
          await cols.users.updateOne({ _id: userId, defaultGroupId: null }, { $set: { defaultGroupId: group._id } }, { session });
          const names = await memberNames(cols, [group], session);
          return { status: 201, body: toGroup(group, names), groupId: group._id, resourceId: group._id };
        },
      });
    },
  );

  app.get<{ Params: { groupId: string } }>(
    '/groups/:groupId',
    { config: { operationId: 'getGroup' }, schema: { params: groupParams, querystring: noQuery } },
    async (req) => {
      const group = await requireMember(cols, req.params.groupId, req.user!.userId);
      return toGroup(group, await memberNames(cols, [group]));
    },
  );

  app.post<{ Params: { groupId: string } }>(
    '/groups/:groupId/invitations',
    { config: { operationId: 'createInvite' }, schema: { params: groupParams, querystring: noQuery } },
    async (req, reply) => {
      if (req.body !== undefined && req.body !== null && Object.keys(req.body as object).length > 0) {
        throw invalidRequest('This request takes no body.');
      }
      const userId = req.user!.userId;
      const { groupId } = req.params;
      // Generated outside the transaction; only its digest is stored. Shown once.
      const inviteToken = newSecretToken();
      return runMutation(req, reply, {
        actorId: userId,
        idempotent: false,
        precheck: async ({ session }) => {
          const group = await requireMember(cols, groupId, userId, session);
          if (group.ownerId !== userId) throw forbidden('Only the group owner can invite members.');
        },
        work: async ({ session, now }) => {
          const expiresAt = new Date(now.getTime() + config.inviteTtlMs);
          const invitationId = newId('inv');
          await cols.invitations.insertOne(
            {
              _id: invitationId,
              tokenDigest: sha256(inviteToken),
              groupId,
              createdBy: userId,
              createdAt: now,
              expiresAt,
              usedAt: null,
              usedBy: null,
            },
            { session },
          );
          return { status: 201, body: { inviteToken, expiresAt: expiresAt.toISOString() }, groupId, resourceId: invitationId };
        },
      });
    },
  );

  app.post<{ Body: { inviteToken: string } }>(
    '/memberships',
    {
      config: { operationId: 'joinGroup' },
      schema: {
        querystring: noQuery,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['inviteToken'],
          properties: { inviteToken: { type: 'string', minLength: 20, maxLength: 256 } },
        },
      },
    },
    async (req, reply) => {
      const userId = req.user!.userId;
      const tokenDigest = sha256(req.body.inviteToken);
      return runMutation(req, reply, {
        actorId: userId,
        idempotent: false,
        work: async ({ session, now }) => {
          const invitation = await cols.invitations.findOne({ tokenDigest }, { session });
          // Unknown, expired and used invitations look the same.
          if (!invitation || invitation.usedAt || invitation.expiresAt <= now) {
            throw notFound('Request another invitation.');
          }
          const group = await cols.groups.findOne({ _id: invitation.groupId }, { session });
          if (!group) throw notFound('Request another invitation.');
          req.audit.groupId = group._id;
          if (group.memberIds.includes(userId)) throw conflict('ALREADY_EXISTS', 'You are already a member of this group.');

          // Consume once, then update roster, version and first default atomically.
          const used = await cols.invitations.updateOne(
            { _id: invitation._id, usedAt: null },
            { $set: { usedAt: now, usedBy: userId } },
            { session },
          );
          if (used.modifiedCount !== 1) throw notFound('Request another invitation.');
          const updated = await cols.groups.findOneAndUpdate(
            { _id: group._id, version: group.version, memberIds: { $ne: userId } },
            { $push: { memberIds: userId }, $inc: { version: 1 } },
            { session, returnDocument: 'after' },
          );
          if (!updated) throw conflict('STALE_VERSION', 'The group changed. Try again.');
          await cols.users.updateOne({ _id: userId, defaultGroupId: null }, { $set: { defaultGroupId: group._id } }, { session });

          const names = await memberNames(cols, [updated], session);
          return { status: 201, body: toGroup(updated, names), groupId: group._id, resourceId: invitation._id };
        },
      });
    },
  );

  app.get<{ Querystring: { groupId?: string } }>(
    '/home',
    {
      config: { operationId: 'getHome' },
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { groupId: id } } },
    },
    async (req) => {
      const userId = req.user!.userId;
      const [user, groups] = await Promise.all([
        cols.users.findOne({ _id: userId }),
        cols.groups.find({ memberIds: userId }).sort({ createdAt: 1, _id: 1 }).toArray(),
      ]);
      const defaultGroupId = user?.defaultGroupId ?? null;
      const names = await memberNames(cols, groups);

      // A selected group is temporary; only PUT /me/default-group changes the default.
      const requested = req.query.groupId;
      if (requested) req.audit.groupId = requested;
      const active = requested
        ? groups.find((g) => g._id === requested)
        : (groups.find((g) => g._id === defaultGroupId) ?? undefined);
      if (requested && !active) throw notFound();

      if (!active) {
        return { groups: groups.map((g) => toGroup(g, names)), defaultGroupId, activeGroupId: null, balances: null, recent: [] };
      }
      // Pin the version read with the roster, then read entries up to it.
      const entries = await entriesUpTo(cols, active._id, active.version);
      return {
        groups: groups.map((g) => toGroup(g, names)),
        defaultGroupId,
        activeGroupId: active._id,
        balances: toBalances(active, entries, userId),
        recent: entries.slice(-10).reverse().map(toEntry),
      };
    },
  );
}
