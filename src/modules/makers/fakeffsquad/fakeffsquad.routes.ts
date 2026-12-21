import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { fakeffsquadService } from './fakeffsquad.service.js';
import { FakeFFSquadQuery } from './fakeffsquad.schemas.js';

const fakeffsquadRoutes: FastifyPluginAsyncZod = async (app) => {
  const quota = app.quota({ message: 'Daily fakeffsquad quota exceeded' });

  const limit = app.rateLimit({
    prefix: 'fakeffsquad',
    windowSec: 60,
    max: 10,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many fakeffsquad requests',
  });

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['maker'],
        summary: 'Generate a fake FF squad lobby image with four player names, a random template, and local custom font.',
        querystring: FakeFFSquadQuery,
      },
    },
    async (req, reply) => {
      const result = await fakeffsquadService.generate(req.query);
      const ext = result.format === 'jpeg' ? 'jpg' : result.format;

      return reply
        .header('content-type', result.mimeType)
        .header('content-length', String(result.buffer.length))
        .header('content-disposition', `inline; filename="fakeffsquad.${ext}"`)
        .header('cache-control', 'no-store, no-cache, must-revalidate')
        .header('pragma', 'no-cache')
        .header('expires', '0')
        .header('x-template-used', result.templateId)
        .send(result.buffer);
    },
  );
};

export default fakeffsquadRoutes;
