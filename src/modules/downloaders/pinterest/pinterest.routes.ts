import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { PinterestQuery, PinterestResponse } from './pinterest.schemas.js';
import { downloadPinterest } from './pinterest.service.js';
import { shortProxyUrl } from '@modules/downloaders/_proxy/proxy.token.js';
import { publicBaseUrl } from '@shared/utils/publicBaseUrl.js';

const pinterestRoutes: FastifyPluginAsyncZod = async (app) => {
  const limit = app.rateLimit({
    prefix: 'pinterest',
    windowSec: 60,
    max: 15,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many Pinterest download requests',
  });
  const quota = app.quota({ message: 'Daily Pinterest download quota exceeded' });

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['download'],
        summary: 'Download a Pinterest image or video.',
        querystring: PinterestQuery,
        response: { 200: PinterestResponse },
      },
    },
    async (req) => {
      const result = await downloadPinterest(req.query.url);
      const base = publicBaseUrl(req);

      const media = (await Promise.all(result.media.map(async (m) => {
        const ext = m.type === 'video' ? 'mp4' : 'jpg';
        const ct = m.type === 'video' ? 'video/mp4' : 'image/jpeg';
        return {
          ...m,
          url: await shortProxyUrl(base, m.url, {
            filename: `pinterest-${result.id}.${ext}`,
            contentType: ct,
          }),
        };
      })));

      return { ok: true as const, data: { ...result, media } };
    },
  );
};

export default pinterestRoutes;
