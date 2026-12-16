import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import { requestLogRepo, shouldLog, cleanPath } from '@modules/requestLog/requestLog.repo.js';

/**
 * Records every API request into `rexapi.request_log`.
 *
 * Why a hook and not per-route code: the dashboard's "Recent requests" panel
 * was a localStorage mirror of playground clicks, so requests from a bot or
 * another device never appeared. One `onResponse` hook covers everything.
 *
 * Rules this plugin follows:
 *  - Writes are fire-and-forget. A logging failure must never surface to the
 *    caller or delay the response.
 *  - Only requests carrying an identified key/user are stored; anonymous
 *    traffic is skipped (there is no key to attribute it to, and it would be
 *    the bulk of the rows).
 *  - Fail-open: if the table is missing (migration not applied yet), the
 *    insert error is swallowed once and logging is disabled for the process
 *    so it does not spam every request.
 */

const PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000; // four times a day

export default fp(
  async (app: FastifyInstance) => {
    const repo = requestLogRepo(app.supabase);
    let disabled = false;

    app.addHook('onResponse', async (req, reply) => {
      if (disabled) return;

      // Only attribute what we can: a key or a user.
      const keyId = req.apiKey?.id ?? null;
      const userId = req.user?.id ?? null;
      if (!keyId && !userId) return;

      const path = cleanPath(req.url);
      if (!shouldLog(path)) return;

      void repo
        .insert({
          keyId,
          userId,
          method: req.method,
          path,
          status: reply.statusCode,
          durationMs: reply.elapsedTime,
        })
        .catch((err: Error) => {
          if (/could not find the table|does not exist/i.test(err.message)) {
            disabled = true;
            app.log.warn('request_log table missing — request logging disabled until restart');
            return;
          }
          app.log.debug({ err }, 'request log insert failed');
        });
    });

    // Retention: a request log left unpruned grows without bound.
    const prune = setInterval(() => {
      void repo.prune().catch((err: Error) => app.log.warn({ err }, 'request log prune failed'));
    }, PRUNE_INTERVAL_MS);
    prune.unref();

    app.addHook('onClose', async () => clearInterval(prune));
  },
  { name: 'requestLog', dependencies: [] },
);
