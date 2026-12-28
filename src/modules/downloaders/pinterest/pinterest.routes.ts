import { createReadStream, statSync } from 'node:fs';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { PinterestQuery, PinterestResponse } from './pinterest.schemas.js';
import { downloadPinterest } from './pinterest.service.js';
import { downloadPinterestVideo, getPinterestTempDir } from './pinterest.video.js';
import { shortProxyUrl } from '@modules/downloaders/_proxy/proxy.token.js';
import { publicBaseUrl } from '@shared/utils/publicBaseUrl.js';
import { getCookiesPath } from '../youtube/ytdlp.js';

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
      const base = publicBaseUrl(req);

      const result = await downloadPinterest(req.query.url).catch(async (err: any) => {
        // Pinterest only serves HLS for video pins — a manifest, not a file.
        // Download it, mux video+audio into a real mp4, and serve that.
        if (!err?.__videoPin) throw err;

        const video = await downloadPinterestVideo(
          err.pageUrl as string,
          getCookiesPath() ?? undefined,
        );
        const fileUrl = `${base}/api/downloader/pinterest/file/${video.fileId}`;
        const proxy = await shortProxyUrl(base, fileUrl, {
          filename: `pinterest-${video.fileId}.mp4`,
          contentType: 'video/mp4',
        });

        const meta = err.pinMeta as
          | { id: string; title: string | null; author: { name: string; username: string }; thumbnail: string | null }
          | undefined;

        return {
          ok: true as const,
          data: {
            id: meta?.id ?? '',
            title: meta?.title ?? null,
            description: null,
            author: meta?.author ?? { name: '', username: '' },
            board: null,
            thumbnail: meta?.thumbnail ?? null,
            media: [{ type: 'video' as const, url: proxy }],
          },
        };
      });

      if ('ok' in result) return result;

      const media = await Promise.all(
        result.media.map(async (m) => ({
          ...m,
          url: await shortProxyUrl(base, m.url, {
            filename: `pinterest-${result.id}.jpg`,
            contentType: 'image/jpeg',
          }),
        })),
      );

      return { ok: true as const, data: { ...result, media } };
    },
  );

  // Serves the muxed mp4 to the proxy. Ids are random hex from our own
  // download, and the directory holds nothing else, so traversal is impossible.
  app.get(
    '/file/:id',
    { schema: { hide: true } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!/^[a-f0-9]+\.(mp4|m4v|webm)$/.test(id)) {
        return reply.code(400).send({ ok: false, error: { message: 'Invalid file ID' } });
      }

      const filePath = `${getPinterestTempDir()}/${id}`;
      try {
        const stat = statSync(filePath);
        return reply
          .type('video/mp4')
          .header('content-length', String(stat.size))
          .header('content-disposition', `inline; filename="${id}"`)
          .header('cache-control', 'private, max-age=1800')
          .send(createReadStream(filePath));
      } catch {
        return reply.code(404).send({ ok: false, error: { message: 'File expired or not found' } });
      }
    },
  );
};

export default pinterestRoutes;
