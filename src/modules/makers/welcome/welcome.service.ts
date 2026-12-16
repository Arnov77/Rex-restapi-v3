import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { withPage } from '@shared/browser/browserManager.js';
import { Internal } from '@shared/errors.js';
import { LruCache } from '@shared/utils/lruCache.js';
import { assertPublicUrl } from '@shared/utils/ssrfGuard.js';
import type { WelcomeQuery } from './welcome.schemas.js';
import { renderWelcomeSvg } from './welcome.template.js';

export interface WelcomeResult {
  buffer: Buffer;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  format: 'png' | 'jpeg' | 'webp';
}

const MIME = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
} as const;

const CARD_W = 1024;
const CARD_H = 500;
const MAX_AVATAR_BYTES = 4 * 1024 * 1024;

const cache = new LruCache<string, WelcomeResult>({ max: 200, ttlMs: 30 * 60 * 1000 });
const inflight = new Map<string, Promise<WelcomeResult>>();

function cacheKey(opts: WelcomeQuery): string {
  const sorted = Object.fromEntries(Object.entries(opts).sort(([a], [b]) => a.localeCompare(b)));
  return createHash('sha1').update(JSON.stringify(sorted)).digest('hex');
}

export async function generate(opts: WelcomeQuery): Promise<WelcomeResult> {
  if (opts.avatar) await assertPublicUrl(opts.avatar);

  const key = cacheKey(opts);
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

/** Avatar as a data URI so the SVG is self-contained. */
async function avatarDataUri(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(8_000),
      headers: { accept: 'image/*' },
    });
    if (!res.ok) return null;
    const type = res.headers.get('content-type') ?? '';
    if (!type.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > MAX_AVATAR_BYTES) return null;
    return `data:${type.split(';')[0]};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

async function renderOnce(opts: WelcomeQuery): Promise<WelcomeResult> {
  const avatar = opts.avatar ? await avatarDataUri(opts.avatar) : null;

  const svg = renderWelcomeSvg({
    kind: opts.type,
    template: Number(opts.template) as 1 | 2,
    name: opts.name,
    subtitle: opts.subtitle,
    footer: opts.footer,
    avatarDataUri: avatar ?? undefined,
  });

  // Chromium renders the SVG as authored — gradients, blur filters, patterns.
  // sharp/librsvg would drop the filters and mis-handle the CSS font stack.
  const png = await withPage(
    async (page) => {
      await page.setContent(
        `<!doctype html><html><body style="margin:0;background:transparent">${svg}</body></html>`,
        { waitUntil: 'load', timeout: 15_000 },
      );
      await page.waitForFunction("document.documentElement.dataset['ready'] === '1'", undefined, {
        timeout: 3_000,
      }).catch(() => {});
      const el = await page.$('svg');
      if (!el) throw Internal('welcome card svg not found');
      return el.screenshot({ type: 'png', omitBackground: true });
    },
    { viewport: { width: CARD_W, height: CARD_H }, deviceScaleFactor: 2 },
  );

  if (!png?.length) throw Internal('welcome card produced empty buffer');

  let buffer: Buffer = Buffer.from(png);
  if (opts.format === 'jpeg') {
    buffer = await sharp(buffer).flatten({ background: '#ffffff' }).jpeg({ quality: opts.quality }).toBuffer();
  } else if (opts.format === 'webp') {
    buffer = await sharp(buffer).webp({ quality: opts.quality, effort: 3 }).toBuffer();
  } else {
    buffer = await sharp(buffer).png().toBuffer();
  }

  return { buffer, mimeType: MIME[opts.format], format: opts.format };
}

export const welcomeService = { generate, cache };
