import { z } from 'zod';

/**
 * Brat caption generator (Charli XCX-style caption card).
 *
 * Bounds:
 *  - text 1–200 chars: anything longer overflows the canvas regardless of
 *    font-size auto-shrink and just produces unreadable noise.
 *  - width/height 256–2048: keeps single-tile renders under Chromium's
 *    practical canvas budget; 2048² is already ~16 MB raw RGBA.
 *  - frames 2–30 / delay 40–200ms: animated GIFs are capped to ~6s total so
 *    a single request can't pin the shared browser.
 *  - blur 0–20px: visual taste; >20 turns into a blob.
 *  - bgImage is OPTIONAL. When provided we fetch it through Chromium with
 *    SSRF protection upstream — never trust this URL without the guard.
 *
 * Defaults to a white card (#FFFFFF) with black text (#000000); callers can
 * override `background`/`color` per request.
 */
export const BratQuery = z.object({
  text: z.string().trim().min(1).max(200),
  width: z.coerce.number().int().min(256).max(2048).default(512),
  height: z.coerce.number().int().min(256).max(2048).default(512),
  format: z.enum(['png', 'jpeg', 'gif', 'webp']).default('png'),
  quality: z.coerce.number().int().min(1).max(100).default(90),
  blur: z.coerce.number().min(0).max(20).default(3.5),
  background: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'background must be a 6-digit hex like #FFFFFF')
    .default('#FFFFFF'),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'color must be a 6-digit hex like #000000')
    .default('#000000'),
  // Animated-only knobs — ignored for png/jpeg.
  frames: z.coerce.number().int().min(2).max(30).default(8),
  delay: z.coerce.number().int().min(40).max(2000).default(400),
  bgImage: z.string().url().max(2048).optional(),
});
export type BratQuery = z.infer<typeof BratQuery>;

/**
 * Brat v2 animated MP4 video generator:
 * staggered word pop-in with overshoot + reveal shine + double diagonal shine sweep + static hold.
 */
export const BratV2Query = z.object({
  text: z.string().trim().min(1).max(200),
  width: z.coerce.number().int().min(256).max(1080).default(512),
  height: z.coerce.number().int().min(256).max(1080).default(512),
  fps: z.coerce.number().int().min(15).max(60).default(60),
  holdMs: z.coerce.number().int().min(200).max(5000).default(1750),
  background: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'background must be a 6-digit hex like #FFFFFF')
    .default('#FFFFFF'),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'color must be a 6-digit hex like #000000')
    .default('#000000'),
  bgImage: z.string().url().max(2048).optional(),
});
export type BratV2Query = z.infer<typeof BratV2Query>;