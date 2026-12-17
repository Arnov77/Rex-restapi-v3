import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { YoutubeStalkQuery, YoutubeStalkResponse } from './youtubeStalk.schemas.js';
import { stalkYoutube } from './youtubeStalk.service.js';

const youtubeStalkRoutes: FastifyPluginAsyncZod = async (app) => {
  const limit = app.rateLimit({
    prefix: 'youtube-stalk',
    windowSec: 60,
    max: 15,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many YouTube stalk requests, try again shortly.',
  });

  app.get('/', {
    preHandler: [limit],
    schema: {
      tags: ['stalk'],
      summary: "Look up a YouTube channel's subscribers, views, and about info.",
      querystring: YoutubeStalkQuery,
      response: { 200: YoutubeStalkResponse },
    },
  }, async (req) => stalkYoutube(req.query.channel));
};

export default youtubeStalkRoutes;
