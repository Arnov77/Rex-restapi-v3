/**
 * Returns a self-contained HTML document that renders one brat-style
 * caption frame. Mirrors bratify.vercel.app's CSS exactly:
 *   font-family: arialnarrow (embedded TTF, no network)
 *   text-align: justify
 *   filter: blur(1.5px) by default
 *   no padding, no letter-spacing, no text-transform
 * Font-size auto-shrinks until the text fits both axes.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { EMOJI_FAMILY, emojiFontFace } from '../_fonts/emoji-font.js';

export interface BratTemplateOptions {
  text: string;
  width: number;
  height: number;
  blur: number;
  background: string;
  color: string;
  /** Optional pre-validated background image URL (already SSRF-checked). */
  bgImage?: string;
}

export interface BratV2TemplateOptions {
  text: string;
  width: number;
  height: number;
  background: string;
  color: string;
  bgImage?: string;
}

// Embed the bundled Arial Narrow TTF as a data URI so `setContent` can render
// it without any network fetch. Loaded once at module init.
const FONT_DATA_URI: string = (() => {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const ttf = readFileSync(join(here, 'assets', 'arialnarrow.ttf'));
    return `data:font/ttf;base64,${ttf.toString('base64')}`;
  } catch {
    return '';
  }
})();

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' :
    c === '<' ? '&lt;' :
    c === '>' ? '&gt;' :
    c === '"' ? '&quot;' : '&#39;',
  );
}

export function renderBratHtml(opts: BratTemplateOptions): string {
  const bgLayer = opts.bgImage
    ? `background-image:url("${esc(opts.bgImage)}");background-size:cover;background-position:center;`
    : '';
  const fontFace = FONT_DATA_URI
    ? `@font-face{font-family:"arialnarrow";src:url("${FONT_DATA_URI}") format("truetype");font-weight:400;font-style:normal;font-display:block;}`
    : '';
  const emojiFace = emojiFontFace();
  // Only pay for the emoji font when the caption actually has emoji.
  const textHasEmoji = /\p{Extended_Pictographic}/u.test(opts.text);
  // Bratify uses 48px on a 384px box (24rem). That's 12.5% of width.
  // We start a bit larger and let the shrink-to-fit loop trim down.
  const startSize = Math.round(opts.width * 0.25);
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
  ${fontFace}
  ${textHasEmoji ? emojiFace : ''}
  html,body{margin:0;padding:0;width:${opts.width}px;height:${opts.height}px;overflow:hidden;background:${opts.background};${bgLayer}}
  #t{
    box-sizing:border-box;
    width:${opts.width}px;
    height:${opts.height}px;
    color:${opts.color};
    font-family:"arialnarrow","Arial Narrow",${EMOJI_FAMILY},Arial,sans-serif;
    font-weight:400;
    text-align:justify;
    filter:blur(${opts.blur}px);
    backface-visibility:hidden;
    word-break:break-word;
    overflow:hidden;
    font-size:${startSize}px;
  }
</style></head><body>
<div id="t">${esc(opts.text)}</div>
<script>
  // Wait for the embedded font to load before measuring; otherwise the
  // shrink loop runs against fallback metrics and over-shrinks.
  (function(){
    var el=document.getElementById('t');
    function fit(){
      var size=parseInt(getComputedStyle(el).fontSize,10);
      for(var i=0;i<80;i++){
        if(el.scrollHeight<=el.clientHeight && el.scrollWidth<=el.clientWidth) break;
        size=Math.max(10,size-Math.ceil(size*0.05));
        el.style.fontSize=size+'px';
      }
      document.documentElement.dataset.ready='1';
    }
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(fit, fit);
    } else {
      fit();
    }
  })();
</script>
</body></html>`;
}

/**
 * Deterministic time-driven HTML template for bratvid v2.
 * Exposes `window.__setTime(ms)` and `window.__animEndMs` so Playwright
 * can step frame-by-frame without real-time CSS animation jitter.
 */
export function renderBratV2Html(opts: BratV2TemplateOptions): string {
  const bgLayer = opts.bgImage
    ? `background-image:url("${esc(opts.bgImage)}");background-size:cover;background-position:center;`
    : '';
  const fontFace = FONT_DATA_URI
    ? `@font-face{font-family:"arialnarrow";src:url("${FONT_DATA_URI}") format("truetype");font-weight:400 900;font-style:normal;font-display:block;}`
    : '';
  const emojiFace = emojiFontFace();
  const words = opts.text.trim().split(/\s+/).filter(Boolean);
  const spans = words
    .map((w, i) => `<span class="w" data-i="${i}">${esc(w)}</span>`)
    .join(' ');
  // Only pay for the emoji font when the caption actually has emoji.
  const textHasEmoji = /\p{Extended_Pictographic}/u.test(opts.text);

  const startSize = Math.round(opts.width * 0.24);
  const padX = Math.round(opts.width * 0.09);
  const padY = Math.round(opts.height * 0.1);

  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
  ${fontFace}
  ${textHasEmoji ? emojiFace : ''}
  html,body{margin:0;padding:0;width:${opts.width}px;height:${opts.height}px;overflow:hidden;background:${opts.background};${bgLayer}}
  body{display:flex;align-items:center;justify-content:flex-start;}
  #t{
    box-sizing:border-box;
    width:${opts.width}px;
    max-height:${opts.height}px;
    padding:${padY}px ${padX}px;
    color:${opts.color};
    font-family:"Impact","Anton","arialnarrow","Arial Narrow",${EMOJI_FAMILY},Arial,sans-serif;
    font-weight:900;
    line-height:1.05;
    letter-spacing:-0.01em;
    text-align:left;
    word-break:break-word;
    overflow:hidden;
    font-size:${startSize}px;
  }
  .w{
    display:inline-block;
    opacity:0;
    transform-origin:center center;
    will-change:opacity,transform,filter;
  }
  #t.shine{
    color:transparent;
    background-image:linear-gradient(115deg, ${opts.color} 0%, ${opts.color} 40%, rgba(255,255,255,0.92) 48%, rgba(255,255,255,0.92) 52%, ${opts.color} 60%, ${opts.color} 100%);
    background-size:260% 100%;
    -webkit-background-clip:text;
    background-clip:text;
  }
  #t.shine .w{
    color:inherit;
  }
</style></head><body>
<div id="t">${spans}</div>
<script>
  (function(){
    var el = document.getElementById('t');
    var wordEls = Array.prototype.slice.call(el.querySelectorAll('.w'));
    var count = Math.max(1, wordEls.length);

    var initialBlankMs = 120;
    var staggerMs = Math.min(110, Math.round(420 / count));
    var wordFadeMs = 260;
    var revealEndMs = initialBlankMs + (count - 1) * staggerMs + wordFadeMs;
    var holdBeforeShineMs = 140;
    var shineStartMs = revealEndMs + holdBeforeShineMs;
    var shineDurMs = 420;
    var shineEndMs = shineStartMs + shineDurMs;

    window.__animEndMs = shineEndMs;

    function clamp01(v){ return v < 0 ? 0 : (v > 1 ? 1 : v); }
    function easeOutCubic(t){ return 1 - Math.pow(1 - t, 3); }

    window.__setTime = function(ms){
      for (var i = 0; i < wordEls.length; i++) {
        var w = wordEls[i];
        var start = initialBlankMs + i * staggerMs;
        var p = clamp01((ms - start) / wordFadeMs);
        var e = easeOutCubic(p);
        w.style.opacity = String(e);
        w.style.transform = 'scale(' + (0.92 + 0.08 * e).toFixed(4) + ')';
        w.style.filter = e >= 0.999 ? 'none' : ('blur(' + ((1 - e) * 3.5).toFixed(2) + 'px)');
      }

      // The shine sweep only toggles the gradient while it is in flight. Once it
      // finishes we must keep the class on with the gradient parked at a solid
      // colour: removing it here left color:transparent (set by .shine) with no
      // gradient underneath, so every frame after the sweep rendered blank.
      if (ms >= shineStartMs && ms <= shineEndMs) {
        var sp = clamp01((ms - shineStartMs) / shineDurMs);
        var pos = 110 - sp * 160;
        el.classList.add('shine');
        el.style.backgroundPosition = pos.toFixed(2) + '% 0%';
      } else if (ms > shineEndMs) {
        // Sweep done: drop the clip trick entirely and paint a solid colour.
        // Keeping .shine leaves color:transparent, and if the band is not over
        // the glyphs the caption renders blank for the whole hold phase.
        el.classList.remove('shine');
        el.style.backgroundPosition = '';
        el.style.color = '';
      } else {
        el.classList.remove('shine');
        el.style.backgroundPosition = '';
      }
    };

    function fit(){
      var size = parseInt(getComputedStyle(el).fontSize, 10);
      var maxH = ${opts.height};
      var maxW = ${opts.width};
      for (var i = 0; i < 80; i++) {
        if (el.scrollHeight <= maxH && el.scrollWidth <= maxW) break;
        size = Math.max(12, size - Math.ceil(size * 0.05));
        el.style.fontSize = size + 'px';
      }
      window.__setTime(0);
      document.documentElement.dataset.ready = '1';
    }

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(fit, fit);
    } else {
      fit();
    }
  })();
</script>
</body></html>`;
}
