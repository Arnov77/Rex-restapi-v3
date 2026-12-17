import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AppError } from '@shared/errors.js';
import { loadEnv } from '../../../config/env.js';
import { recognize } from './music.service.js';
import { MusicRecognizeQuery } from './music.schemas.js';

/**
 * Music recognition. Two ways in, chosen by content-type:
 *   - multipart/form-data with a `file` field  → upload
 *   - GET/POST with ?url=<public audio url>    → link
 *
 * Uploads are written to a temp file inside the static root and served from
 * this app, because the Apify actor can only fetch a public URL. The file is
 * deleted as soon as the run returns.
 */

const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // WhatsApp voice notes are far smaller
const ALLOWED_EXT = new Set(['.mp3', '.m4a', '.aac', '.wav', '.ogg', '.opus', '.flac', '.mp4', '.webm']);

function publicBase(): string {
  const env = loadEnv();
  return (env.PUBLIC_BASE_URL ?? `http://127.0.0.1:${env.PORT ?? 3000}`).replace(/\/$/, '');
}

/**
 * Uploaded clips live in memory for the length of one recognition run.
 *
 * Writing them under public/ does not work: @fastify/static is registered with
 * wildcard:false, so it will not serve files created after boot. A tiny
 * in-memory route keeps the clip reachable for the few seconds Apify needs.
 */
const clips = new Map<string, { buffer: Buffer; expiresAt: number }>();
const CLIP_TTL_MS = 5 * 60 * 1000;

function storeClip(buffer: Buffer, ext: string): string {
  const id = `${randomUUID()}${ext}`;
  clips.set(id, { buffer, expiresAt: Date.now() + CLIP_TTL_MS });

  // Opportunistic sweep: a clip that was never fetched must not live forever.
  for (const [key, value] of clips) {
    if (value.expiresAt < Date.now()) clips.delete(key);
  }
  return id;
}

const musicRoutes: FastifyPluginAsyncZod = async (app) => {
  const quota = app.quota({ message: 'Daily music-recognition quota exceeded' });
  const limit = app.rateLimit({
    prefix: 'music',
    windowSec: 60,
    max: 10,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many music-recognition requests',
  });

  app.post(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['tools'],
        summary: 'Identify a song from an audio clip (upload a file or pass ?url=).',
        // The dashboard attaches a body to every endpoint that declares one,
        // and GET/HEAD cannot carry a body — so this operation is POST-only.
        // Link-only callers still get a plain GET via the route below.
        description:
          'Kirim file audio lewat multipart (field `file`), atau pakai parameter `url` ' +
          'untuk file publik. Kalau keduanya ada, file yang dipakai.',
        querystring: MusicRecognizeQuery,
        consumes: ['multipart/form-data'],
        // No body schema here on purpose: the multipart payload is consumed by
        // req.file() inside the handler, and validating it as JSON first would
        // reject every upload. The OpenAPI body is injected in swagger.ts.
      },
    },
    async (req) => {
      const contentType = req.headers['content-type'] ?? '';
      const isMultipart = contentType.includes('multipart/form-data');

      if (!isMultipart) {
        // JSON/query form: just a URL.
        const url = req.query.url ?? (req.body as { url?: string } | undefined)?.url;
        if (!url) {
          throw new AppError(400, 'MUSIC_NO_INPUT', 'Kirim file (multipart, field `file`) atau parameter `url`.');
        }
        const match = await recognize(url);
        return { ok: true as const, data: match };
      }

      // The dashboard declares a multipart body, so it may send an empty
      // multipart part when the user filled in `url` instead of picking a
      // file. Fall back to the querystring before complaining about a missing
      // file.
      const upload = await req.file({ limits: { fileSize: MAX_AUDIO_BYTES } });
      if (!upload) {
        const fallback = req.query.url;
        if (!fallback) {
          throw new AppError(
            400,
            'MUSIC_NO_INPUT',
            'Kirim file (field `file`) atau isi parameter `url` dengan link audio.',
          );
        }
        const match = await recognize(fallback);
        return { ok: true as const, data: match };
      }

      const ext = extname(upload.filename || '').toLowerCase() || '.mp3';
      if (!ALLOWED_EXT.has(ext)) {
        throw new AppError(400, 'MUSIC_BAD_TYPE', `Format ${ext} tidak didukung. Pakai: ${[...ALLOWED_EXT].join(', ')}`);
      }

      const buffer = await upload.toBuffer();
      if (!buffer.length) throw new AppError(400, 'MUSIC_EMPTY_FILE', 'File kosong.');

      // Hold the clip in memory and let Apify fetch it from our own route.
      const id = storeClip(buffer, ext);
      try {
        const match = await recognize(`${publicBase()}/api/tools/music-recognize/clip/${id}`);
        return { ok: true as const, data: match };
      } finally {
        clips.delete(id);
      }
    },
  );

  // Serves a clip to Apify. Not a public feature: ids are random UUIDs and
  // entries expire in minutes.
  app.get('/clip/:id', { schema: { hide: true } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const clip = clips.get(id);
    if (!clip || clip.expiresAt < Date.now()) {
      clips.delete(id);
      return reply.code(404).send({ ok: false, error: { message: 'Clip expired' } });
    }
    return reply
      .header('content-type', 'audio/mpeg')
      .header('cache-control', 'private, max-age=60')
      .send(clip.buffer);
  });

  // GET convenience for link-only callers and for the dashboard playground.
  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['tools'],
        summary: 'Identify a song from a public audio URL.',
        querystring: MusicRecognizeQuery,
        // Hidden from the dashboard: POST at the same path already accepts
        // `url`, and two entries for one operation only confuses people.
        hide: true,
      },
    },
    async (req) => {
      if (!req.query.url) {
        throw new AppError(400, 'MUSIC_NO_INPUT', 'Parameter `url` wajib di endpoint GET.');
      }
      const match = await recognize(req.query.url);
      return { ok: true as const, data: match };
    },
  );
};

export default musicRoutes;
