import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { TiktokQuery, TiktokResponse } from './tiktok.schemas.js';
import { downloadTiktok, openTiktokMedia } from './tiktok.service.js';
import { shortProxyUrl } from '@modules/downloaders/_proxy/proxy.token.js';
import { sendUpstream } from '@modules/downloaders/_proxy/streamProxy.js';
import { publicBaseUrl } from '@shared/utils/publicBaseUrl.js';

// The service hands back URLs its own token can open (an Apify store), so
// this download route streams the file from our response instead of
// returning a link. It is fetched without the /p/ proxy in between.
const IMAGE_CONTENT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

function imageMeta(url: string): { ext: string; contentType: string } {
  try {
    const match = new URL(url).pathname.match(/\.(jpe?g|png|webp|gif)$/i);
    const raw = match?.[1]?.toLowerCase();
    const ext = raw === 'jpeg' ? 'jpg' : (raw ?? 'jpg');
    return { ext, contentType: IMAGE_CONTENT_TYPES[ext] ?? 'image/jpeg' };
  } catch {
    return { ext: 'jpg', contentType: 'image/jpeg' };
  }
}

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
    '/download',
    {
      preHandler: [limit, quota],
      schema: {
        hide: true,
        tags: ['download'],
        summary: 'Download the TikTok video file itself.',
        querystring: TiktokQuery,
      },
    },
    async (req, reply) => {
      const upstream = await openTiktokMedia(req.query.url);
      return sendUpstream(req, reply, upstream, {
        url: req.query.url,
        exp: 0, // streamed now, never stored as a token
        filename: 'tiktok.mp4',
        contentType: 'video/mp4',
      });
    },
  );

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
      const result = await downloadTiktok(req.query.url);

      // Proxy all media through our domain.
      const base = publicBaseUrl(req);
      const media = await Promise.all(result.media
        .filter((m) => m.type !== 'audio') // audio is separate endpoint /api/download/ttmp3
        .map(async (m, i) => {
        const { ext, contentType } = m.type === 'image'
          ? imageMeta(m.url)
          : { ext: 'mp4', contentType: 'video/mp4' };
        const filename = m.type === 'image' ? `tiktok-${i + 1}.${ext}` : `tiktok.${ext}`;
        return {
          ...m,
          url: await shortProxyUrl(base, m.url, {
            filename,
            contentType,
          }),
        };
      }));

      return { ok: true as const, data: { ...result, media } };
    },
  );
};

export default tiktokRoutes;
