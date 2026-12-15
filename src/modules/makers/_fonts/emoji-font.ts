/**
 * Shared embedded color-emoji font (Noto Color Emoji, from the Ubuntu apt
 * package — NOT the upstream Google download, which has puppeteer compat
 * issues). Every canvas generator template embeds this as a data URI and
 * appends `EMOJI_FAMILY` to its font stack, so uncovered codepoints (emoji)
 * fall through to it while the generator's own font stays primary.
 *
 * Fixes: tofu boxes + black-and-white DejaVu emoji on Linux base images
 * (DejaVu ships monochrome emoji coverage only).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const EMOJI_FAMILY = '"notoemoji"';

const EMOJI_FONT_DATA_URI: string = (() => {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const ttf = readFileSync(join(here, 'assets', 'NotoColorEmoji.ttf'));
    return `data:font/ttf;base64,${ttf.toString('base64')}`;
  } catch {
    return '';
  }
})();

/**
 * @font-face block for the shared emoji font, or '' if the TTF is missing.
 * font-display:block keeps Chromium from screenshotting before it loads;
 * callers must also await document.fonts.ready (all templates already do).
 */
/**
 * Emoji-only unicode ranges. Without this the colour font claims the Latin
 * block too, and Chromium lays every glyph out with its very wide advances —
 * which is why quote cards rendered "B o o k m a r k".
 */
const EMOJI_RANGES =
  'U+1F000-1FAFF, U+2600-27BF, U+2B00-2BFF, U+FE0F, U+200D, ' +
  'U+203C, U+2049, U+20E3, U+2139, U+2190-21FF, U+2900-297F';

export function emojiFontFace(): string {
  return EMOJI_FONT_DATA_URI
    ? `@font-face{font-family:${EMOJI_FAMILY};src:url("${EMOJI_FONT_DATA_URI}") format("truetype");font-display:block;unicode-range:${EMOJI_RANGES};}`
    : '';
}
