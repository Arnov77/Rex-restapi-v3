/**
 * QC (WhatsApp quote sticker) rendered on @napi-rs/canvas.
 *
 * Why not the browser: a Playwright page costs ~120-250 ms to spin up and
 * screenshot, plus it holds a whole Chromium context. The layout here is one
 * rounded bubble with a tail, an avatar, wrapped text and a timestamp — all
 * cheap to measure and draw, and it drops the render to a few milliseconds.
 *
 * Colour emoji come from the bundled Apple emoji subset registered under a
 * dedicated family, because no system emoji font is installed on the VPS.
 */

import { GlobalFonts, createCanvas, type SKRSContext2D, type Image } from '@napi-rs/canvas';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));

export interface QcPayload {
  text: string;
  name: string;
  avatar: Buffer | null;
  theme: 'dark' | 'light';
  time: string;
}

export interface QcCanvasResult {
  width: number;
  height: number;
  /** PNG bytes with a transparent background. */
  png: Buffer;
}

const THEMES = {
  dark: {
    bubble: '#1f2c34',
    senderName: '#00a884',
    messageText: '#e9edef',
    time: 'rgba(255,255,255,0.38)',
    avatarBg: '#2a3942',
    avatarIcon: '#54656f',
  },
  light: {
    bubble: '#ffffff',
    senderName: '#00a884',
    messageText: '#111b21',
    time: 'rgba(0,0,0,0.38)',
    avatarBg: '#dfe5e7',
    avatarIcon: '#b0bec5',
  },
} as const;

// Layout constants mirror the old CSS so existing renders look identical.
const PAD_X = 12;
const PAD_Y = 8;
const AVATAR = 36;
const GAP = 8;
const BUBBLE_PAD_X = 14;
const BUBBLE_PAD_TOP = 6;
const BUBBLE_PAD_BOTTOM = 8;
const BUBBLE_RADIUS = 12;
const BUBBLE_MIN = 80;
const BUBBLE_MAX = 520;
const SENDER_SIZE = 13.5;
const SENDER_LINE = 1.2 * SENDER_SIZE; // 16.2
const BODY_SIZE = 15;
const BODY_LINE = 1.4 * BODY_SIZE; // 21
const TIME_SIZE = 11.5;
const TIME_GAP = 10;
const TAIL_W = 8;
const TAIL_H = 14;
const SCALE = 2;

const EMOJI_FAMILY = 'QcAppleEmoji';
const SANS = '"DejaVu Sans", "Liberation Sans", sans-serif';
let fontReady = false;

function ensureEmojiFont() {
  if (fontReady) return;
  const path = join(HERE, '../_fonts/assets/AppleEmoji-subset.ttf');
  try {
    GlobalFonts.registerFromPath(path, EMOJI_FAMILY);
    fontReady = true;
  } catch {
    // Without the emoji font the render still works, emoji fall back to tofu.
  }
}

const EMOJI_RE = /[\p{Extended_Pictographic}\uFE0F\u200D]/u;

/**
 * Split a run into per-word tokens that remember whether they carry emoji.
 * Canvas fillText picks the first font in the list that has the glyph, so a
 * string mixing text and emoji needs the emoji family appended per call.
 */
function fontFor(text: string, size: number, weight = ''): string {
  const base = `${weight} ${size}px ${SANS}`.trim();
  return EMOJI_RE.test(text) ? `${base}, "${EMOJI_FAMILY}"` : base;
}

/** Greedy word wrap against the bubble's text column. */
function wrapText(ctx: SKRSContext2D, text: string, maxWidth: number, size: number): string[] {
  const lines: string[] = [];

  for (const paragraph of text.split('\n')) {
    if (!paragraph) { lines.push(''); continue; }

    let line = '';
    for (const word of paragraph.split(/(\s+)/)) {
      if (!word) continue;
      const candidate = line + word;
      ctx.font = fontFor(candidate, size);
      if (ctx.measureText(candidate).width <= maxWidth || !line) {
        line = candidate;
      } else {
        lines.push(line.trimEnd());
        line = word.trimStart();
      }
    }
    if (line) lines.push(line.trimEnd());
  }

  return lines.length ? lines : [''];
}

function roundRect(
  ctx: SKRSContext2D,
  x: number, y: number, w: number, h: number,
  radii: [number, number, number, number],
) {
  const [tl, tr, br, bl] = radii;
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + tr);
  ctx.lineTo(x + w, y + h - br);
  ctx.quadraticCurveTo(x + w, y + h, x + w - br, y + h);
  ctx.lineTo(x + bl, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - bl);
  ctx.lineTo(x, y + tl);
  ctx.quadraticCurveTo(x, y, x + tl, y);
  ctx.closePath();
}

/** Circular avatar, using the remote image when it decoded. */
function drawAvatar(
  ctx: SKRSContext2D,
  img: Image | null,
  x: number, y: number,
  theme: 'dark' | 'light',
) {
  const t = THEMES[theme];
  ctx.save();
  ctx.beginPath();
  ctx.arc(x + AVATAR / 2, y + AVATAR / 2, AVATAR / 2, 0, Math.PI * 2);
  ctx.clip();

  if (img) {
    ctx.drawImage(img, x, y, AVATAR, AVATAR);
  } else {
    ctx.fillStyle = t.avatarBg;
    ctx.fillRect(x, y, AVATAR, AVATAR);
    // Silhouette: head circle plus shoulders, matching the old SVG fallback.
    ctx.fillStyle = t.avatarIcon;
    ctx.beginPath();
    ctx.arc(x + AVATAR / 2, y + 14, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(x + AVATAR / 2, y + 30, 11, 8, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export function renderQcCanvas(payload: QcPayload, avatarImg: Image | null = null): QcCanvasResult {
  ensureEmojiFont();
  const t = THEMES[payload.theme];

  // --- measure, in CSS pixels, then scale the context once ----------------
  const probe = createCanvas(1, 1).getContext('2d');

  const timeWidth = (() => {
    probe.font = fontFor(payload.time, TIME_SIZE);
    return probe.measureText(payload.time).width;
  })();

  probe.font = fontFor(payload.name, SENDER_SIZE, 'bold');
  const nameWidth = Math.min(probe.measureText(payload.name).width, BUBBLE_MAX - BUBBLE_PAD_X * 2);

  const innerMax = BUBBLE_MAX - BUBBLE_PAD_X * 2;
  // Text column leaves room for the timestamp on the last line.
  const textColumn = Math.max(24, innerMax - timeWidth - TIME_GAP);
  const lines = wrapText(probe, payload.text, textColumn, BODY_SIZE);

  probe.font = fontFor(payload.text, BODY_SIZE);
  const bodyWidth = Math.min(
    timeWidth + TIME_GAP + Math.max(...lines.map((l) => {
      probe.font = fontFor(l, BODY_SIZE);
      return probe.measureText(l).width;
    })),
    innerMax,
  );

  const bubbleW = Math.max(BUBBLE_MIN, Math.ceil(Math.max(nameWidth, bodyWidth) + BUBBLE_PAD_X * 2));
  const bubbleH = Math.ceil(
    BUBBLE_PAD_TOP + SENDER_LINE + 3 + Math.max(lines.length * BODY_LINE, BODY_LINE) + BUBBLE_PAD_BOTTOM,
  );

  const width = Math.ceil(TAIL_W + PAD_X * 2 + AVATAR + GAP + bubbleW);
  const height = Math.ceil(PAD_Y * 2 + Math.max(AVATAR, bubbleH));

  const canvas = createCanvas(width * SCALE, height * SCALE);
  const ctx = canvas.getContext('2d');
  ctx.scale(SCALE, SCALE);
  ctx.clearRect(0, 0, width, height);

  // Dynamic type metrics: canvas has no baseline shorthand, so position lines
  // by their optical centre rather than the alphabetic baseline.
  ctx.textBaseline = 'middle';

  const avatarX = TAIL_W + PAD_X;
  const avatarY = PAD_Y;
  drawAvatar(ctx, avatarImg, avatarX, avatarY, payload.theme);

  const bx = avatarX + AVATAR + GAP;
  const by = PAD_Y;

  // Bubble + tail (tail is a small triangle attached to the top-left corner).
  ctx.fillStyle = t.bubble;
  ctx.beginPath();
  ctx.moveTo(bx, by);
  ctx.lineTo(bx - TAIL_W, by);
  ctx.lineTo(bx, by + TAIL_H);
  ctx.closePath();
  ctx.fill();

  ctx.shadowColor = 'rgba(0,0,0,0.15)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 2;
  roundRect(ctx, bx, by, bubbleW, bubbleH, [2, BUBBLE_RADIUS, BUBBLE_RADIUS, BUBBLE_RADIUS]);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  // Sender name
  const textX = bx + BUBBLE_PAD_X;
  let cursorY = by + BUBBLE_PAD_TOP + SENDER_LINE / 2;
  ctx.font = fontFor(payload.name, SENDER_SIZE, 'bold');
  ctx.fillStyle = t.senderName;
  ctx.fillText(payload.name, textX, cursorY);

  // Body lines
  cursorY += SENDER_LINE / 2 + 3 + BODY_LINE / 2;
  ctx.font = fontFor(payload.text, BODY_SIZE);
  ctx.fillStyle = t.messageText;
  for (const line of lines) {
    ctx.font = fontFor(line, BODY_SIZE);
    ctx.fillText(line, textX, cursorY);
    cursorY += BODY_LINE;
  }

  // Timestamp sits on the last line, right-aligned inside the bubble.
  const lastLineY = by + BUBBLE_PAD_TOP + SENDER_LINE + 3 + (lines.length - 1) * BODY_LINE + BODY_LINE / 2;
  ctx.font = fontFor(payload.time, TIME_SIZE);
  ctx.fillStyle = t.time;
  const timeX = bx + bubbleW - BUBBLE_PAD_X - timeWidth;
  // Only place it on the last line when it fits beside the text; otherwise it
  // would overlap, so it drops to its own line.
  const lastLineWidth = (() => {
    ctx.font = fontFor(lines[lines.length - 1] ?? '', BODY_SIZE);
    return ctx.measureText(lines[lines.length - 1] ?? '').width;
  })();
  const fitsBeside = textX + lastLineWidth + TIME_GAP + timeWidth <= bx + bubbleW - BUBBLE_PAD_X + 0.5;
  ctx.font = fontFor(payload.time, TIME_SIZE);
  ctx.fillText(payload.time, timeX, fitsBeside ? lastLineY : lastLineY + BODY_LINE / 2 + TIME_SIZE / 2);

  return { width, height, png: Buffer.from(canvas.toBuffer('image/png')) };
}
