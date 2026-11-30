import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { TiktokQuery, TiktokResponse } from './tiktok.schemas.js';
import { downloadTiktok } from './tiktok.service.js';
import { shortProxyUrl } from '@modules/downloaders/_proxy/proxy.token.js';
import { publicBaseUrl } from '@shared/utils/publicBaseUrl.js';

const tiktokRoutes: FastifyPluginAsyncZod = async (app) => {
  // Downloads are the most expensive thing we serve (yt-dlp/ffmpeg plus
  // up to DOWNLOAD_MAX_BYTES of proxied traffic), so they carry both a
  // per-minute limiter and the shared daily quota. Limiter first: a
  // throttled request must not consume quota.
  const limit = app.rateLimit({
    prefix: 'tiktok',
    windowSec: 60,
    max: 5,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many TikTok requests',
  });
  const quota = app.quota({ message: 'Daily TikTok download quota exceeded' });

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['download'],
        summary: 'Download a TikTok video or slideshow.',
        querystring: TiktokQuery,
        response: { 200: TiktokResponse },
      },
    },
    async (req) => {
      const result = await downloadTiktok(req.query.url, req.raw.destroyed ? undefined : undefined);

      // Proxy all media through our domain.
      // tikwm blocks /video/music/ server-side, so audio uses
      // d.music_info.play (CDN direct URL) which IS proxyable.
      const base = publicBaseUrl(req);
      const media = await Promise.all(result.media
        .filter((m) => m.type !== 'audio') // audio is separate endpoint /api/download/ttmp3
        .map(async (m) => {
        // Skip proxy ONLY for tikwm /video/music/ paths (they 403)
        if (m.url.includes('tikwm.com/video/music/')) {
          return m; // fallback: direct URL (shouldn't happen with music_info.play fix)
        }
        const ext = m.type === 'video' ? 'mp4' : 'jpg';
        const ct = m.type === 'video' ? 'video/mp4' : 'image/jpeg';
        return {
          ...m,
          url: await shortProxyUrl(base, m.url, {
            filename: `tiktok.${ext}`,
            contentType: ct,
          }),
        };
      }));

      return { ok: true as const, data: { ...result, media } };
    },
  );
};

export default tiktokRoutes;
