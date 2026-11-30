import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { FacebookQuery, FacebookResponse } from './facebook.schemas.js';
import { downloadFacebook } from './facebook.service.js';
import { shortProxyUrl } from '@modules/downloaders/_proxy/proxy.token.js';
import { publicBaseUrl } from '@shared/utils/publicBaseUrl.js';

const facebookRoutes: FastifyPluginAsyncZod = async (app) => {
  // Downloads are the most expensive thing we serve (yt-dlp/ffmpeg plus
  // up to DOWNLOAD_MAX_BYTES of proxied traffic), so they carry both a
  // per-minute limiter and the shared daily quota. Limiter first: a
  // throttled request must not consume quota.
  const limit = app.rateLimit({
    prefix: 'facebook',
    windowSec: 60,
    max: 5,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many Facebook requests',
  });
  const quota = app.quota({ message: 'Daily Facebook download quota exceeded' });

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['download'],
        summary: 'Download a Facebook video or post.',
        querystring: FacebookQuery,
        response: { 200: FacebookResponse },
      },
    },
    async (req) => {
      const result = await downloadFacebook(req.query.url);

      const base = publicBaseUrl(req);
      const media = (await Promise.all(result.media.map(async (m, i) => {
        const ext = m.type === 'video' ? 'mp4' : 'jpg';
        const ct = m.type === 'video' ? 'video/mp4' : 'image/jpeg';
        return {
          ...m,
          url: await shortProxyUrl(base, m.url, {
            filename: `facebook_${i + 1}.${ext}`,
            contentType: ct,
          }),
        };
      })));

      return { ok: true as const, data: { ...result, media } };
    },
  );
};

export default facebookRoutes;
