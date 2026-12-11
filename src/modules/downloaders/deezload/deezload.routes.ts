import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { statSync, createReadStream } from 'node:fs';
import { basename, resolve } from 'node:path';
import { DeezloadQuery, DeezloadResponse } from './deezload.schemas.js';
import { downloadDeezload } from './deezload.service.js';
import { shortProxyUrl } from '@modules/downloaders/_proxy/proxy.token.js';
import { cache, inflight, normalizeQuery, trackFile, type DeezloadEntry } from './deezload.store.js';

import { loadEnv as _loadEnv } from '../../../config/env.js';
import { publicBaseUrl } from '@shared/utils/publicBaseUrl.js';
const _env = _loadEnv();
const DOWNLOAD_DIR = _env.DEEZLOAD_DOWNLOAD_DIR
  ? resolve(_env.DEEZLOAD_DOWNLOAD_DIR)
  : resolve(process.cwd(), 'downloads');


function parseQuery(raw: string): { title: string; artist?: string } {
  const dashIdx = raw.indexOf(' - ');
  if (dashIdx === -1) return { title: raw.trim() };
  const title = raw.slice(0, dashIdx).trim();
  const artist = raw.slice(dashIdx + 3).trim() || undefined;
  return { title, artist };
}

function parseDescription(desc: string | null): { artist: string | null; album: string | null } {
  if (!desc) return { artist: null, album: null };
  const artistMatch = desc.match(/Artist:\s*(.+)/i);
  const albumMatch = desc.match(/Album:\s*(.+)/i);
  return {
    artist: artistMatch?.[1]?.trim() || null,
    album: albumMatch?.[1]?.trim() || null,
  };
}

const deezloadRoutes: FastifyPluginAsyncZod = async (app) => {
  const limit = app.rateLimit({
    prefix: 'deezload',
    windowSec: 60,
    max: 5,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many DeezLoad download requests',
  });
  const quota = app.quota({ message: 'Daily Deezer download quota exceeded' });

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['download'],
        summary: 'Download music from DeezLoad (FLAC).',
        description: 'Accepts a song title, or "title - artist" for better matching.',
        querystring: DeezloadQuery,
        response: { 200: DeezloadResponse },
      },
    },
    async (req, reply) => {
      const { title, artist } = parseQuery(req.query.query);
      const base = publicBaseUrl(req);

      const key = normalizeQuery(title) + (artist ? `|${artist.toLowerCase()}` : '');
      const hitsBefore = cache.hits;

      let entry = cache.get(key);

      if (!entry) {
        let promise = inflight.get(key);
        if (!promise) {
          promise = downloadDeezload(title, artist)
            .then((result): DeezloadEntry => {
              const e: DeezloadEntry = {
                filePath: result.file_path,
                fileName: result.file_name,
                title: result.title,
                description: result.description,
                duration: result.duration ?? null,
                expiresAt: Date.now() + 60 * 60 * 1000,
              };
              cache.set(key, e);
              trackFile(result.file_path);
              return e;
            })
            .finally(() => inflight.delete(key));
          inflight.set(key, promise);
        }
        entry = await promise;
      }

      const cacheHit = cache.hits > hitsBefore;
      const fileId = basename(entry.filePath);
      const internalUrl = `${base}/api/downloader/deezload/file/${encodeURIComponent(fileId)}`;
      const url = await shortProxyUrl(base, internalUrl, {
        filename: entry.fileName,
        contentType: 'audio/flac',
      });
      const { artist: parsedArtist, album } = parseDescription(entry.description);

      return reply
        .header('x-cache', cacheHit ? 'HIT' : 'MISS')
        .send({
          ok: true as const,
          data: {
            title: entry.title,
            artist: parsedArtist,
            album,
            filename: entry.fileName,
            duration: entry.duration,
            format: 'flac' as const,
            url,
          },
        });
    },
  );

  app.get(
    '/file/:id',
    { schema: { hide: true } },
    async (req, reply) => {
      const { id } = req.params as { id: string };

      // Allowlist: hanya izinkan karakter aman (hex + extension audio)
      if (!id || id.length > 200 || /[\/\\\x00-\x1f]/.test(id) || id.startsWith('.')) {
        return reply.code(400).send({ ok: false, error: { message: 'Invalid file ID' } });
      }

      // Containment check — pastikan file benar-benar di dalam DOWNLOAD_DIR
      const filePath = resolve(DOWNLOAD_DIR, basename(id));
      if (!filePath.startsWith(DOWNLOAD_DIR + '/')) {
        return reply.code(403).send({ ok: false, error: { message: 'Access denied' } });
      }

      try {
        const stat = statSync(filePath);
        const safeName = id.replace(/[^\x20-\x7e]|["\\]/g, '_');
        reply
          .type('audio/flac')
          .header('content-length', String(stat.size))
          .header('content-disposition', `inline; filename="${safeName}"`)
          .header('cache-control', 'private, max-age=3600');
        return reply.send(createReadStream(filePath));
      } catch {
        return reply.code(404).send({ ok: false, error: { message: 'File expired or not found' } });
      }
    },
  );
};

export default deezloadRoutes;