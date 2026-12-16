import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requestLogRepo } from './requestLog.repo.js';

const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  before: z.string().datetime().optional().describe('Cursor: return rows older than this ISO timestamp.'),
});

/**
 * Request history for the signed-in user's key.
 *
 * Read-only and scoped: the JWT identifies the user, and only rows for the key
 * attached to that user are returned, so one account cannot read another's
 * traffic.
 */
const requestLogRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/',
    {
      preHandler: [app.authenticate],
      schema: {
        // Internal: the dashboard calls it, users do not.
        hide: true,
        querystring: ListQuery,
      },
    },
    async (req) => {
      const repo = requestLogRepo(app.supabase);
      const user = req.user!;

      const rows = await repo.list({
        keyId: user.apiKeyId ?? undefined,
        limit: req.query.limit,
        before: req.query.before,
      });

      // A user with no key has no attributed traffic yet.
      return { ok: true as const, data: rows };
    },
  );
};

export default requestLogRoutes;
