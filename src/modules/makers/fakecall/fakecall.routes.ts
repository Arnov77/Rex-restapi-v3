import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { fakecallService } from './fakecall.service.js';
import { FakeCallQuery } from './fakecall.schemas.js';

const fakecallRoutes: FastifyPluginAsyncZod = async (app) => {
  const quota = app.quota({ message: 'Daily fakecall quota exceeded' });

  const limit = app.rateLimit({
    prefix: 'fakecall',
    windowSec: 60,
    max: 10,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many fakecall requests',
  });

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['maker'],
        summary: 'Render a fake WhatsApp incoming-call screen (name, duration, photo).',
        querystring: FakeCallQuery,
      },
    },
    async (req, reply) => {
      const result = await fakecallService.generate(req.query);
      const ext = result.format === 'jpeg' ? 'jpg' : result.format;

      return reply
        .header('content-type', result.mimeType)
        .header('content-length', String(result.buffer.length))
        .header('content-disposition', `inline; filename="fakecall.${ext}"`)
        .header('cache-control', 'private, max-age=1800')
        .send(result.buffer);
    },
  );
};

export default fakecallRoutes;
