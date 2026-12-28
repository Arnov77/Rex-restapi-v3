import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** Loaded once — the artwork never changes between requests. */
let cached: string | null = null;

function template(): string {
  if (cached) return cached;
  cached = readFileSync(join(here, 'assets', 'fakecall-wa.svg'), 'utf8');
  return cached;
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

export interface FakeCallSvgOptions {
  name: string;
  duration: string;
  /** data: URI of the already-inlined avatar, when one was supplied. */
  avatarDataUri?: string;
}

/**
 * Fills the three slots the artwork exposes.
 *
 * The template carries a placeholder name (ROOH) and time (0:18) as the text
 * content of two <text> nodes, and an empty <image id="avatar-img"> whose
 * comment says to put the profile photo there.
 */
export function renderFakeCallSvg({ name, duration, avatarDataUri }: FakeCallSvgOptions): string {
  let svg = template();

  // Name: the first <text> at x=360 y=60.
  svg = svg.replace(
    /(<text x="360" y="60"[^>]*>)[^<]*(<\/text>)/,
    `$1${esc(name)}$2`,
  );

  // Duration: the <text> at x=360 y=96, always mm:ss.
  svg = svg.replace(
    /(<text x="360" y="96"[^>]*>)[^<]*(<\/text>)/,
    `$1${esc(duration)}$2`,
  );

  if (avatarDataUri) {
    // Avatar: fill the empty image, and drop the silhouette behind it so the
    // placeholder icon cannot bleed through a photo with transparency.
    svg = svg.replace('id="avatar-img"\n      href=""', `id="avatar-img"\n      href="${avatarDataUri}"`);
    svg = svg.replace(
      /<g fill="#5c6c75" transform="translate\(290, 490\) scale\(5\.8\)" opacity="0\.55">[\s\S]*?<\/g>/,
      '',
    );
  }

  return svg;
}
