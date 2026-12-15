import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { EMOJI_FAMILY, emojiFontFace } from '../_fonts/emoji-font.js';

export interface SmemeTemplateOptions {
  image: string;
  top?: string;
  bottom?: string;
  format: 'png' | 'jpeg' | 'webp' | 'gif' | 'mp4';
  quality: number;
}

// Load font sekali saat module init — tidak ada network fetch saat render
const FONT_DATA_URI: string = (() => {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const ttf = readFileSync(join(here, 'assets', 'anton.ttf'));
    return `data:font/ttf;base64,${ttf.toString('base64')}`;
  } catch {
    return '';
  }
})();

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;',
  );
}

export function renderSmemeHtml(opts: SmemeTemplateOptions): string {
  const fontFace = FONT_DATA_URI
    ? `@font-face {
        font-family: 'Impacted';
        src: url("${FONT_DATA_URI}") format('truetype');
        font-weight: normal;
        font-style: normal;
        font-display: block;
      }`
    : '';
  const emojiFace = emojiFontFace();

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8"/>
<style>
  ${fontFace}
  ${emojiFace}

  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

  html, body {
    background: transparent;
    -webkit-font-smoothing: antialiased;
    text-rendering: geometricPrecision;
  }

  #canvas {
    position: relative;
    display: inline-block;
    line-height: 0;
    /* Never let a missing image collapse the element to 0px: Playwright cannot
       screenshot a zero-height node and reports a confusing 30s timeout. */
    min-width: 320px;
    min-height: 320px;
  }

  #canvas img {
    display: block;
    max-width: 800px;
    max-height: 800px;
    width: auto;
    height: auto;
  }

  .meme-text {
    position: absolute;
    left: 0;
    right: 0;
    padding: 0 10px;
    font-family: 'Impacted', Impact, ${EMOJI_FAMILY}, Arial, sans-serif;
    font-size: 52px;
    font-weight: normal;
    text-transform: uppercase;
    text-align: center;
    color: #fff;
    line-height: 1.1;
    letter-spacing: 1px;
    word-break: break-word;
    -webkit-text-stroke: 2px #000;
    text-shadow:
      2px  2px 0 #000,
     -2px  2px 0 #000,
      2px -2px 0 #000,
     -2px -2px 0 #000,
      0px  3px 0 #000,
      0px -3px 0 #000,
      3px  0px 0 #000,
     -3px  0px 0 #000;
  }

  .meme-text.top {
    top: 10px;
  }

  .meme-text.bottom {
    bottom: 10px;
  }
</style>
</head>
<body>
<div id="canvas">
  <img id="img" src="${esc(opts.image)}" alt=""/>
  ${opts.top    ? `<div class="meme-text top">${esc(opts.top)}</div>`    : ''}
  ${opts.bottom ? `<div class="meme-text bottom">${esc(opts.bottom)}</div>` : ''}
</div>

<script>
(async () => {
  const img = document.getElementById('img');
  // Cap the wait: a stalled image request must not block the render forever.
  await (img.complete ? Promise.resolve() : new Promise((resolve) => {
    let settled = false;
    const done = () => { if (!settled) { settled = true; resolve(); } };
    img.addEventListener('load',  done, { once: true });
    img.addEventListener('error', done, { once: true });
    setTimeout(done, 8000);
  }));

  // Tunggu font load dulu sebelum render
  if (document.fonts?.ready) await document.fonts.ready;

  const imgWidth = img.naturalWidth || img.offsetWidth || 500;
  const baseFontSize = Math.max(40, Math.min(140, Math.round(imgWidth * 0.14)));

  // Hitung font size berdasarkan panjang teks
  function calcSize(len) {
    let size;
    if (len <= 4)       size = baseFontSize;         // 1 kata pendek
    else if (len <= 8)  size = baseFontSize * 0.75;  // 1-2 kata
    else if (len <= 14) size = baseFontSize * 0.60;  // 2-3 kata
    else if (len <= 22) size = baseFontSize * 0.48;  // 3-4 kata
    else if (len <= 35) size = baseFontSize * 0.38;  // 4-6 kata
    else if (len <= 55) size = baseFontSize * 0.30;  // kalimat panjang
    else                size = baseFontSize * 0.24;  // sangat panjang
    return Math.max(20, Math.min(baseFontSize, Math.round(size)));
  }

  // Ambil semua elemen teks dan hitung ukuran masing-masing
  const textEls = document.querySelectorAll('.meme-text');
  const sizes = Array.from(textEls).map(el => calcSize((el.textContent || '').length));

  // Pakai ukuran terkecil untuk semua elemen biar konsisten
  const finalSize = Math.min(...sizes);
  textEls.forEach(el => { el.style.fontSize = finalSize + 'px'; });

  document.documentElement.dataset.ready = '1';
})();
</script>
</body>
</html>`;
}