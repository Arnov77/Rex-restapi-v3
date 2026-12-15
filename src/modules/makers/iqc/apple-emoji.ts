/**
 * Apple-style color emoji font for the iqc generator.
 *
 * Sourced from samuelngs/apple-emoji-ttf (converted Apple Color Emoji CBDT
 * bitmaps), subset to all standard emoji at the 40-64ppem strikes and inlined
 * as a data URI — an external url() does not load inside page.setContent()
 * pages (about:blank origin), which silently fell back to monochrome tofu.
 *
 * Known limitation: the converted font carries Apple `morx` shaping only, so
 * ZWJ sequences (😵‍💫) and skin-tone modifiers split into their parts, because
 * Chromium's HarfBuzz reads GSUB only. Single emoji render fine.
 *
 * NOTE: Apple emoji assets are proprietary; this is a user-requested visual
 * choice for this generator. Other generators use ../_fonts/emoji-font.ts.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const APPLE_EMOJI_FAMILY = '"appleemoji"';

const FONT_DATA_URI: string = (() => {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const ttf = readFileSync(join(here, '..', '_fonts', 'assets', 'AppleEmoji-subset.ttf'));
    return `data:font/ttf;base64,${ttf.toString('base64')}`;
  } catch {
    return '';
  }
})();

/**
 * unicode-range restricts this face to emoji codepoint blocks, so Latin text
 * (timestamps, labels, captions) keeps the normal system font — the Apple font
 * maps keycap digits without `.` and `:` and without proper number metrics,
 * which silently broke the "17.55" timestamp when it sat first in the stack.
 */
const EMOJI_RANGES = [
  'U+1F000-1FAFF',   // main emoji blocks
  'U+2600-27BF',     // misc symbols & dingbats (❤ ⭐ ✅)
  'U+2B00-2BFF',
  'U+2190-21FF',
  'U+2900-297F',
  'U+3030-303D',
  'U+3297-3299',
  'U+FE0F',          // variation selector-16
  'U+200D',          // zero-width joiner
  'U+20E3',          // combining keycap
  'U+00A9',
  'U+00AE',
  'U+2122',
  'U+2139',
].join(',');

export function appleEmojiFontFace(): string {
  return FONT_DATA_URI
    ? `@font-face{font-family:${APPLE_EMOJI_FAMILY};src:url("${FONT_DATA_URI}") format("truetype");font-display:block;unicode-range:${EMOJI_RANGES};}`
    : '';
}
