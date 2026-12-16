/**
 * Welcome / leave member cards.
 *
 * The artwork is supplied as four SVG files (two glassmorphism, two
 * neo-brutalist). Rather than redraw them on canvas — which would drift from
 * the design and cannot do feGaussianBlur, patterns or rotated groups — the
 * SVG is the template and Chromium rasterises it as authored.
 *
 * Tokens the SVGs carry:
 *   {{HEADLINE}} {{SUBTITLE}} {{FOOTER}}   text slots
 *   {{AVATAR_START}} ... {{AVATAR_END}}    the built-in silhouette, replaced
 *                                          wholesale when an avatar is supplied
 *
 * A designer can restyle the SVG without touching TypeScript, and a
 * substitution cannot silently miss because sample copy changed.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));

export type CardKind = 'welcome' | 'leave';
export type CardTemplate = 1 | 2;

export interface WelcomeCardOptions {
  kind: CardKind;
  template: CardTemplate;
  /** Headline. Template 2 upper-cases it for the brutalist look. */
  name: string;
  subtitle?: string;
  footer?: string;
  /** Avatar as a data URI; without it the template's own silhouette stays. */
  avatarDataUri?: string;
}

const FILES: Record<string, { file: string; clip: string }> = {
  'welcome-1': { file: 'welcome1.svg', clip: 'glass-join-avatar-clip' },
  'welcome-2': { file: 'welcom2.svg', clip: 'brutal-join-avatar-clip' },
  'leave-1': { file: 'leave1.svg', clip: 'glass-leave-avatar-clip' },
  'leave-2': { file: 'leave2.svg', clip: 'brutal-leave-avatar-clip' },
};

const cache = new Map<string, string>();

function loadSvg(kind: CardKind, template: CardTemplate): { svg: string; clip: string } {
  const key = `${kind}-${template}`;
  const entry = FILES[key];
  if (!entry) throw new Error(`unknown card template: ${key}`);

  const hit = cache.get(key);
  if (hit) return { svg: hit, clip: entry.clip };

  try {
    const svg = readFileSync(join(HERE, 'assets', entry.file), 'utf8');
    cache.set(key, svg);
    return { svg, clip: entry.clip };
  } catch {
    throw new Error(`welcome template missing: ${entry.file}`);
  }
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => {
    const cp = c.codePointAt(0);
    return cp !== undefined ? `&#${cp};` : c;
  });
}

/** Avatar frames differ per template: template 1 is a circle, 2 a square. */
const AVATAR_BOX = {
  1: { x: 430, y: 82, size: 164 },
  2: { x: 424, y: 64, size: 176 },
} as const;

export function renderWelcomeSvg(opts: WelcomeCardOptions): string {
  const { svg: source, clip } = loadSvg(opts.kind, opts.template);
  const v = (s: string | undefined) => esc(s ?? '');

  // Template 1 has three stacked lines (greeting / person / footer). Template 2
  // has only two: its big outlined line IS the person's name, so the greeting
  // goes into the badge-style headline and the name takes the big line.
  // `name` is the greeting ("Selamat Datang!"), `subtitle` is the person.
  // Template 1 stacks three lines, so each maps to its own slot. Template 2
  // has a big outlined line for the PERSON and two corner badges that carry
  // the greeting, so the greeting goes there instead of being dropped.
  const person = opts.subtitle ?? '';
  let svg = source;

  if (opts.template === 1) {
    svg = svg
      .replace(/\{\{HEADLINE\}\}/g, v(opts.name))
      .replace(/\{\{SUBTITLE\}\}/g, v(person));
  } else {
    const greeting = opts.name.toUpperCase();
    const [g1, g2] = greeting.split(/\s+/, 2);
    svg = svg
      .replace(/\{\{HEADLINE\}\}/g, v(person.toUpperCase() || opts.name.toUpperCase()))
      .replace(/\{\{GREETING\}\}/g, v(g1 ?? greeting))
      .replace(/\{\{GREETING2\}\}/g, v(g2 ?? ''));
  }

  svg = svg.replace(/\{\{FOOTER\}\}/g, v(opts.footer));

  // leave2.svg already carries its own badge wording (SEE YOU AROUND / BYE
  // BYE!), so no badge substitution is needed — only the text tokens differ.

  // Swap the silhouette for the supplied image, keeping the same clip shape.
  const box = AVATAR_BOX[opts.template];
  const replacement = opts.avatarDataUri
    ? `<image clip-path="url(#${clip})" href="${opts.avatarDataUri}" x="${box.x}" y="${box.y}" width="${box.size}" height="${box.size}" preserveAspectRatio="xMidYMid slice" />`
    : '';
  svg = svg.replace(/\{\{AVATAR_START\}\}[\s\S]*?\{\{AVATAR_END\}\}/, replacement);

  return svg;
}

export const WELCOME_TEMPLATE_FILES = FILES;
