import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FakeCallQuery } from './fakecall.schemas.js';

const here = dirname(fileURLToPath(import.meta.url));

/** One cache per artwork — both are read once and never change. */
const cache = new Map<string, string>();

function template(platform: 'android' | 'ios'): string {
  const cached = cache.get(platform);
  if (cached) return cached;

  const file = platform === 'ios' ? 'fakecall-wa-ios.svg' : 'fakecall-wa.svg';
  const svg = readFileSync(join(here, 'assets', file), 'utf8');
  cache.set(platform, svg);
  return svg;
}

/** XML-escape: a name with & or < would otherwise break the document. */
function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Where each artwork puts its text.
 *
 * The two skins share the layout of the three slots but not their coordinates:
 * the iOS header sits lower (name at y=130, time at y=168) because the screen
 * carries a status bar, and its avatar circle is 20px lower than Android's.
 */
const SLOTS = {
  android: {
    /** Android skin has no status-bar clock. */
    clock: null,
    name: /(<text x="360" y="60"[^>]*>)[^<]*(<\/text>)/,
    duration: /(<text x="360" y="96"[^>]*>)[^<]*(<\/text>)/,
    // Android's silhouette is translated differently from iOS's.
    silhouette: /<g fill="#5c6c75" transform="translate\(290, 490\) scale\(5\.8\)" opacity="0\.55">[\s\S]*?<\/g>/,
  },
  ios: {
    // Status-bar clock, top left — always the current time.
    clock: /(<text x="72" y="54"[^>]*>)[^<]*(<\/text>)/,
    name: /(<text x="360" y="130"[^>]*>)[^<]*(<\/text>)/,
    duration: /(<text x="360" y="168"[^>]*>)[^<]*(<\/text>)/,
    silhouette: /<g fill="#5c6c75" transform="translate\(290, 500\) scale\(5\.8\)" opacity="0\.55">[\s\S]*?<\/g>/,
  },
} as const;

export interface FakeCallSvgOptions {
  platform: FakeCallQuery['platform'];
  name: string;
  duration: string;
  /** Status-bar time for skins that show one, e.g. "14:07". */
  clock?: string;
  /** data: URI of the already-inlined avatar, when one was supplied. */
  avatarDataUri?: string;
}

/**
 * Fills the three slots the artwork exposes.
 *
 * Each template carries a placeholder name (ROOH) and time (0:18) as the text
 * content of two <text> nodes, and an empty <image id="avatar-img"> whose
 * comment says to put the profile photo there.
 */
export function renderFakeCallSvg({
  platform,
  name,
  duration,
  clock,
  avatarDataUri,
}: FakeCallSvgOptions): string {
  const slots = SLOTS[platform];
  let svg = template(platform);

  // The status-bar clock is the moment the user renders, not a fixed 9:41 —
  // a screenshot claiming 9:41 every time is the easiest way to spot a fake.
  if (slots.clock && clock) {
    svg = svg.replace(slots.clock, `$1${esc(clock)}$2`);
  }

  svg = svg.replace(slots.name, `$1${esc(name)}$2`);
  svg = svg.replace(slots.duration, `$1${esc(duration)}$2`);

  if (avatarDataUri) {
    // Fill the empty image, and drop the silhouette behind it so the
    // placeholder cannot bleed through a photo with transparency.
    svg = svg.replace(/id="avatar-img"\s*\n\s*href=""/, `id="avatar-img"\n      href="${avatarDataUri}"`);
    svg = svg.replace(slots.silhouette, '');
  }

  return svg;
}
