import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { changelogRepo } from './changelog.repo.js';
import {
  CreateChangelogBody,
  ListChangelogQuery,
  UpdateChangelogBody,
} from './changelog.schemas.js';

const IdParam = z.object({ id: z.string().uuid() });

/**
 * Public read + master-only write. The dashboard bell and the "what's new"
 * modal both read the public list; the admin page writes to it.
 */
const changelogRoutes: FastifyPluginAsyncZod = async (app) => {
  // --- public -------------------------------------------------------------
  app.get(
    '/',
    {
      schema: {
        // Internal surface: read by the dashboard bell and the what's-new
        // modal. Hidden from the generated spec so it does not show up in the
        // endpoint browser — users have no reason to call it.
        hide: true,
        querystring: ListChangelogQuery,
      },
    },
    async (req) => {
      const repo = changelogRepo(app.supabase);
      const rows = await repo.listPublic(req.query.limit);
      return { ok: true as const, data: rows };
    },
  );

  // --- admin --------------------------------------------------------------
  app.get(
    '/all',
    {
      preHandler: [app.requireMaster],
      schema: {
        hide: true,
        querystring: ListChangelogQuery,
      },
    },
    async (req) => {
      const repo = changelogRepo(app.supabase);
      const rows = await repo.listAll(req.query.limit);
      return { ok: true as const, data: rows };
    },
  );

  app.post(
    '/',
    {
      preHandler: [app.requireMaster],
      schema: { hide: true, body: CreateChangelogBody },
    },
    async (req, reply) => {
      const repo = changelogRepo(app.supabase);
      const row = await repo.create(req.body);
      return reply.code(201).send({ ok: true as const, data: row });
    },
  );

  app.patch(
    '/:id',
    {
      preHandler: [app.requireMaster],
      schema: { hide: true, params: IdParam, body: UpdateChangelogBody },
    },
    async (req) => {
      const repo = changelogRepo(app.supabase);
      const row = await repo.update(req.params.id, req.body);
      return { ok: true as const, data: row };
    },
  );

  app.delete(
    '/:id',
    {
      preHandler: [app.requireMaster],
      schema: { hide: true, params: IdParam },
    },
    async (req, reply) => {
      const repo = changelogRepo(app.supabase);
      await repo.remove(req.params.id);
      return reply.code(204).send();
    },
  );
};

export default changelogRoutes;
