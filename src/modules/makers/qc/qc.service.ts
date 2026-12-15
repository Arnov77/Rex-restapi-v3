import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { loadImage } from '@napi-rs/canvas';
import { Internal } from '@shared/errors.js';
import { LruCache } from '@shared/utils/lruCache.js';
import { assertPublicUrl } from '@shared/utils/ssrfGuard.js';
import type { QcQuery } from './qc.schemas.js';
import { renderQcCanvas } from './qc.canvas.js';

export interface QcResult {
  buffer: Buffer;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  format: 'png' | 'jpeg' | 'webp';
}

export interface QcGenerateOptions {
  signal?: AbortSignal;
}

const MIME = {
  png:  'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
} as const;

// WA sticker spec: 512x512, max 500KB, WebP with transparency
const STICKER_SIZE = 512;

const CACHE_MAX    = 200;
const CACHE_TTL_MS = 30 * 60 * 1000;
const cache    = new LruCache<string, QcResult>({ max: CACHE_MAX, ttlMs: CACHE_TTL_MS });
const inflight = new Map<string, Promise<QcResult>>();

function cacheKey(opts: QcQuery): string {
  const sorted = Object.fromEntries(Object.entries(opts).sort(([a], [b]) => a.localeCompare(b)));
  return createHash('sha1').update(JSON.stringify(sorted)).digest('hex');
}

export async function generate(opts: QcQuery, { signal }: QcGenerateOptions = {}): Promise<QcResult> {
  if (opts.avatar) await assertPublicUrl(opts.avatar);

  const key = cacheKey(opts);
  const cached = cache.get(key);
  if (cached) return cached;

  const existing = inflight.get(key);
  if (existing) return existing;

  const promise = renderOnce(opts, signal)
    .then((result) => {
      cache.set(key, result);
      return result;
    })
    .finally(() => inflight.delete(key));

  inflight.set(key, promise);
  return promise;
}

const MAX_AVATAR_BYTES = 4 * 1024 * 1024;

/** Download an avatar once; canvas draws from the buffer. */
async function fetchAvatar(url: string, signal?: AbortSignal): Promise<Buffer | null> {
  try {
    const timeout = AbortSignal.timeout(8_000);
    const composed = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const res = await fetch(url, { signal: composed, headers: { accept: 'image/*' } });
    if (!res.ok) return null;
    const type = res.headers.get('content-type') ?? '';
    if (!type.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > 0 && buf.length <= MAX_AVATAR_BYTES ? buf : null;
  } catch {
    // A bad avatar must not fail the whole render — fall back to the silhouette.
    return null;
  }
}

async function renderOnce(opts: QcQuery, signal?: AbortSignal): Promise<QcResult> {
  // Avatar is fetched here rather than by a browser: one HTTP request, then the
  // decoded image is drawn straight into the canvas.
  const avatar = opts.avatar ? await fetchAvatar(opts.avatar, signal) : null;

  const { png } = renderQcCanvas(
    {
      text: opts.text,
      name: opts.name,
      avatar,
      theme: opts.theme,
      time: opts.time,
    },
    avatar ? await loadImage(avatar) : null,
  );

  if (!png.length) throw Internal('QC produced empty buffer');

  let buffer: Buffer = png;

  // Selalu resize ke 512x512 dengan contain + transparent bg
  // supaya cocok sebagai WA sticker
  buffer = await sharp(buffer)
    .resize(STICKER_SIZE, STICKER_SIZE, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .toBuffer();

  // Format conversion
  if (opts.format === 'jpeg') {
    // JPEG tidak support transparansi — flatten ke putih
    buffer = await sharp(buffer)
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: opts.quality })
      .toBuffer();
  } else if (opts.format === 'webp') {
    buffer = await sharp(buffer).webp({ quality: opts.quality, effort: 3 }).toBuffer();
  } else {
    // PNG — pertahankan transparansi
    buffer = await sharp(buffer).png().toBuffer();
  }

  return { buffer, mimeType: MIME[opts.format], format: opts.format };
}

export const qcService = { generate, cache };