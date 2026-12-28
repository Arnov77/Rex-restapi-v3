import sharp from 'sharp';
import { Resvg } from '@resvg/resvg-js';
import { Internal } from '@shared/errors.js';
import { LruCache } from '@shared/utils/lruCache.js';
import { assertPublicUrl } from '@shared/utils/ssrfGuard.js';
import type { FakeCallQuery } from './fakecall.schemas.js';
import { renderFakeCallSvg } from './fakecall.template.js';

export interface FakeCallResult {
  buffer: Buffer;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  format: 'png' | 'jpeg' | 'webp';
}

const MIME = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
} as const;

/** The artwork's own viewBox. */
const SCREEN_W = 720;
const SCREEN_H = 1280;
const MAX_AVATAR_BYTES = 4 * 1024 * 1024;

// iOS artwork carries the current time in its status bar, so a long TTL would
// hand back a stale clock. One minute keeps it honest without a cache miss on
// every request.
const cache = new LruCache<string, FakeCallResult>({ max: 200, ttlMs: 60 * 1000 });
const inflight = new Map<string, Promise<FakeCallResult>>();

/**
 * Current time as a status-bar clock, e.g. "14:07".
 *
 * Fixed to Asia/Jakarta: the callers are Indonesian and the spoof only reads
 * convincingly if the clock matches the time on the phone looking at it.
 */
function currentClock(): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
  return parts;
}

/** The photo is cropped into a circle, so a small source is plenty. */
async function avatarDataUri(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(8_000),
      headers: { accept: 'image/*' },
    });
    if (!res.ok) return null;
    const type = res.headers.get('content-type') ?? '';
    if (!type.startsWith('image/')) return null;

    const raw = Buffer.from(await res.arrayBuffer());
    if (!raw.length || raw.length > MAX_AVATAR_BYTES) return null;

    // 312px circle at 720 wide: 512 is lossless enough and keeps the SVG small.
    const resized = await sharp(raw)
      .resize(512, 512, { fit: 'cover' })
      .jpeg({ quality: 90 })
      .toBuffer();
    return `data:image/jpeg;base64,${resized.toString('base64')}`;
  } catch {
    return null;
  }
}

export async function generate(opts: FakeCallQuery): Promise<FakeCallResult> {
  if (opts.profile) await assertPublicUrl(opts.profile);

  const key = `${opts.platform}|${opts.name}|${opts.duration}|${opts.profile ?? ''}|${opts.format}|${opts.quality}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const existing = inflight.get(key);
  if (existing) return existing;

  const promise = renderOnce(opts)
    .then((r) => {
      cache.set(key, r);
      return r;
    })
    .finally(() => inflight.delete(key));

  inflight.set(key, promise);
  return promise;
}

async function renderOnce(opts: FakeCallQuery): Promise<FakeCallResult> {
  const avatar = opts.profile ? await avatarDataUri(opts.profile) : null;

  const svg = renderFakeCallSvg({
    platform: opts.platform,
    clock: currentClock(),
    name: opts.name,
    duration: opts.duration,
    avatarDataUri: avatar ?? undefined,
  });

  // resvg renders the embedded doodle background and the drop shadow without a
  // browser, which is what makes this fast enough for a chat bot.
  const renderer = new Resvg(svg, {
    fitTo: { mode: 'width', value: SCREEN_W },
    font: { loadSystemFonts: true, defaultFontFamily: 'Inter' },
  });
  const png = Buffer.from(renderer.render().asPng());
  if (!png.length) throw Internal('fakecall produced empty buffer');

  let buffer: Buffer = Buffer.from(png);
  if (opts.format === 'jpeg') {
    buffer = await sharp(png).flatten({ background: '#0b141a' }).jpeg({ quality: opts.quality }).toBuffer();
  } else if (opts.format === 'webp') {
    buffer = await sharp(png).webp({ quality: opts.quality, effort: 3 }).toBuffer();
  } else {
    buffer = await sharp(png).png().toBuffer();
  }

  return { buffer, mimeType: MIME[opts.format], format: opts.format };
}

/** Exported for the route's content-length header. */
export const FAKE_CALL_SIZE = { width: SCREEN_W, height: SCREEN_H };

export const fakecallService = { generate, cache };
