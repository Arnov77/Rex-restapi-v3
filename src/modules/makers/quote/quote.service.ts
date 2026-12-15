import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { Internal } from '@shared/errors.js';
import { LruCache } from '@shared/utils/lruCache.js';
import { assertPublicUrl } from '@shared/utils/ssrfGuard.js';
import { loadAvatar, renderQuoteCanvas } from './quote.canvas.js';
import { engagementFor } from './quote.stats.js';
import type { QuoteQuery } from './quote.schemas.js';

export interface QuoteResult {
  buffer: Buffer;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  format: 'png' | 'jpeg' | 'webp';
}

export interface QuoteGenerateOptions {
  /** AbortSignal from the HTTP request — cancels the render early on client disconnect. */
  signal?: AbortSignal;
}

const MIME = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
} as const;

/** Minimum card width the layout needs; schema already floors at 400. */
const MAX_AVATAR_BYTES = 4 * 1024 * 1024;

/**
 * In-memory cache for quote renders. Output is deterministic given its query
 * (engagement numbers are derived from the text, not random), so identical
 * requests share one render: bounded LRU + TTL + in-flight dedup.
 */
const CACHE_MAX = 200;
const CACHE_TTL_MS = 30 * 60 * 1000;
const cache = new LruCache<string, QuoteResult>({ max: CACHE_MAX, ttlMs: CACHE_TTL_MS });
const inflight = new Map<string, Promise<QuoteResult>>();

function cacheKey(opts: QuoteQuery): string {
  const sorted = Object.fromEntries(
    Object.entries(opts).sort(([a], [b]) => a.localeCompare(b)),
  );
  return createHash('sha1').update(JSON.stringify(sorted)).digest('hex');
}

export async function generate(opts: QuoteQuery, { signal }: QuoteGenerateOptions = {}): Promise<QuoteResult> {
  // SSRF guard before the fetch, same rule as the other makers.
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

/** Avatar bytes, or null — a broken avatar must not fail the card. */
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
    return null;
  }
}

async function renderOnce(opts: QuoteQuery, signal?: AbortSignal): Promise<QuoteResult> {
  const avatarBuf = opts.avatar ? await fetchAvatar(opts.avatar, signal) : null;

  const time = opts.time ?? new Date().toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
  }).replace(':', '.');

  const { png } = renderQuoteCanvas(
    {
      text: opts.text,
      name: opts.name,
      handle: opts.handle,
      avatar: avatarBuf,
      verified: opts.verified,
      width: opts.width,
      theme: opts.theme,
      font: opts.font,
      accent: opts.accent,
      time,
      stats: engagementFor(opts.handle, opts.text),
      showActions: opts.showActions,
    },
    await loadAvatar(avatarBuf),
  );

  if (!png.length) throw Internal('Quote produced empty buffer');

  let buffer = png;
  if (opts.format === 'jpeg') {
    // JPEG has no alpha — flatten onto white to avoid a black background.
    buffer = await sharp(buffer)
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: opts.quality })
      .toBuffer();
  } else if (opts.format === 'webp') {
    buffer = await sharp(buffer).webp({ quality: opts.quality, effort: 3 }).toBuffer();
  }

  return { buffer, mimeType: MIME[opts.format], format: opts.format };
}

export const quoteService = { generate, cache };
