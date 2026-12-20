import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { PresetFinderQuery, PresetFinderResponse } from './presetFinder.schemas.js';
import { findPresets } from './presetFinder.service.js';

const presetFinderRoutes: FastifyPluginAsyncZod = async (app) => {
  const quota = app.quota({ message: 'Daily preset-finder quota exceeded' });
  const limit = app.rateLimit({
    prefix: 'preset-finder',
    windowSec: 60,
    max: 5,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many preset-finder requests',
  });

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['tools'],
        summary: 'Find Alight Motion / Google Drive preset links in a TikTok video\'s comments.',
        querystring: PresetFinderQuery,
        response: { 200: PresetFinderResponse },
      },
    },
    async (req) => findPresets(req.query),
  );
};

export default presetFinderRoutes;
