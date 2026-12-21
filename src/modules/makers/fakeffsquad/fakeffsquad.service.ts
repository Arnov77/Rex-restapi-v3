import sharp from 'sharp';
import { createCanvas, GlobalFonts, type SKRSContext2D } from '@napi-rs/canvas';
import { Internal } from '@shared/errors.js';
import type { FakeFFSquadQuery } from './fakeffsquad.schemas.js';
import {
  discoverFontFile,
  getTemplateFile,
  TEMPLATE_CONFIGS,
  TEMPLATE_IDS,
  type SquadSlotConfig,
} from './fakeffsquad.templates.js';

export interface FakeFFSquadResult {
  buffer:     Buffer;
  mimeType:   'image/png' | 'image/jpeg' | 'image/webp';
  format:     'png' | 'jpeg' | 'webp';
  templateId: string;
}

const MIME = {
  png:  'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
} as const;

const REGISTERED_FONT_FAMILY = 'FakeFFSquadNameFont';
const HORIZONTAL_PADDING_PX  = 6;
let registeredFontPath: string | null = null;
let lastTemplateIndex = -1;

function ensureFontRegistered(): void {
  const fontPath = discoverFontFile();

  if (!fontPath) {
    throw Internal(
      'No FakeFFSquad font file found. Put a .ttf/.otf font in assets/fonts/.',
    );
  }

  if (registeredFontPath === fontPath) return;

  const ok = GlobalFonts.registerFromPath(fontPath, REGISTERED_FONT_FAMILY);
  if (!ok) {
    throw Internal(`Failed to register FakeFFSquad font from: ${fontPath}`);
  }

  registeredFontPath = fontPath;
}

function pickRandomTemplateId(): string {
  if (TEMPLATE_IDS.length === 0) {
    throw Internal('No FakeFFSquad templates configured in fakeffsquad-template-coordinates.json.');
  }

  if (TEMPLATE_IDS.length === 1) return TEMPLATE_IDS[0]!;

  let index = 0;
  do {
    index = Math.floor(Math.random() * TEMPLATE_IDS.length);
  } while (index === lastTemplateIndex);

  lastTemplateIndex = index;
  return TEMPLATE_IDS[index]!;
}

function drawSlotName(
  ctx: SKRSContext2D,
  text: string,
  slot: SquadSlotConfig,
  w: number,
  h: number,
  baseFontSize: number,
): void {
  const leftPx    = w * slot.markerLeftRatio;
  const rightPx   = w * slot.markerRightRatio;
  const x         = Math.round(w * slot.xRatio);
  const y         = Math.round(h * slot.yRatio);
  const textAlign = slot.textAlign;

  const maxWidth =
    textAlign === 'center'
      ? Math.max(1, Math.round(Math.min(x - leftPx, rightPx - x) * 2 - HORIZONTAL_PADDING_PX))
      : Math.max(1, Math.round(rightPx - leftPx - HORIZONTAL_PADDING_PX));

  let size      = baseFontSize;
  const minSize = 6;

  ctx.textAlign    = textAlign;
  ctx.textBaseline = 'middle';
  ctx.font         = `500 ${size}px "${REGISTERED_FONT_FAMILY}"`;

  let textWidth = ctx.measureText(text).width;
  while (size > minSize && textWidth > maxWidth) {
    size -= 1;
    ctx.font  = `500 ${size}px "${REGISTERED_FONT_FAMILY}"`;
    textWidth = ctx.measureText(text).width;
  }

  const safeWidth = Math.max(1, textWidth);
  const gradLeft =
    textAlign === 'left'
      ? x
      : textAlign === 'right'
        ? x - safeWidth
        : x - safeWidth / 2;

  const grad = ctx.createLinearGradient(gradLeft, 0, gradLeft + safeWidth, 0);
  grad.addColorStop(0,    '#fcfde5'); // putih krem terang di kiri
  grad.addColorStop(0.25, '#faf3c6'); // krem hangat
  grad.addColorStop(0.55, '#f0c856'); // kuning emas tengah
  grad.addColorStop(0.8,  '#e8ab32'); // emas tua
  grad.addColorStop(1,    '#ed9927'); // oranye amber di kanan

  ctx.save();
  ctx.shadowColor   = 'rgba(0, 0, 0, 0.58)';
  ctx.shadowBlur    = 1.5;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 1;
  ctx.fillStyle     = grad;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function makeNamesLayer(
  names: [string, string, string, string],
  templateId: string,
): Buffer {
  const cfg = TEMPLATE_CONFIGS[templateId];
  if (!cfg) throw Internal(`No config for template: ${templateId}`);

  const { templateWidth: w, templateHeight: h, fontSize } = cfg;

  const canvas = createCanvas(w, h);
  const ctx    = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  drawSlotName(ctx, names[0], cfg.p1, w, h, fontSize);
  drawSlotName(ctx, names[1], cfg.p2, w, h, fontSize);
  drawSlotName(ctx, names[2], cfg.p3, w, h, fontSize);
  drawSlotName(ctx, names[3], cfg.p4, w, h, fontSize);

  return canvas.toBuffer('image/png');
}

async function renderOnce(opts: FakeFFSquadQuery): Promise<FakeFFSquadResult> {
  ensureFontRegistered();

  const templateId   = pickRandomTemplateId();
  const templateFile = getTemplateFile(templateId);
  const namesLayer   = makeNamesLayer(
    [
      opts.name1.trim(),
      opts.name2.trim(),
      opts.name3.trim(),
      opts.name4.trim(),
    ],
    templateId,
  );

  let pipeline = sharp(templateFile).composite([
    { input: namesLayer, top: 0, left: 0 },
  ]);

  switch (opts.format) {
    case 'jpeg':
      pipeline = pipeline.jpeg({ quality: opts.quality });
      break;
    case 'webp':
      pipeline = pipeline.webp({ quality: opts.quality });
      break;
    default:
      pipeline = pipeline.png();
      break;
  }

  return {
    buffer:     await pipeline.toBuffer(),
    mimeType:   MIME[opts.format],
    format:     opts.format,
    templateId,
  };
}

export const fakeffsquadService = {
  generate(opts: FakeFFSquadQuery): Promise<FakeFFSquadResult> {
    return renderOnce(opts);
  },
};
