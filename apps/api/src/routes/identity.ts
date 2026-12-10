import type { FastifyInstance } from 'fastify';
import { invalidRequest, notFound, rateLimited, unauthorized } from '../errors.js';
import { newId, newSecretToken, sha256 } from '../ids.js';
import { displayName, email, id, noQuery, password } from '../schemas.js';
import { runMutation } from '../services/mutation.js';
import { burnVerify, hashPassword, needsRehash, verifyPassword } from '../services/passwords.js';
import { requireMember, toMe } from '../views.js';

const normalizeEmail = (value: string) => value.trim().toLowerCase();

export async function identityRoutes(app: FastifyInstance) {
  const { cols, config, limits, hashing } = app.ctx;

  app.post<{ Body: { email: string; password: string; displayName: string } }>(
    '/auth/register',
    {
      config: { operationId: 'register', auth: 'none' },
      schema: {
        querystring: noQuery,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['email', 'password', 'displayName'],
          properties: { email, password, displayName },
        },
      },
    },
    async (req, reply) => {
      if (!limits.registerBySource.hit(req.ip)) throw rateLimited();
      const name = req.body.displayName.trim();
      if (!name) throw invalidRequest('displayName must not be blank.');
      // Passwords keep their spaces and are never truncated.
      const passwordHash = await hashing.run(() => hashPassword(req.body.password));
      const userId = newId('u');
      try {
        return await runMutation(req, reply, {
          actorId: userId,
          idempotent: false,
          work: async ({ session, now }) => {
            const user = {
              _id: userId,
              emailNormalized: normalizeEmail(req.body.email),
              displayName: name,
              passwordHash,
              defaultGroupId: null,
              createdAt: now,
            };
            await cols.users.insertOne(user, { session });
            return { status: 201, body: toMe(user), resourceId: userId };
          },
        });
      } catch (err) {
        req.audit.actorId = null; // the account was not created
        throw err;
      }
    },
  );

  app.post<{ Body: { email: string; password: string } }>(
    '/auth/login',
    {
      config: { operationId: 'login', auth: 'none' },
      schema: {
        querystring: noQuery,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['email', 'password'],
          properties: { email, password },
        },
      },
    },
    async (req, reply) => {
      const emailNormalized = normalizeEmail(req.body.email);
      const bySource = limits.loginBySource.hit(req.ip);
      const byAccount = limits.loginByAccount.hit(sha256(emailNormalized));
      if (!bySource || !byAccount) throw rateLimited();

      const user = await cols.users.findOne({ emailNormalized });
      const ok = await hashing.run(() =>
        user ? verifyPassword(user.passwordHash, req.body.password) : burnVerify(req.body.password),
      );
      // One generic answer for unknown email and wrong password.
      if (!user || !ok) throw unauthorized('Email or password is incorrect.');

      const upgradedHash = needsRehash(user.passwordHash)
        ? await hashing.run(() => hashPassword(req.body.password))
        : null;
      const token = newSecretToken();

      return runMutation(req, reply, {
        actorId: user._id,
        idempotent: false,
        work: async ({ session, now }) => {
          const expiresAt = new Date(now.getTime() + config.sessionTtlMs);
          const sessionId = newId('s');
          await cols.sessions.insertOne(
            { _id: sessionId, tokenDigest: sha256(token), userId: user._id, createdAt: now, expiresAt, revokedAt: null },
            { session },
          );
          if (upgradedHash) {
            await cols.users.updateOne({ _id: user._id }, { $set: { passwordHash: upgradedHash } }, { session });
          }
          return {
            status: 200,
            body: { accessToken: token, tokenType: 'Bearer', expiresAt: expiresAt.toISOString(), user: toMe(user) },
            resourceId: sessionId,
          };
        },
      });
    },
  );

  app.delete(
    '/auth/session',
    { config: { operationId: 'logout' }, schema: { querystring: noQuery } },
    async (req, reply) => {
      const user = req.user!;
      return runMutation(req, reply, {
        actorId: user.userId,
        idempotent: false,
        work: async ({ session, now }) => {
          await cols.sessions.updateOne({ _id: user.sessionId }, { $set: { revokedAt: now } }, { session });
          return { status: 204, body: null, resourceId: user.sessionId };
        },
      });
    },
  );

  app.get('/me', { config: { operationId: 'getMe' }, schema: { querystring: noQuery } }, async (req) => {
    const user = await cols.users.findOne({ _id: req.user!.userId });
    if (!user) throw unauthorized();
    return toMe(user);
  });

  app.put<{ Body: { groupId: string } }>(
    '/me/default-group',
    {
      config: { operationId: 'setDefaultGroup' },
      schema: {
        querystring: noQuery,
        body: { type: 'object', additionalProperties: false, required: ['groupId'], properties: { groupId: id } },
      },
    },
    async (req, reply) => {
      const userId = req.user!.userId;
      const { groupId } = req.body;
      req.audit.groupId = groupId;
      return runMutation(req, reply, {
        actorId: userId,
        idempotent: false,
        precheck: ({ session }) => requireMember(cols, groupId, userId, session),
        work: async ({ session }) => {
          const user = await cols.users.findOneAndUpdate(
            { _id: userId },
            { $set: { defaultGroupId: groupId } },
            { session, returnDocument: 'after' },
          );
          if (!user) throw notFound();
          return { status: 200, body: toMe(user), groupId };
        },
      });
    },
  );

}
