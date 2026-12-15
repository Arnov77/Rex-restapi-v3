/**
 * X/Twitter post card rendered on @napi-rs/canvas.
 *
 * The browser version measured text with CSS. Canvas has no layout engine, so
 * this file does the same job by hand: wrap by word against the card width,
 * track a baseline cursor, and draw the avatar, verified badge, body, meta line
 * and action row. Text metrics come from the same context that paints, so what
 * is measured is what is drawn.
 *
 * Limits that matter: canvas cannot do rounded clipping of arbitrary shapes or
 * text selection — neither is needed here. It also has no colour-emoji shaping,
 * so emoji are drawn as glyphs from the bundled Apple subset registered under
 * its own family and appended to every font string.
 */

import { GlobalFonts, createCanvas, loadImage, type SKRSContext2D, type Image } from '@napi-rs/canvas';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));

export interface QuoteCanvasOptions {
  text: string;
  name: string;
  handle: string;
  avatar: Buffer | null;
  verified: boolean;
  width: number;
  theme: 'light' | 'dim' | 'dark';
  font: 'sans' | 'serif' | 'mono';
  accent: string;
  time: string;
  stats: { replies: number; reposts: number; likes: number; views: number };
  showActions: boolean;
}

export interface QuoteCanvasResult {
  width: number;
  height: number;
  png: Buffer;
}

const THEMES = {
  light: { bg: '#ffffff', fg: '#0f1419', sub: '#536471', border: '#eff3f4' },
  dim:   { bg: '#15202b', fg: '#f7f9f9', sub: '#8b98a5', border: '#38444d' },
  dark:  { bg: '#000000', fg: '#e7e9ea', sub: '#71767b', border: '#2f3336' },
} as const;

const FONTS = {
  sans:  '"DejaVu Sans", "Liberation Sans", sans-serif',
  serif: '"DejaVu Serif", "Liberation Serif", serif',
  mono:  '"DejaVu Sans Mono", "Liberation Mono", monospace',
} as const;

const EMOJI_FAMILY = 'QuoteAppleEmoji';
let emojiReady = false;

function ensureEmoji() {
  if (emojiReady) return;
  try {
    GlobalFonts.registerFromPath(join(HERE, '../_fonts/assets/AppleEmoji-subset.ttf'), EMOJI_FAMILY);
    emojiReady = true;
  } catch {
    // Missing font only costs emoji fidelity.
  }
}

const EMOJI_RE = /[\p{Extended_Pictographic}\uFE0F\u200D\u2190-\u21FF\u2600-\u27BF]/u;

function fontFor(text: string, size: number, weight = '') {
  const base = `${weight} ${size}px ${FONTS.sans}`.trim();
  return EMOJI_RE.test(text) ? `${base}, "${EMOJI_FAMILY}"` : base;
}

const PAD = 20;
const PAD_X = 22;
const RADIUS = 16;
const AVATAR = 48;
const HEAD_GAP = 12;
const TEXT_SIZE = 20;
const TEXT_LINE = 1.4;
const NAME_SIZE = 16;
const HANDLE_SIZE = 14.5;
const META_SIZE = 14;
const ACTION_SIZE = 13;
const ACTION_ICON = 18;
const SCALE = 2;

/** Greedy word wrap; returns the laid-out lines. */
function wrap(ctx: SKRSContext2D, text: string, maxWidth: number, size: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    if (!para) { out.push(''); continue; }
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      if (!word) continue;
      const attempt = line + word;
      ctx.font = fontFor(attempt, size);
      if (ctx.measureText(attempt).width <= maxWidth || !line) line = attempt;
      else { out.push(line.trimEnd()); line = word.trimStart(); }
    }
    if (line) out.push(line.trimEnd());
  }
  return out.length ? out : [''];
}

function roundRect(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function formatCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) {
    const v = n / 1000;
    return (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10).toString().replace('.', ',') + ' rb';
  }
  const v = n / 1_000_000;
  return (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10).toString().replace('.', ',') + ' jt';
}

/** Verified seal: a scalloped circle approximated with 16 bumps. */
function drawBadge(ctx: SKRSContext2D, cx: number, cy: number, r: number, color: string) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const rr = i % 2 === 0 ? r : r * 0.88;
    const x = cx + Math.cos(a) * rr;
    const y = cy + Math.sin(a) * rr;
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();

  // Tick
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(1.6, r * 0.17);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.42, cy + r * 0.02);
  ctx.lineTo(cx - r * 0.1, cy + r * 0.34);
  ctx.lineTo(cx + r * 0.45, cy - r * 0.32);
  ctx.stroke();
  ctx.restore();
}

/** Action glyphs, drawn as paths — no SVG rasterisation needed. */
/**
 * Glyph bounding boxes in the 24-unit design grid. The reply bubble starts at
 * y=2.5 and ends at 21, so centring the 24-box clips its tail; each icon is
 * offset by half the gap between its own box centre and the grid centre.
 */
const ICON_OFFSET: Record<'reply' | 'repost' | 'like' | 'views' | 'bookmark' | 'share', [number, number]> = {
  reply:    [0, -11.75], // spans 3..20.5  -> centre 11.75
  repost:   [0, -12],    // spans 1..23    -> centre 12
  like:     [0, -12.25], // spans 3.5..21  -> centre 12.25
  views:    [0, -12],    // bars 7..20 + baseline 20
  bookmark: [0, -12],    // spans 3..21
  share:    [0, -11.5],  // spans 2..21
};

function drawIcon(ctx: SKRSContext2D, kind: 'reply' | 'repost' | 'like' | 'views' | 'bookmark' | 'share', x: number, y: number, s: number) {
  ctx.save();
  const [ox, oy] = ICON_OFFSET[kind];
  ctx.translate(x + ox * (s / 24), y + (oy + 12) * (s / 24));
  ctx.strokeStyle = ctx.fillStyle as string;
  ctx.lineWidth = 1.9;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const u = s / 24;

  if (kind === 'reply') {
    // Closed outlined bubble with a tail at the bottom-left.
    ctx.beginPath();
    ctx.moveTo(12 * u, 3 * u);
    ctx.bezierCurveTo(17.2 * u, 3 * u, 21.3 * u, 6.6 * u, 21.3 * u, 11.3 * u);
    ctx.bezierCurveTo(21.3 * u, 15.9 * u, 17.2 * u, 19.6 * u, 12 * u, 19.6 * u);
    ctx.bezierCurveTo(10.3 * u, 19.6 * u, 8.7 * u, 19.2 * u, 7.3 * u, 18.4 * u);
    ctx.lineTo(3.2 * u, 20.5 * u);
    ctx.lineTo(4.6 * u, 16.4 * u);
    ctx.bezierCurveTo(3.6 * u, 15.0 * u, 3 * u, 13.2 * u, 3 * u, 11.3 * u);
    ctx.bezierCurveTo(3 * u, 6.6 * u, 6.9 * u, 3 * u, 12 * u, 3 * u);
    ctx.closePath();
    ctx.stroke();
  } else if (kind === 'repost') {
    ctx.beginPath();
    ctx.moveTo(17 * u, 1 * u); ctx.lineTo(21 * u, 5 * u); ctx.lineTo(17 * u, 9 * u);
    ctx.moveTo(3 * u, 11 * u); ctx.lineTo(3 * u, 9 * u);
    ctx.bezierCurveTo(3 * u, 6.8 * u, 4.8 * u, 5 * u, 7 * u, 5 * u); ctx.lineTo(21 * u, 5 * u);
    ctx.moveTo(7 * u, 23 * u); ctx.lineTo(3 * u, 19 * u); ctx.lineTo(7 * u, 15 * u);
    ctx.moveTo(21 * u, 13 * u); ctx.lineTo(21 * u, 15 * u);
    ctx.bezierCurveTo(21 * u, 17.2 * u, 19.2 * u, 19 * u, 17 * u, 19 * u); ctx.lineTo(3 * u, 19 * u);
    ctx.stroke();
  } else if (kind === 'like') {
    ctx.beginPath();
    ctx.moveTo(12 * u, 21 * u);
    ctx.bezierCurveTo(12 * u, 21 * u, 3 * u, 15.6 * u, 3 * u, 8.9 * u);
    ctx.bezierCurveTo(3 * u, 5.9 * u, 5.4 * u, 3.5 * u, 8.3 * u, 3.5 * u);
    ctx.bezierCurveTo(10 * u, 3.5 * u, 11.4 * u, 4.4 * u, 12 * u, 5.4 * u);
    ctx.bezierCurveTo(12.6 * u, 4.4 * u, 14 * u, 3.5 * u, 15.7 * u, 3.5 * u);
    ctx.bezierCurveTo(18.6 * u, 3.5 * u, 21 * u, 5.9 * u, 21 * u, 8.9 * u);
    ctx.bezierCurveTo(21 * u, 15.6 * u, 12 * u, 21 * u, 12 * u, 21 * u);
    ctx.closePath();
    ctx.stroke();
  } else if (kind === 'views') {
    ctx.beginPath();
    ctx.moveTo(3 * u, 20 * u); ctx.lineTo(21 * u, 20 * u);
    ctx.stroke();
    ctx.strokeRect(5 * u, 11 * u, 3 * u, 6 * u);
    ctx.strokeRect(10.5 * u, 7 * u, 3 * u, 10 * u);
    ctx.strokeRect(16 * u, 13 * u, 3 * u, 4 * u);
  } else if (kind === 'bookmark') {
    ctx.beginPath();
    ctx.moveTo(19 * u, 21 * u); ctx.lineTo(12 * u, 16 * u); ctx.lineTo(5 * u, 21 * u);
    ctx.lineTo(5 * u, 5 * u);
    ctx.bezierCurveTo(5 * u, 3.9 * u, 5.9 * u, 3 * u, 7 * u, 3 * u);
    ctx.lineTo(17 * u, 3 * u);
    ctx.bezierCurveTo(18.1 * u, 3 * u, 19 * u, 3.9 * u, 19 * u, 5 * u);
    ctx.closePath();
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(4 * u, 12 * u); ctx.lineTo(4 * u, 19 * u);
    ctx.bezierCurveTo(4 * u, 20.1 * u, 4.9 * u, 21 * u, 6 * u, 21 * u);
    ctx.lineTo(18 * u, 21 * u);
    ctx.bezierCurveTo(19.1 * u, 21 * u, 20 * u, 20.1 * u, 20 * u, 19 * u);
    ctx.lineTo(20 * u, 12 * u);
    ctx.moveTo(16 * u, 6 * u); ctx.lineTo(12 * u, 2 * u); ctx.lineTo(8 * u, 6 * u);
    ctx.moveTo(12 * u, 2 * u); ctx.lineTo(12 * u, 15 * u);
    ctx.stroke();
  }
  ctx.restore();
}

export function renderQuoteCanvas(opts: QuoteCanvasOptions, avatarImg: Image | null): QuoteCanvasResult {
  ensureEmoji();
  const t = THEMES[opts.theme];

  const cardW = opts.width - PAD * 2;
  const textW = cardW - PAD_X * 2;
  // The body is indented under the header with the avatar column on the left.
  const bodyIndent = 0;
  const probe = createCanvas(1, 1).getContext('2d');

  // --- measure -------------------------------------------------------------
  probe.font = fontFor(`${opts.name}  `, NAME_SIZE, 'bold');
  const nameW = Math.min(probe.measureText(opts.name).width, textW - AVATAR - HEAD_GAP - 60);

  probe.font = fontFor(`@${opts.handle}`, HANDLE_SIZE);
  const handleW = probe.measureText(`@${opts.handle}`).width;

  const lines = wrap(probe, opts.text, textW - bodyIndent, TEXT_SIZE);
  const lineH = TEXT_SIZE * TEXT_LINE;

  probe.font = fontFor(opts.time, META_SIZE);
  const metaW = probe.measureText(`${opts.time} · ${formatCount(opts.stats.views)} Tayangan`).width;

  // --- vertical layout -----------------------------------------------------
  // Header occupies PAD..(headerBottom). Name baseline sits at PAD+20+NAME*0.85,
  // handle goes one line below it — so the block ends near the handle baseline.
  const headerTop = PAD + 20;
  const headerBottom = headerTop + NAME_SIZE * 0.85 + HANDLE_SIZE * 1.35;
  const headH = Math.max(AVATAR, headerBottom - headerTop);
  const textTop = headerTop + headH + 14;
  const textH = lines.length * lineH;
  const metaTop = textTop + textH + 8;
  const metaH = META_SIZE * 1.4;
  const actionsTop = metaTop + metaH + 10;
  const actionsH = opts.showActions ? 10 + ACTION_ICON + 12 : 0;

  const cardH = actionsTop + actionsH + (opts.showActions ? 2 : PAD);
  const width = opts.width;
  const height = cardH + PAD * 2;

  const canvas = createCanvas(width * SCALE, height * SCALE);
  const ctx = canvas.getContext('2d');
  ctx.scale(SCALE, SCALE);
  ctx.clearRect(0, 0, width, height);

  // Card shell
  ctx.fillStyle = t.bg;
  ctx.strokeStyle = t.border;
  ctx.lineWidth = 1;
  roundRect(ctx, PAD, PAD, cardW, cardH, RADIUS);
  ctx.fill();
  ctx.stroke();

  // --- header --------------------------------------------------------------
  const ax = PAD + PAD_X;
  const ay = PAD + 20;

  ctx.save();
  ctx.beginPath();
  ctx.arc(ax + AVATAR / 2, ay + AVATAR / 2, AVATAR / 2, 0, Math.PI * 2);
  ctx.clip();
  if (avatarImg) {
    ctx.drawImage(avatarImg, ax, ay, AVATAR, AVATAR);
  } else {
    // Initial-letter avatar, matching the HTML fallback.
    ctx.fillStyle = opts.accent;
    ctx.fillRect(ax, ay, AVATAR, AVATAR);
    ctx.fillStyle = '#ffffff';
    ctx.font = `bold ${Math.round(AVATAR * 0.5)}px ${FONTS.sans}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText((opts.name.trim()[0] ?? 'A').toUpperCase(), ax + AVATAR / 2, ay + AVATAR / 2 + 1);
    ctx.textAlign = 'left';
  }
  ctx.restore();

  const nx = ax + AVATAR + HEAD_GAP;
  let ny = ay + NAME_SIZE * 0.85;

  ctx.textBaseline = 'alphabetic';
  ctx.font = fontFor(opts.name, NAME_SIZE, 'bold');
  ctx.fillStyle = t.fg;
  ctx.fillText(opts.name, nx, ny);

  let cursorX = nx + nameW + 5;
  if (opts.verified) {
    drawBadge(ctx, cursorX + 9, ny - NAME_SIZE * 0.35, 9, opts.accent);
    cursorX += 24;
  }

  // Overflow dots, right-aligned in the header.
  ctx.fillStyle = t.sub;
  ctx.font = `bold ${META_SIZE}px ${FONTS.sans}`;
  ctx.textAlign = 'right';
  ctx.fillText('···', PAD + cardW - PAD_X, ny);
  ctx.textAlign = 'left';

  // There is only room for the handle under the name if the name is short;
  // otherwise X wraps it, so keep the same single-column behaviour.
  ny += HANDLE_SIZE * 1.35;
  ctx.font = fontFor(`@${opts.handle}`, HANDLE_SIZE);
  ctx.fillStyle = t.sub;
  ctx.fillText(`@${opts.handle}`, nx, ny);
  void handleW;

  // --- body ----------------------------------------------------------------
  ctx.font = fontFor(opts.text, TEXT_SIZE);
  ctx.fillStyle = t.fg;
  let ty = textTop + TEXT_SIZE * 0.85;
  for (const line of lines) {
    ctx.font = fontFor(line, TEXT_SIZE);
    ctx.fillText(line, PAD + PAD_X + bodyIndent, ty);
    ty += lineH;
  }

  // --- meta ----------------------------------------------------------------
  const metaY = metaTop + META_SIZE * 0.95;
  ctx.font = fontFor(opts.time, META_SIZE);
  ctx.fillStyle = t.sub;
  ctx.fillText(opts.time, PAD + PAD_X, metaY);

  const timeW = ctx.measureText(opts.time).width;
  ctx.fillText('·', PAD + PAD_X + timeW + 6, metaY);

  const viewText = formatCount(opts.stats.views);
  const viewX = PAD + PAD_X + timeW + 18;
  ctx.fillStyle = t.fg;
  ctx.font = `bold ${META_SIZE}px ${FONTS.sans}`;
  ctx.fillText(viewText, viewX, metaY);

  const viewW = ctx.measureText(viewText).width;
  ctx.font = fontFor('Tayangan', META_SIZE);
  ctx.fillStyle = t.sub;
  ctx.fillText('Tayangan', viewX + viewW + 6, metaY);
  void metaW;

  // --- actions -------------------------------------------------------------
  if (opts.showActions) {
    const lineY = metaTop + metaH + 8;
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD + PAD_X, lineY);
    ctx.lineTo(PAD + cardW - PAD_X, lineY);
    ctx.stroke();

    // One row: icon and label share a vertical centre. textBaseline is
    // 'middle' here so the number lines up with the glyph instead of hanging
    // below it.
    const rowCenterY = lineY + 10 + ACTION_ICON / 2;
    const slot = textW / 4.6;
    const startX = PAD + PAD_X;

    const items: Array<['reply' | 'repost' | 'like' | 'views', number]> = [
      ['reply', opts.stats.replies],
      ['repost', opts.stats.reposts],
      ['like', opts.stats.likes],
      ['views', opts.stats.views],
    ];

    ctx.textBaseline = 'middle';
    items.forEach(([kind, value], i) => {
      const x = startX + slot * i;
      ctx.fillStyle = t.sub;
      drawIcon(ctx, kind, x, rowCenterY - ACTION_ICON / 2, ACTION_ICON);

      if (value > 0) {
        ctx.font = fontFor(formatCount(value), ACTION_SIZE);
        ctx.fillStyle = t.sub;
        ctx.fillText(formatCount(value), x + ACTION_ICON + 5, rowCenterY);
      }
    });
    ctx.textBaseline = 'alphabetic';

    // Bookmark + share, right-aligned.
    ctx.fillStyle = t.sub;
    const shareX = PAD + cardW - PAD_X - ACTION_ICON;
    const bookmarkX = shareX - ACTION_ICON - 14;
    drawIcon(ctx, 'bookmark', bookmarkX, rowCenterY - ACTION_ICON / 2, ACTION_ICON);
    drawIcon(ctx, 'share', shareX, rowCenterY - ACTION_ICON / 2, ACTION_ICON);
  }

  return { width, height, png: Buffer.from(canvas.toBuffer('image/png')) };
}

/** Preload an avatar buffer into a drawable image, or null when unreadable. */
export async function loadAvatar(buf: Buffer | null): Promise<Image | null> {
  if (!buf) return null;
  try {
    return await loadImage(buf);
  } catch {
    return null;
  }
}
