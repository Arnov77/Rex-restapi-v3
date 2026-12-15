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

function loadFontDataUri(filename: string): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const ttf = readFileSync(join(here, 'assets', filename));
    return `data:font/ttf;base64,${ttf.toString('base64')}`;
  } catch {
    return '';
  }
}

// Embed bundled TTF fonts as data URIs so `setContent` can render without
// any network fetch or OS-level font dependency. Loaded once at module init.
const FONT_DATA_URI = loadFontDataUri('arialnarrow.ttf');
const IMPACT_DATA_URI = loadFontDataUri('impact.ttf');
const ANTON_DATA_URI = loadFontDataUri('Anton-Regular.ttf');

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
 *
 * Animation timeline (matching reference bratv2.mp4):
 *  1. Blank lead-in (150ms)
 *  2. Staggered word pop-in with scale overshoot (0.25 -> ~1.08 -> 1.0),
 *     blur-in, and an initial diagonal shine sweep during reveal
 *  3. Brief solid hold (~95ms)
 *  4. Double-pulse diagonal shine sweep (~250ms total)
 *  5. Final static solid hold (handled via FFmpeg tpad holdMs)
 */
export function renderBratV2Html(opts: BratV2TemplateOptions): string {
  const bgLayer = opts.bgImage
    ? `background-image:url("${esc(opts.bgImage)}");background-size:cover;background-position:center;`
    : '';
  const impactFace = IMPACT_DATA_URI
    ? `@font-face{font-family:"Impact";src:url("${IMPACT_DATA_URI}") format("truetype");font-weight:400 900;font-style:normal;font-display:block;}`
    : '';
  const antonFace = ANTON_DATA_URI
    ? `@font-face{font-family:"Anton";src:url("${ANTON_DATA_URI}") format("truetype");font-weight:400 900;font-style:normal;font-display:block;}`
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
  ${impactFace}
  ${antonFace}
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
  #t.shine .w{
    color:transparent;
    background-image:linear-gradient(115deg, ${opts.color} 0%, ${opts.color} 38%, rgba(255,255,255,0.95) 48%, rgba(255,255,255,0.95) 52%, ${opts.color} 62%, ${opts.color} 100%);
    background-size:260% 100%;
    background-attachment:fixed;
    background-repeat:repeat;
    -webkit-background-clip:text;
    background-clip:text;
  }
</style></head><body>
<div id="t">${spans}</div>
<script>
  (function(){
    var el = document.getElementById('t');
    var wordEls = Array.prototype.slice.call(el.querySelectorAll('.w'));
    var count = Math.max(1, wordEls.length);

    var initialBlankMs = 150;
    var staggerMs = Math.min(85, Math.round(260 / count));
    var wordFadeMs = 350;
    var revealEndMs = initialBlankMs + (count - 1) * staggerMs + wordFadeMs;

    // Initial shine sweep overlapping the word reveal
    var revealShineStartMs = initialBlankMs + 70;
    var revealShineDurMs = Math.max(220, (count - 1) * staggerMs + 140);
    var revealShineEndMs = revealShineStartMs + revealShineDurMs;

    // Brief solid hold before the post-reveal double shine sweep
    var holdBeforeShineMs = 95;
    var shineStartMs = Math.max(revealEndMs, revealShineEndMs) + holdBeforeShineMs;
    var shinePass1DurMs = 95;
    var shinePass2DurMs = 155;
    var shineDurMs = shinePass1DurMs + shinePass2DurMs;
    var shineEndMs = shineStartMs + shineDurMs;

    window.__animEndMs = shineEndMs;

    function clamp01(v){ return v < 0 ? 0 : (v > 1 ? 1 : v); }
    function easeOutCubic(t){ return 1 - Math.pow(1 - t, 3); }
    function easeOutBack(t){
      var c1 = 2.2;
      var c3 = c1 + 1;
      return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    }

    function setShinePos(posPct){
      var pos = posPct.toFixed(2) + '% 0%';
      for (var i = 0; i < wordEls.length; i++) {
        wordEls[i].style.backgroundPosition = pos;
      }
    }

    function clearShine(){
      el.classList.remove('shine');
      for (var i = 0; i < wordEls.length; i++) {
        wordEls[i].style.backgroundPosition = '';
      }
    }

    window.__setTime = function(ms){
      for (var i = 0; i < wordEls.length; i++) {
        var w = wordEls[i];
        var start = initialBlankMs + i * staggerMs;
        var p = clamp01((ms - start) / wordFadeMs);
        var op = easeOutCubic(clamp01(p / 0.65));
        var sc = p <= 0 ? 0.25 : (p >= 1 ? 1 : 0.25 + 0.75 * easeOutBack(p));
        var blurP = clamp01(p / 0.7);
        var blurPx = (1 - easeOutCubic(blurP)) * 6;

        w.style.opacity = String(op);
        w.style.transform = sc === 1 ? 'scale(1)' : ('scale(' + sc.toFixed(4) + ')');
        w.style.filter = blurP >= 0.999 ? 'none' : ('blur(' + blurPx.toFixed(2) + 'px)');
      }

      if (ms >= revealShineStartMs && ms <= revealShineEndMs) {
        var rsp = clamp01((ms - revealShineStartMs) / revealShineDurMs);
        el.classList.add('shine');
        setShinePos(110 - rsp * 160);
      } else if (ms >= shineStartMs && ms <= shineEndMs) {
        var elapsed = ms - shineStartMs;
        el.classList.add('shine');
        if (elapsed <= shinePass1DurMs) {
          var p1 = clamp01(elapsed / shinePass1DurMs);
          setShinePos(110 - p1 * 160);
        } else {
          var p2 = clamp01((elapsed - shinePass1DurMs) / shinePass2DurMs);
          setShinePos(110 - p2 * 160);
        }
      } else {
        clearShine();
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