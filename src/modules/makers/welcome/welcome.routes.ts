import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { welcomeService } from './welcome.service.js';
import { WelcomeQuery } from './welcome.schemas.js';

/** Welcome / leave member card — one endpoint, two events, two designs. */
const welcomeRoutes: FastifyPluginAsyncZod = async (app) => {
  const quota = app.quota({ message: 'Daily welcome-card quota exceeded' });
  const limit = app.rateLimit({
    prefix: 'welcome',
    windowSec: 60,
    max: 5,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many welcome-card requests',
  });

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['maker'],
        summary: 'Render a welcome or leave member card (2 templates).',
        querystring: WelcomeQuery,
      },
    },
    async (req, reply) => {
      const ac = new AbortController();
      req.raw.once('close', () => ac.abort());

      const result = await welcomeService.generate(req.query);

      return reply
        .header('content-type', result.mimeType)
        .header('cache-control', 'public, max-age=1800')
        .send(result.buffer);
    },
  );
};

export default welcomeRoutes;
