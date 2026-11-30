import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { statSync, createReadStream } from 'node:fs';
import { basename } from 'node:path';
import { shortProxyUrl } from '@modules/downloaders/_proxy/proxy.token.js';
import { downloadAndNormalizeAudio, getTempDir } from '../youtube/ytdlp.js';
import { AppError } from '@shared/errors.js';
import { ssrfSafeFetch } from '@shared/utils/ssrfFetch.js';
import { loadEnv } from '../../../config/env.js';
import { publicBaseUrl } from '@shared/utils/publicBaseUrl.js';

/**
 * Exact hostname match for TikTok — defeats the substring bypasses the old
 * regex allowed (`vm.tiktok.com.evil.com`, userinfo `tiktok.com@169.254.169.254`).
 */
function isTiktokHost(u: string): boolean {
  try {
    const h = new URL(u).hostname.toLowerCase();
    return h === 'tiktok.com' || h.endsWith('.tiktok.com');
  } catch {
    return false;
  }
}

const Ttmp3Query = z.object({
  url: z.string().url().refine(isTiktokHost, { message: 'Must be a valid TikTok URL' }),
});

const Ttmp3Response = z.object({
  ok: z.literal(true),
  data: z.object({
    title: z.string(),
    url: z.string(),
    format: z.string(),
  }),
});

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/** Resolve a short TikTok URL (vt./vm.tiktok.com) to its canonical URL. */
async function resolveShortUrl(url: string): Promise<string> {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return url;
  }
  if (host !== 'vm.tiktok.com' && host !== 'vt.tiktok.com') return url;
  try {
    // SSRF-safe: every redirect hop is validated (no private/metadata IPs).
    const res = await ssrfSafeFetch(url, {
      method: 'HEAD',
      headers: { 'User-Agent': UA },
      timeoutMs: 8_000,
    });
    // HEAD has no body, but drain defensively so the socket is released.
    await res.arrayBuffer().catch(() => {});
    return res.url || url;
  } catch {
    return url;
  }
}

/** Resolve a raw audio source URL + title from cobalt, then tikwm. */
async function resolveAudioSource(
  resolvedUrl: string,
  env: ReturnType<typeof loadEnv>,
  errors: string[],
): Promise<{ audioUrl: string; title: string } | null> {
  // Method 1: cobalt (audio mode → direct CDN mp3 URL)
  try {
    const res = await fetch(env.COBALT_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        url: resolvedUrl,
        downloadMode: 'audio',
        audioFormat: 'mp3',
        audioBitrate: '128',
        filenameStyle: 'basic',
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const raw = await res.text().catch(() => '');
    let json: any = {};
    try { json = raw ? JSON.parse(raw) : {}; } catch { /* non-JSON */ }

    if (!res.ok || json.status === 'error') {
      errors.push(`cobalt ${res.status}: ${json?.error?.code || raw.slice(0, 120)}`);
    } else if (json.url) {
      const title = (json.filename || 'tiktok_audio').replace(/\.\w+$/, '');
      return { audioUrl: json.url, title };
    } else {
      errors.push('cobalt: no audio URL returned');
    }
  } catch (err: any) {
    errors.push(`cobalt: ${err.message}`);
  }

  // Method 2: tikwm fallback (music_info.play / music)
  try {
    const res = await fetch('https://www.tikwm.com/api/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA },
      body: `url=${encodeURIComponent(resolvedUrl)}&count=12&cursor=0&web=1&hd=1`,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`tikwm returned ${res.status}`);
    const json = (await res.json()) as any;
    if (json.code !== 0 || !json.data) throw new Error(json.msg || 'no data returned');

    const d = json.data;
    const audioUrl = d.music_info?.play || d.music;
    if (!audioUrl) throw new Error('no audio URL in response');
    const title = (d.title || 'TikTok Audio').replace(/[\r]+/g, ' ').trim();
    return { audioUrl, title };
  } catch (err: any) {
    errors.push(`tikwm: ${err.message}`);
  }

  return null;
}

const ttmp3Routes: FastifyPluginAsyncZod = async (app) => {
  // Downloads are the most expensive thing we serve (yt-dlp/ffmpeg plus
  // up to DOWNLOAD_MAX_BYTES of proxied traffic), so they carry both a
  // per-minute limiter and the shared daily quota. Limiter first: a
  // throttled request must not consume quota.
  const limit = app.rateLimit({
    prefix: 'ttmp3',
    windowSec: 60,
    max: 5,
    keyGenerator: (req) => req.apiKey?.id ?? req.ip,
    message: 'Too many TikTok MP3 requests',
  });
  const quota = app.quota({ message: 'Daily TikTok MP3 download quota exceeded' });

  app.get(
    '/',
    {
      preHandler: [limit, quota],
      schema: {
        tags: ['download'],
        summary: 'Extract audio from a TikTok video as MP3.',
        description: 'Audio is loudness-normalized.',
        querystring: Ttmp3Query,
        response: { 200: Ttmp3Response },
      },
    },
    async (req) => {
      const env = loadEnv();
      const resolvedUrl = await resolveShortUrl(req.query.url);
      const errors: string[] = [];

      const source = await resolveAudioSource(resolvedUrl, env, errors);
      if (!source) {
        throw new AppError(
          502,
          'TIKTOK_AUDIO_FAILED',
          `TikTok audio extraction failed. Tried: ${errors.join('; ')}`,
        );
      }

      // TikTok audio is often mastered very quietly (~-26 dB). Download and
      // run it through ffmpeg loudnorm so the MP3 plays at a normal volume.
      let filePath: string;
      try {
        const normalized = await downloadAndNormalizeAudio(source.audioUrl, {
          headers: { 'User-Agent': UA, Referer: 'https://www.tiktok.com/' },
        });
        filePath = normalized.filePath;
      } catch (err: any) {
        req.log.warn({ err }, 'ttmp3 normalize failed');
        throw new AppError(502, 'TIKTOK_AUDIO_FAILED', `Could not process TikTok audio: ${err.message}`);
      }

      const cleanTitle = source.title.replace(/[^a-zA-Z0-9 _-]/g, '').trim().slice(0, 80) || 'tiktok_audio';
      const base = publicBaseUrl(req);
      const fileId = basename(filePath);
      const internalUrl = `${base}/api/downloader/ttmp3/file/${fileId}`;
      const proxyedUrl = await shortProxyUrl(base, internalUrl, {
        filename: `${cleanTitle}.mp3`,
        contentType: 'audio/mpeg',
      });

      return { ok: true as const, data: { title: source.title, url: proxyedUrl, format: 'mp3' } };
    },
  );

  // File serving endpoint — streams the normalized temp mp3 (used by proxy).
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

export default ttmp3Routes;
