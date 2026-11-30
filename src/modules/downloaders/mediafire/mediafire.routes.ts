import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { MediafireQuery, MediafireResponse } from './mediafire.schemas.js';
import { downloadMediafire } from './mediafire.service.js';

const mediafireRoutes: FastifyPluginAsyncZod = async (app) => {
  // Downloads are the most expensive thing we serve (yt-dlp/ffmpeg plus
  // up to DOWNLOAD_MAX_BYTES of proxied traffic), so they carry both a
  // per-minute limiter and the shared daily quota. Limiter first: a
  // throttled request must not consume quota.
  const limit = app.rateLimit({
    prefix: 'mediafire',
    windowSec: 60,
    max: 5,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many MediaFire requests',
  });
  const quota = app.quota({ message: 'Daily MediaFire download quota exceeded' });

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['download'],
        summary: 'Download a file from MediaFire.',
        querystring: MediafireQuery,
        response: { 200: MediafireResponse },
      },
    },
    async (req) => {
      const data = await downloadMediafire(req.query.url);
      return { ok: true as const, data };
    },
  );
};

export default mediafireRoutes;
