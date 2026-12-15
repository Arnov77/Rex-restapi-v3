import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { lyricsService } from './lyrics.service.js';
import { LyricsQuery } from './lyrics.schemas.js';

/**
 * Song lyrics (LRCLIB). Free upstream, so the limits here are generous but
 * still bounded per key/IP.
 */
const lyricsRoutes: FastifyPluginAsyncZod = async (app) => {
  const quota = app.quota({ message: 'Daily lyrics quota exceeded' });
  const limit = app.rateLimit({
    prefix: 'lyrics',
    windowSec: 60,
    max: 20,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many lyrics requests',
  });

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['search'],
        summary: 'Song lyrics: plain text and LRC time-synced lines.',
        querystring: LyricsQuery,
      },
    },
    async (req) => {
      const ac = new AbortController();
      req.raw.once('close', () => ac.abort());

      const record = await lyricsService.findLyrics(req.query, ac.signal);

      // JSON.stringify drops undefined, so the key disappears entirely.
      const { syncedLyrics, ...rest } = record;
      return {
        ok: true as const,
        data: req.query.synced ? record : rest,
      };
    },
  );
};

export default lyricsRoutes;
