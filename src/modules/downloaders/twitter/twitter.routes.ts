import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { TwitterQuery, TwitterResponse } from './twitter.schemas.js';
import { downloadTwitter } from './twitter.service.js';
import { shortProxyUrl } from '@modules/downloaders/_proxy/proxy.token.js';
import { publicBaseUrl } from '@shared/utils/publicBaseUrl.js';

const twitterRoutes: FastifyPluginAsyncZod = async (app) => {
  // Downloads are the most expensive thing we serve (yt-dlp/ffmpeg plus
  // up to DOWNLOAD_MAX_BYTES of proxied traffic), so they carry both a
  // per-minute limiter and the shared daily quota. Limiter first: a
  // throttled request must not consume quota.
  const limit = app.rateLimit({
    prefix: 'twitter',
    windowSec: 60,
    max: 5,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many Twitter requests',
  });
  const quota = app.quota({ message: 'Daily Twitter download quota exceeded' });

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['download'],
        summary: 'Download media from a Twitter/X post.',
        querystring: TwitterQuery,
        response: { 200: TwitterResponse },
      },
    },
    async (req) => {
      const result = await downloadTwitter(req.query.url);

      // Replace raw media URLs with signed proxy URLs
      const base = publicBaseUrl(req);
      const media = (await Promise.all(result.media.map(async (m, i) => {
        const ext = m.type === 'video' ? 'mp4' : m.type === 'gif' ? 'mp4' : 'jpg';
        const ct = m.type === 'video' || m.type === 'gif' ? 'video/mp4' : 'image/jpeg';
        return {
          ...m,
          url: await shortProxyUrl(base, m.url, {
            filename: `twitter_${i + 1}.${ext}`,
            contentType: ct,
          }),
        };
      })));

      return { ok: true as const, data: { ...result, media } };
    },
  );
};

export default twitterRoutes;
