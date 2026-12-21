import sharp from 'sharp';
import { createCanvas, GlobalFonts, type SKRSContext2D } from '@napi-rs/canvas';
import { Internal } from '@shared/errors.js';
import type { FakeFFDuoQuery } from './fakeffduo.schemas.js';
import {
  discoverFontFile,
  getTemplateFile,
  TEMPLATE_CONFIGS,
  TEMPLATE_IDS,
  type DuoSlotConfig,
} from './fakeffduo.templates.js';

export interface FakeFFDuoResult {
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

const REGISTERED_FONT_FAMILY = 'FakeFFDuoNameFont';
const HORIZONTAL_PADDING_PX  = 12;
let registeredFontPath: string | null = null;
let lastTemplateIndex = -1;

function ensureFontRegistered(): void {
  const fontPath = discoverFontFile();

  if (!fontPath) {
    throw Internal(
      'No FakeFFDuo font file found. Put a .ttf/.otf font in assets/fonts/.',
    );
  }

  if (registeredFontPath === fontPath) return;

  const ok = GlobalFonts.registerFromPath(fontPath, REGISTERED_FONT_FAMILY);
  if (!ok) {
    throw Internal(`Failed to register FakeFFDuo font from: ${fontPath}`);
  }

  registeredFontPath = fontPath;
}

function pickRandomTemplateId(): string {
  if (TEMPLATE_IDS.length === 0) {
    throw Internal('No FakeFFDuo templates configured in fakeffduo-template-coordinates.json.');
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
  slot: DuoSlotConfig,
  w: number,
  h: number,
  baseFontSize: number,
): void {
  const leftPx    = w * slot.markerLeftRatio;
  const rightPx   = w * slot.markerRightRatio;
  const x         = Math.round(w * slot.xRatio);
  const y         = Math.round(h * slot.yRatio);
  const textAlign = slot.textAlign;

  // Hitung batas lebar simetris terhadap x agar teks panjang tidak nabrak ikon/badge
  const maxWidth =
    textAlign === 'center'
      ? Math.max(1, Math.round(Math.min(x - leftPx, rightPx - x) * 2 - HORIZONTAL_PADDING_PX))
      : Math.max(1, Math.round(rightPx - leftPx - HORIZONTAL_PADDING_PX));

  let size      = baseFontSize;
  const minSize = 8;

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
  ctx.shadowColor   = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur    = 2;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 1;
  ctx.fillStyle     = grad;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function makeNamesLayer(name1: string, name2: string, templateId: string): Buffer {
  const cfg = TEMPLATE_CONFIGS[templateId];
  if (!cfg) throw Internal(`No config for template: ${templateId}`);

  const { templateWidth: w, templateHeight: h, fontSize } = cfg;

  const canvas = createCanvas(w, h);
  const ctx    = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  drawSlotName(ctx, name1, cfg.p1, w, h, fontSize);
  drawSlotName(ctx, name2, cfg.p2, w, h, fontSize);

  return canvas.toBuffer('image/png');
}

async function renderOnce(opts: FakeFFDuoQuery): Promise<FakeFFDuoResult> {
  ensureFontRegistered();

  const templateId   = pickRandomTemplateId();
  const templateFile = getTemplateFile(templateId);
  const namesLayer   = makeNamesLayer(opts.name1.trim(), opts.name2.trim(), templateId);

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

export const fakeffduoService = {
  generate(opts: FakeFFDuoQuery): Promise<FakeFFDuoResult> {
    return renderOnce(opts);
  },
};
