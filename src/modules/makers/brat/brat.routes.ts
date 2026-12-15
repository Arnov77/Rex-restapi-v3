import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { bratService } from './brat.service.js';
import { BratQuery, BratV2Query } from './brat.schemas.js';

const bratRoutes: FastifyPluginAsyncZod = async (app) => {
  // Per-minute rate-limit first, so a throttled request never consumes the
  // daily quota (counting costs a DB write).
  // Master keys bypass the quota check entirely.
  const quota = app.quota({ message: 'Daily brat quota exceeded' });

  // Brat is heavier than screenshot when format=gif (multiple frames + GIF
  // encode). Same per-key/IP bucket as screenshot keeps the API surface
  // predictable for clients juggling both endpoints.
  const limit = app.rateLimit({
    prefix: 'brat',
    windowSec: 60,
    max: 5,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many brat requests',
  });

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['maker'],
        summary: 'Render a brat-style caption image.',
        querystring: BratQuery,
        // No `response` schema: fastify-type-provider-zod expects Zod here,
        // and binary image bytes don't fit a Zod shape. Swagger still lists
        // the endpoint correctly without it.
      },
    },
    async (req, reply) => {
      const ac = new AbortController();
      req.raw.once('close', () => ac.abort());

      const before = bratService.cache.hits;
      const result = await bratService.generate(req.query, { signal: ac.signal });
      const cacheHit = bratService.cache.hits > before;
      const ext = result.format === 'jpeg' ? 'jpg' : result.format;
      return reply
        .header('content-type', result.mimeType)
        .header('content-length', String(result.buffer.length))
        .header('content-disposition', `inline; filename="brat.${ext}"`)
        .header('cache-control', 'public, max-age=1800')
        .header('x-cache', cacheHit ? 'HIT' : 'MISS')
        .send(result.buffer);
    },
  );

  app.get(
    '/v2',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['maker'],
        summary: 'Render an animated brat-style v2 MP4 video.',
        querystring: BratV2Query,
      },
    },
    async (req, reply) => {
      const ac = new AbortController();
      req.raw.once('close', () => ac.abort());

      const before = bratService.cache.hits;
      const result = await bratService.generateV2(req.query, { signal: ac.signal });
      const cacheHit = bratService.cache.hits > before;
      return reply
        .header('content-type', result.mimeType)
        .header('content-length', String(result.buffer.length))
        .header('content-disposition', 'inline; filename="bratv2.mp4"')
        .header('cache-control', 'public, max-age=1800')
        .header('x-cache', cacheHit ? 'HIT' : 'MISS')
        .send(result.buffer);
    },
  );
};

export default bratRoutes;
