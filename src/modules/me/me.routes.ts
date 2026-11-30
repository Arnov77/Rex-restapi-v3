import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { meService } from './me.service.js';
import { apiKeysService } from '../apiKeys/apiKeys.service.js';
import {
  ConfirmPasswordBody,
  MeResponse,
  MyKeyResponse,
  RegenerateKeyResponse,
  RevealKeyResponse,
  UsageResponse,
  SetPasswordBody,
  SetPasswordResponse,
  ChangePasswordBody,
} from './me.schemas.js';
import { accountDeletionService } from './accountDeletion.service.js';
import { Unauthorized } from '@shared/errors.js';

/**
 * Self-service routes for the authenticated user. All require a valid JWT
 * (set on register/login). Read-only endpoints just need the JWT; secret-
 * revealing or destructive ones additionally re-verify the password.
 *
 * Why JWT not API key: API keys live in the request the bot is making to
 * us. A user managing their own key from a future dashboard is a different
 * audience — they'll log in, get a JWT, and only then look up keys.
 */

const meRoutes: FastifyPluginAsyncZod = async (app) => {
  // Two limits, because the endpoints differ:
  //  - Reads (profile, key, usage) are cheap and the dashboard fires several
  //    per page load, so they get a per-user generous bucket.
  //  - Password-confirming writes are the brute-force surface (there is no
  //    lockout to fall back on), so they keep a tight per-user cap and an
  //    additional per-IP ceiling so one IP can't spray many accounts.
  // Bucketing by user first: a shared office/NAT IP must not pool the budget
  // of every account behind it.
  const readLimit = app.rateLimit({
    prefix: 'me-read',
    windowSec: 60,
    max: 60,
    keyGenerator: (req) => req.user?.id ?? req.ip,
    message: 'Too many requests',
  });
  const writeLimit = app.rateLimit({
    prefix: 'me-write',
    windowSec: 60,
    max: 10,
    keyGenerator: (req) => req.user?.id ?? req.ip,
    message: 'Too many requests',
  });
  const writeIpLimit = app.rateLimit({
    prefix: 'me-write-ip',
    windowSec: 60,
    max: 20,
    keyGenerator: (req) => req.ip,
    message: 'Too many requests',
  });

  function userId(req: { user: { id: string } | null }): string {
    if (!req.user) throw Unauthorized('Authentication required');
    return req.user.id;
  }

  app.get(
    '/',
    {
      preHandler: [app.authenticate, readLimit],
      schema: {
        hide: true,
        tags: ['me'],
        summary: 'Get the authenticated user profile',
        security: [{ bearerAuth: [] }],
        response: { 200: MeResponse },
      },
    },
    async (req) => {
      const user = await meService(app.supabase).getMe(userId(req));
      return { ok: true as const, data: { user } };
    },
  );

  app.get(
    '/key',
    {
      preHandler: [app.authenticate, readLimit],
      schema: {
        hide: true,
        tags: ['me'],
        summary: "Get the authenticated user's API key (no plaintext)",
        security: [{ bearerAuth: [] }],
        response: { 200: MyKeyResponse },
      },
    },
    async (req) => {
      const key = await meService(app.supabase).getKey(userId(req));
      return { ok: true as const, data: { key } };
    },
  );

  app.post(
    '/key/reveal',
    {
      preHandler: [app.authenticate, writeLimit, writeIpLimit],
      schema: {
        hide: true,
        tags: ['me'],
        summary: "Reveal the plaintext of the user's API key (password required)",
        description:
          'Self-provisioned user keys are not stored encrypted by default. If reveal returns 404, regenerate to get a new plaintext.',
        security: [{ bearerAuth: [] }],
        body: ConfirmPasswordBody,
        response: { 200: RevealKeyResponse },
      },
    },
    async (req) => {
      const plaintext = await meService(app.supabase).revealKey(userId(req), req.body.password);
      return { ok: true as const, data: { plaintext } };
    },
  );

  app.post(
    '/password',
    {
      preHandler: [app.authenticate, writeLimit, writeIpLimit],
      schema: {
        hide: true,
        tags: ['me'],
        summary: 'Set the first password for a provider-created account',
        description:
          'Only valid while the account has no password. Signing in with the provider keeps working afterwards.',
        security: [{ bearerAuth: [] }],
        body: SetPasswordBody,
        response: { 200: SetPasswordResponse },
      },
    },
    async (req) => {
      await meService(app.supabase).setInitialPassword(userId(req), req.body.password);
      return { ok: true as const };
    },
  );

  app.post(
    '/password/change',
    {
      preHandler: [app.authenticate, writeLimit, writeIpLimit],
      schema: {
        hide: true,
        tags: ['me'],
        summary: 'Change the password, proving the current one',
        security: [{ bearerAuth: [] }],
        body: ChangePasswordBody,
        response: { 200: SetPasswordResponse },
      },
    },
    async (req) => {
      await meService(app.supabase).changePassword(
        userId(req),
        req.body.currentPassword,
        req.body.newPassword,
      );
      return { ok: true as const };
    },
  );

  app.post(
    '/delete',
    {
      preHandler: [app.authenticate, writeLimit, writeIpLimit],
      schema: {
        hide: true,
        tags: ['me'],
        summary: 'Permanently delete the account (password required)',
        security: [{ bearerAuth: [] }],
        body: ConfirmPasswordBody,
        response: { 200: SetPasswordResponse },
      },
    },
    async (req) => {
      // Capture the key id first: deleteAccount removes the user row and the
      // key, so it can't be looked up afterwards.
      const keyId = await meService(app.supabase)
        .getMe(userId(req))
        .then((u) => u.apiKeyId);
      await accountDeletionService(app.supabase).deleteAccount(userId(req), req.body.password);
      // The deleted account's key must stop working now, not after cache TTL.
      if (keyId) app.apiKeyCache?.invalidateById(keyId);
      return { ok: true as const };
    },
  );

  app.post(
    '/key/regenerate',
    {
      preHandler: [app.authenticate, writeLimit, writeIpLimit],
      schema: {
        hide: true,
        tags: ['me'],
        summary: "Rotate the secret of the user's API key (password required)",
        description:
          'The same key id is reused, so today\'s usage counter persists — rotating the secret does not give a free quota reset.',
        security: [{ bearerAuth: [] }],
        body: ConfirmPasswordBody,
        response: { 200: RegenerateKeyResponse },
      },
    },
    async (req) => {
      const result = await meService(app.supabase).regenerateKey(userId(req), req.body.password);
      // Drop the old record so the rotated-out secret stops authenticating
      // now instead of after the cache TTL.
      app.apiKeyCache?.invalidateById(result.record.id);
      const view = apiKeysService(app.supabase).repo.publicView(result.record);
      return { ok: true as const, data: { plaintext: result.plaintext, key: view } };
    },
  );

  app.get(
    '/usage',
    {
      preHandler: [app.authenticate, readLimit],
      schema: {
        hide: true,
        tags: ['me'],
        summary: "Today's usage for the authenticated user",
        description: 'UTC daily bucket. limit/remaining are null when the tier has unlimited quota (master).',
        security: [{ bearerAuth: [] }],
        response: { 200: UsageResponse },
      },
    },
    async (req) => {
      const usage = await meService(app.supabase).getUsage(userId(req));
      return { ok: true as const, data: usage };
    },
  );
};

export default meRoutes;
