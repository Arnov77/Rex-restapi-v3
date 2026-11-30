import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { statSync, createReadStream } from 'node:fs';
import { basename } from 'node:path';
import { ytdlpDownloadAudio, getTempDir } from './ytdlp.js';
import { shortProxyUrl } from '@modules/downloaders/_proxy/proxy.token.js';
import { publicBaseUrl } from '@shared/utils/publicBaseUrl.js';

const Ytmp3Query = z.object({
  url: z.string().url().refine(
    (u) => /youtube\.com|youtu\.be|youtube-nocookie\.com/i.test(u),
    { message: 'Must be a valid YouTube URL' },
  ),
});

const ytmp3Routes: FastifyPluginAsyncZod = async (app) => {
  // Downloads are the most expensive thing we serve (yt-dlp/ffmpeg plus
  // up to DOWNLOAD_MAX_BYTES of proxied traffic), so they carry both a
  // per-minute limiter and the shared daily quota. Limiter first: a
  // throttled request must not consume quota.
  const limit = app.rateLimit({
    prefix: 'ytmp3',
    windowSec: 60,
    max: 5,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many YouTube MP3 requests',
  });
  const quota = app.quota({ message: 'Daily YouTube MP3 download quota exceeded' });

  // Main endpoint — returns JSON with short proxy URL
  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['download'],
        summary: 'Extract audio from a YouTube video as MP3.',
        querystring: Ytmp3Query,
      },
    },
    async (req) => {
      const result = await ytdlpDownloadAudio(req.query.url);

      const base = publicBaseUrl(req);
      const fileId = basename(result.filePath);
      const internalUrl = `${base}/api/downloader/ytmp3/file/${fileId}`;
      const proxyUrl = shortProxyUrl(base, internalUrl, {
        filename: `${result.title.replace(/[^a-zA-Z0-9 _-]/g, '')}.mp3`,
        contentType: 'audio/mpeg',
      });

      return {
        ok: true,
        data: {
          title: result.title,
          author: result.author,
          url: proxyUrl,
          format: 'mp3',
        },
      };
    },
  );

  // File serving endpoint — streams the temp mp3 (used internally by proxy)
  app.get(
    '/file/:id',
    { schema: { hide: true } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!/^[a-f0-9]+\.mp3$/.test(id)) {
        return reply.code(400).send({ ok: false, error: { message: 'Invalid file ID' } });
      }

      const filePath = `${getTempDir()}/${id}`;

      try {
        const stat = statSync(filePath);

        reply
          .type('audio/mpeg')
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

export default ytmp3Routes;
