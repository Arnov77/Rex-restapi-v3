import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { createReadStream, statSync } from 'node:fs';
import { z } from 'zod';
import { SpotifyQuery, SpotifyResponse } from './spotify.schemas.js';
import { downloadSpotify } from './spotify.service.js';
import { getSpotifyFile } from './spotify.store.js';
import { shortProxyUrl } from '@modules/downloaders/_proxy/proxy.token.js';
import { publicBaseUrl } from '@shared/utils/publicBaseUrl.js';

const spotifyRoutes: FastifyPluginAsyncZod = async (app) => {
  const limit = app.rateLimit({
    prefix: 'spotify',
    windowSec: 60,
    max: 5,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many Spotify download requests',
  });
  const quota = app.quota({ message: 'Daily Spotify download quota exceeded' });

  // GET /api/downloader/spotify
  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['download'],
        summary: 'Download a Spotify track, album, or playlist.',
        querystring: SpotifyQuery,
        response: { 200: SpotifyResponse },
      },
    },
    async (req) => {
      const base = publicBaseUrl(req);
      const { type, tracks } = await downloadSpotify(req.query.q, base);
      return { ok: true as const, data: { type, tracks } };
    },
  );

  // GET /api/downloader/spotify/file/:id — serve file MP3 (dipanggil oleh proxy internal)
  app.get(
    '/file/:id',
    { schema: { hide: true, params: z.object({ id: z.string() }) } },
    async (req, reply) => {
      const entry = getSpotifyFile(req.params.id);
      if (!entry) {
        return reply.code(404).send({ ok: false, error: { message: 'File not found or has expired.' } });
      }

      let stat: ReturnType<typeof statSync>;
      try {
        stat = statSync(entry.filePath);
      } catch {
        return reply.code(404).send({ ok: false, error: { message: 'File not found on disk.' } });
      }

      const fileSize = stat.size;
      const rangeHeader = req.headers['range'];
      const safeFilename = encodeURIComponent(entry.filename);

      if (rangeHeader) {
        // Partial content untuk streaming
        const match = rangeHeader.match(/bytes=(\d*)-(\d*)/);
        const start = match?.[1] ? parseInt(match[1], 10) : 0;
        const end = match?.[2] ? parseInt(match[2], 10) : fileSize - 1;

        if (start >= fileSize || end >= fileSize || start > end) {
          return reply.code(416).header('content-range', `bytes */${fileSize}`).send();
        }

        return reply
          .code(206)
          .header('content-type', entry.contentType)
          .header('content-length', String(end - start + 1))
          .header('content-range', `bytes ${start}-${end}/${fileSize}`)
          .header('accept-ranges', 'bytes')
          .header('content-disposition', `inline; filename="${safeFilename}"`)
          .header('cache-control', 'private, max-age=600')
          .send(createReadStream(entry.filePath, { start, end }));
      }

      // Full response dengan inline supaya bisa di-stream/play di browser
      return reply
        .code(200)
        .header('content-type', entry.contentType)
        .header('content-length', String(fileSize))
        .header('accept-ranges', 'bytes')
        .header('content-disposition', `inline; filename="${safeFilename}"`)
        .header('cache-control', 'private, max-age=600')
        .send(createReadStream(entry.filePath));
    },
  );
};

export default spotifyRoutes;