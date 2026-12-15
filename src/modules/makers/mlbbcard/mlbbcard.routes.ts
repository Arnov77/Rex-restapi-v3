import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { mlbbDex } from '@shared/utils/mlbbdex.js';
import { mlbbCardService } from './mlbbcard.service.js';
import { MLBB_LEVELS, MLBB_MEDALS, MLBB_MODES, MlbbCardQuery } from './mlbbcard.schemas.js';

/** Abort when the client disconnects, so an upstream lookup can be dropped. */
function abortSignal(req: { raw: { once: (event: string, cb: () => void) => void } }): AbortSignal {
  const ac = new AbortController();
  req.raw.once('close', () => ac.abort());
  return ac.signal;
}

const mlbbCardRoutes: FastifyPluginAsyncZod = async (app) => {
  const quota = app.quota({ message: 'Daily MLBB card quota exceeded' });

  const limit = app.rateLimit({
    prefix: 'mlbbcard',
    windowSec: 60,
    max: 5,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many MLBB card requests',
  });

  // Skin names for a hero. Hidden from /docs and the dashboard UI (`hide: true`)
  // — it exists for bots/clients that build their own skin picker.
  app.get(
    '/heroes/:hero/skins',
    {
      schema: {
        hide: true,
        tags: ['maker'],
        summary: 'List a hero\'s skins (hidden utility endpoint).',
        params: z.object({ hero: z.string().trim().min(1).max(60) }),
      },
    },
    async (req, reply) => {
      const { hero } = req.params as { hero: string };
      const skins = await mlbbDex.listSkins(hero, abortSignal(req)).catch(() => []);
      if (!skins.length) {
        return reply.code(404).send({ ok: false, error: { message: `Hero not found or has no skins: ${hero}` } });
      }
      return { ok: true, data: { hero, skins } };
    },
  );

  // Option lists for clients that render a form (level/mode are constrained).
  app.get(
    '/options',
    {
      schema: {
        hide: true,
        tags: ['maker'],
        summary: 'Templates, levels, modes, and medals supported by the MLBB card generator.',
      },
    },
    async () => ({
      templates: [
        { id: 't1_guinevere', name: 'Template 1' },
        { id: 't2_kagura', name: 'Template 2' },
        { id: 't3_wanwan', name: 'Template 3' },
      ],
      levels: MLBB_LEVELS,
      modes: MLBB_MODES,
      medals: MLBB_MEDALS,
    }),
  );

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['maker'],
        summary: 'Render a Mobile Legends post-match card.',
        querystring: MlbbCardQuery,
      },
    },
    async (req, reply) => {
      const ac = new AbortController();
      req.raw.once('close', () => ac.abort());

      const before = mlbbCardService.cache.hits;
      const result = await mlbbCardService.generate(req.query, { signal: ac.signal });
      const cacheHit = mlbbCardService.cache.hits > before;

      return reply
        .header('content-type', result.mimeType)
        .header('content-length', String(result.buffer.length))
        .header('content-disposition', 'inline; filename="mlbb-card.png"')
        .header('cache-control', 'public, max-age=1800')
        .header('x-cache', cacheHit ? 'HIT' : 'MISS')
        .send(result.buffer);
    },
  );
};

export default mlbbCardRoutes;
