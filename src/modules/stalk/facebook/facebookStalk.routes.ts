import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { FacebookStalkQuery, FacebookStalkResponse } from './facebookStalk.schemas.js';
import { stalkFacebook } from './facebookStalk.service.js';

const facebookStalkRoutes: FastifyPluginAsyncZod = async (app) => {
  const limit = app.rateLimit({
    prefix: 'facebook-stalk',
    windowSec: 60,
    max: 10,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many Facebook stalk requests, try again shortly.',
  });

  app.get('/', {
    preHandler: [limit],
    schema: {
      tags: ['stalk'],
      summary: "Look up a public Facebook page or profile: followers, intro, contact.",
      querystring: FacebookStalkQuery,
      response: { 200: FacebookStalkResponse },
    },
  }, async (req) => stalkFacebook(req.query.username));
};

export default facebookStalkRoutes;
