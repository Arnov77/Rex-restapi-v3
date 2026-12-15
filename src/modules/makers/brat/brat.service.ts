import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import gifenc from 'gifenc';
const { GIFEncoder, quantize, applyPalette } = gifenc;
import { PNG } from 'pngjs';
import sharp from 'sharp';
import { withPage } from '@shared/browser/browserManager.js';
import { assertPublicUrl } from '@shared/utils/ssrfGuard.js';
import { Internal } from '@shared/errors.js';
import { LruCache } from '@shared/utils/lruCache.js';
import { renderBratHtml, renderBratV2Html } from './brat.template.js';
import type { BratQuery, BratV2Query } from './brat.schemas.js';

export interface BratResult {
  buffer: Buffer;
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'video/mp4';
  format: 'png' | 'jpeg' | 'gif' | 'webp' | 'mp4';
}

export interface GenerateOptions {
  /** AbortSignal from the HTTP request — cancels the render early on client disconnect. */
  signal?: AbortSignal;
}

const MIME = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  mp4: 'video/mp4',
} as const;

/**
 * Decode a PNG buffer to raw RGBA in node. Uses pngjs (pure JS) so we don't
 * round-trip pixel data through page.evaluate — that JSON-serialized a
 * 720*720*4 = ~2M-element number array per frame and dominated wall-time.
 */
function pngToRgba(png: Buffer): Uint8ClampedArray {
  const decoded = PNG.sync.read(png);
  return new Uint8ClampedArray(
    decoded.data.buffer,
    decoded.data.byteOffset,
    decoded.data.byteLength,
  );
}

/**
 * In-memory cache of finished brat renders. Brat is fully deterministic
 * given its query — same params always produce identical bytes — so we can
 * skip the browser entirely on a hit. Bounded LRU with TTL keeps memory
 * predictable; in-flight Map dedupes concurrent identical requests so a
 * burst from N clients only spawns ONE render.
 */
const CACHE_MAX = 200;
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 min
const cache = new LruCache<string, BratResult>({ max: CACHE_MAX, ttlMs: CACHE_TTL_MS });
const inflight = new Map<string, Promise<BratResult>>();

function cacheKey(prefix: string, opts: object): string {
  // JSON.stringify with sorted keys → stable hash regardless of query order.
  const sorted = Object.fromEntries(
    Object.entries(opts).sort(([a], [b]) => a.localeCompare(b)),
  );
  return createHash('sha1').update(`${prefix}:${JSON.stringify(sorted)}`).digest('hex');
}

export async function generate(opts: BratQuery, { signal }: GenerateOptions = {}): Promise<BratResult> {
  // SSRF guard runs BEFORE the browser is touched. Same rule as screenshot:
  // a blocked URL must never reach Playwright.
  if (opts.bgImage) await assertPublicUrl(opts.bgImage);

  const key = cacheKey('v1', opts);
  const cached = cache.get(key);
  if (cached) return cached;

  const existing = inflight.get(key);
  if (existing) return existing;

  const animated = opts.format === 'gif' || opts.format === 'webp';
  const isMulti = animated && /\s/.test(opts.text.trim());
  const promise = (isMulti ? generateAnimated(opts, signal) : generateStill(opts, signal))
    .then((result) => {
      cache.set(key, result);
      return result;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, promise);
  return promise;
}

export async function generateV2(
  opts: BratV2Query,
  { signal }: GenerateOptions = {},
): Promise<BratResult> {
  if (opts.bgImage) await assertPublicUrl(opts.bgImage);

  const key = cacheKey('v2', opts);
  const cached = cache.get(key);
  if (cached) return cached;

  const existing = inflight.get(key);
  if (existing) return existing;

  const promise = renderV2Video(opts, signal)
    .then((result) => {
      cache.set(key, result);
      return result;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, promise);
  return promise;
}

async function renderV2Video(opts: BratV2Query, signal?: AbortSignal): Promise<BratResult> {
  const frames = await captureV2Frames(opts, signal);
  const buffer = await encodeMp4(frames, opts.fps, opts.holdMs, signal);
  if (!buffer || buffer.length === 0) throw Internal('Brat v2 produced an empty video buffer');
  return { buffer, mimeType: MIME.mp4, format: 'mp4' };
}

async function captureV2Frames(opts: BratV2Query, signal?: AbortSignal): Promise<Buffer[]> {
  return withPage(
    async (page) => {
      const html = renderBratV2Html(opts);
      await page.setContent(html, { waitUntil: 'load', timeout: 15_000 });
      // The page embeds a large emoji font, so give the inline script real time
      // to define __setTime before the frame loop calls it.
      await page
        .waitForFunction(
          "document.documentElement.dataset['ready'] === '1' && typeof globalThis.__setTime === 'function'",
          undefined,
          { timeout: 15_000 },
        )
        .catch(() => {});

      const animEndMs: number = await page.evaluate(
        () => (globalThis as any).__animEndMs ?? 1200,
      );
      const stepMs = 1000 / opts.fps;
      const frameCount = Math.ceil(animEndMs / stepMs) + 1;

      const frames: Buffer[] = [];
      for (let i = 0; i < frameCount; i++) {
        if (signal?.aborted) throw new Error('Aborted');
        const t = Math.min(i * stepMs, animEndMs);
        await page.evaluate((ms: number) => {
          (globalThis as any).__setTime(ms);
        }, t);
        const png = await page.screenshot({ type: 'png', omitBackground: false });
        if (!png || png.length === 0) throw Internal('Brat v2 frame produced empty buffer');
        frames.push(png);
      }
      return frames;
    },
    { viewport: { width: opts.width, height: opts.height }, signal },
  );
}

async function encodeMp4(
  frames: Buffer[],
  fps: number,
  holdMs: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  // Write to a temp file so `-movflags +faststart` can relocate the moov atom
  // (FFmpeg cannot run faststart on a non-seekable pipe:1 stdout).
  const outPath = join(tmpdir(), `bratv2-${randomUUID()}.mp4`);
  const holdSec = (holdMs / 1000).toFixed(3);

  try {
    await new Promise<void>((resolve, reject) => {
      const args = [
        '-y',
        '-f', 'image2pipe',
        '-vcodec', 'png',
        '-framerate', String(fps),
        '-i', 'pipe:0',
        '-vf', `tpad=stop_mode=clone:stop_duration=${holdSec},scale=trunc(iw/2)*2:trunc(ih/2)*2`,
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '20',
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        outPath,
      ];

      const proc = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });
      let stderr = '';
      proc.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });

      const onAbort = () => {
        proc.kill('SIGKILL');
        reject(new Error('Aborted'));
      };
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }

      proc.on('error', (err) => {
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      });

      proc.on('close', (code) => {
        signal?.removeEventListener('abort', onAbort);
        if (code === 0) resolve();
        else reject(Internal(`ffmpeg exited with code ${code}: ${stderr.slice(-500)}`));
      });

      (async () => {
        try {
          for (const frame of frames) {
            if (!proc.stdin.write(frame)) {
              await new Promise<void>((res) => proc.stdin.once('drain', res));
            }
          }
          proc.stdin.end();
        } catch (err) {
          proc.kill('SIGKILL');
          reject(err);
        }
      })();
    });

    return await readFile(outPath);
  } finally {
    await unlink(outPath).catch(() => {});
  }
}

async function generateStill(opts: BratQuery, signal?: AbortSignal): Promise<BratResult> {
  const html = renderBratHtml(opts);
  const buffer = await withPage(
    async (page) => {
      await page.setContent(html, { waitUntil: 'load', timeout: 15_000 });
      // The page embeds a large emoji font, so give the inline script real time
      // to define __setTime before the frame loop calls it.
      await page
        .waitForFunction(
          "document.documentElement.dataset['ready'] === '1' && typeof globalThis.__setTime === 'function'",
          undefined,
          { timeout: 15_000 },
        )
        .catch(() => {});
      // Playwright's page.screenshot only does png/jpeg. For still webp we
      // grab a PNG and re-encode via sharp — fast since libwebp is native.
      const shotType: 'png' | 'jpeg' = opts.format === 'jpeg' ? 'jpeg' : 'png';
      const shotOpts: Parameters<typeof page.screenshot>[0] = { type: shotType };
      if (shotType === 'jpeg') shotOpts.quality = opts.quality;
      const png = await page.screenshot(shotOpts);
      if (opts.format === 'webp') {
        return sharp(png).webp({ quality: opts.quality, effort: 3 }).toBuffer();
      }
      return png;
    },
    { viewport: { width: opts.width, height: opts.height }, signal },
  );

  if (!buffer || buffer.length === 0) throw Internal('Brat produced an empty buffer');
  return { buffer, mimeType: MIME[opts.format], format: opts.format };
}

/**
 * Capture progressive-word-reveal frames. Frame N shows the first N words.
 * Returns PNG buffers (used as-is for WebP join, decoded to RGBA for GIF).
 */
async function captureFrames(opts: BratQuery, signal?: AbortSignal): Promise<Buffer[]> {
  const words = opts.text.split(/\s+/).filter(Boolean);
  const frameCount = Math.max(1, Math.min(words.length, 30));

  return withPage(
    async (page) => {
      const html = renderBratHtml(opts);
      await page.setContent(html, { waitUntil: 'load', timeout: 15_000 });
      // The page embeds a large emoji font, so give the inline script real time
      // to define __setTime before the frame loop calls it.
      await page
        .waitForFunction(
          "document.documentElement.dataset['ready'] === '1' && typeof globalThis.__setTime === 'function'",
          undefined,
          { timeout: 15_000 },
        )
        .catch(() => {});

      const frames: Buffer[] = [];
      for (let i = 0; i < frameCount; i++) {
        const partial = words.slice(0, i + 1).join(' ');
        await page.evaluate((v: string) => {
          const el = (globalThis as any).document.getElementById('t');
          if (el) el.textContent = v;
        }, partial);
        const png = await page.screenshot({ type: 'png', omitBackground: false });
        if (!png || png.length === 0) throw Internal('Brat frame produced empty buffer');
        frames.push(png);
      }
      return frames;
    },
    { viewport: { width: opts.width, height: opts.height }, signal },
  );
}

async function generateAnimated(opts: BratQuery, signal?: AbortSignal): Promise<BratResult> {
  const frames = await captureFrames(opts, signal);
  const HOLD_MS = 1200;
  const buffer =
    opts.format === 'webp'
      ? await encodeWebp(opts, frames, HOLD_MS)
      : encodeGif(opts, frames, HOLD_MS);
  if (!buffer || buffer.length === 0) throw Internal('Brat animation produced empty buffer');
  return { buffer, mimeType: MIME[opts.format], format: opts.format };
}

function encodeGif(opts: BratQuery, frames: Buffer[], holdMs: number): Buffer {
  const enc = GIFEncoder();
  // Quantize once on the first frame, reuse palette across all frames —
  // cuts ~40-60% off encoding time for brat's near-static palette.
  let sharedPalette: number[][] | null = null;
  for (let i = 0; i < frames.length; i++) {
    const rgba = pngToRgba(frames[i]!);
    if (!sharedPalette) sharedPalette = quantize(rgba, 64, { format: 'rgb444' });
    const indexed = applyPalette(rgba, sharedPalette, 'rgb444');
    const isLast = i === frames.length - 1;
    enc.writeFrame(indexed, opts.width, opts.height, {
      palette: i === 0 ? sharedPalette : undefined,
      delay: isLast ? holdMs : opts.delay,
    });
  }
  enc.finish();
  return Buffer.from(enc.bytes());
}

async function encodeWebp(
  opts: BratQuery,
  frames: Buffer[],
  holdMs: number,
): Promise<Buffer> {
  // Sharp joins multiple input images into a single animated WebP via the
  // `join.animated` constructor option. Per-frame delay is an array; loop=0
  // means infinite playback. effort=3 is a good speed/size trade-off.
  const delay = frames.map((_, i) => (i === frames.length - 1 ? holdMs : opts.delay));
  return sharp(frames, { join: { animated: true } })
    .webp({ quality: opts.quality, effort: 3, loop: 0, delay })
    .toBuffer();
}

export const bratService = { generate, generateV2, cache };
