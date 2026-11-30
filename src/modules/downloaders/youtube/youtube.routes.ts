import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { statSync, createReadStream } from 'node:fs';
import { basename } from 'node:path';
import { downloadYoutube } from './youtube.service.js';
import { getTempDir } from './ytdlp.js';
import { shortProxyUrl } from '@modules/downloaders/_proxy/proxy.token.js';
import { publicBaseUrl } from '@shared/utils/publicBaseUrl.js';

const YoutubeQuery = z.object({
  url: z.string().url().refine(
    (u) => /youtube\.com|youtu\.be|youtube-nocookie\.com/i.test(u),
    { message: 'Must be a valid YouTube URL' },
  ),
  quality: z.enum(['1080', '720', '480', '360']).default('720').optional(),
});

const youtubeRoutes: FastifyPluginAsyncZod = async (app) => {
  // Downloads are the most expensive thing we serve (yt-dlp/ffmpeg plus
  // up to DOWNLOAD_MAX_BYTES of proxied traffic), so they carry both a
  // per-minute limiter and the shared daily quota. Limiter first: a
  // throttled request must not consume quota.
  const limit = app.rateLimit({
    prefix: 'youtube',
    windowSec: 60,
    max: 5,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many YouTube video requests',
  });
  const quota = app.quota({ message: 'Daily YouTube video download quota exceeded' });

  // Main endpoint — returns JSON with short proxy URL
  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['download'],
        summary: 'Download a YouTube video.',
        querystring: YoutubeQuery,
      },
    },
    async (req) => {
      const quality = req.query.quality || '720';
      const result = await downloadYoutube(req.query.url, quality);
      const media = result.media[0]!;

      const base = publicBaseUrl(req);
      const fileId = basename(media.filePath);
      const internalUrl = `${base}/api/downloader/youtube/file/${fileId}`;
      const proxyUrl = shortProxyUrl(base, internalUrl, {
        filename: `${result.title.replace(/[^a-zA-Z0-9 _-]/g, '')} (${media.quality}).mp4`,
        contentType: 'video/mp4',
      });

      return {
        ok: true,
        data: {
          title: result.title,
          author: result.author,
          thumbnail: result.thumbnail,
          duration: result.duration,
          media: [{ type: 'video', url: proxyUrl, quality: media.quality }],
        },
      };
    },
  );

  // File serving endpoint — streams the temp mp4 (used internally by proxy)
  app.get(
    '/file/:id',
    { schema: { hide: true } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!/^[a-f0-9]+\.mp4$/.test(id)) {
        return reply.code(400).send({ ok: false, error: { message: 'Invalid file ID' } });
      }

      const filePath = `${getTempDir()}/${id}`;

      try {
        const stat = statSync(filePath);

        reply
          .type('video/mp4')
          .header('content-length', String(stat.size))
          .header('content-disposition', `inline; filename="${id}"`)
          .header('cache-control', 'private, max-age=3600');

        return reply.send(createReadStream(filePath));
      } catch {
        return reply.code(404).send({ ok: false, error: { message: 'File expired or not found' } });
      }
    },
  );
};

export default youtubeRoutes;
