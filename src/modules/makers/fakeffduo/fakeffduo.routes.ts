import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { fakeffduoService } from './fakeffduo.service.js';
import { FakeFFDuoQuery } from './fakeffduo.schemas.js';

const fakeffduoRoutes: FastifyPluginAsyncZod = async (app) => {
  const quota = app.quota({ message: 'Daily fakeffduo quota exceeded' });

  const limit = app.rateLimit({
    prefix: 'fakeffduo',
    windowSec: 60,
    max: 10,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many fakeffduo requests',
  });

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['maker'],
        summary: 'Generate a fake FF duo lobby image with two player names, a random template, and local custom font.',
        querystring: FakeFFDuoQuery,
      },
    },
    async (req, reply) => {
      const result = await fakeffduoService.generate(req.query);
      const ext = result.format === 'jpeg' ? 'jpg' : result.format;

      return reply
        .header('content-type', result.mimeType)
        .header('content-length', String(result.buffer.length))
        .header('content-disposition', `inline; filename="fakeffduo.${ext}"`)
        .header('cache-control', 'no-store, no-cache, must-revalidate')
        .header('pragma', 'no-cache')
        .header('expires', '0')
        .header('x-template-used', result.templateId)
        .send(result.buffer);
    },
  );
};

export default fakeffduoRoutes;
