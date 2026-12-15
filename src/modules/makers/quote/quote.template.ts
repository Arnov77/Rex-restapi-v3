import { EMOJI_FAMILY, emojiFontFace } from '../_fonts/emoji-font.js';
/**
 * Twitter/X-style quote card HTML template.
 *
 * Three themes (light / dim / dark) mirror Twitter's own palettes. Font
 * stacks are bundled system fonts — no network fetch, so we can render in
 * a single page.setContent() call with no font-loading races.
 *
 * The card auto-sizes height: we wrap everything in #card with `display:
 * inline-block` and screenshot that element directly (not the viewport),
 * so the output is exactly the card's bounding box.
 *
 * Layout mirrors an X post: avatar column on the left, name/handle/time in
 * the header, body text, then the action row (reply, repost, like, views and
 * a bookmark/share pair) with counters.
 */

export interface QuoteTemplateOptions {
  text: string;
  name: string;
  handle: string;
  avatar?: string;
  verified: boolean;
  width: number;
  theme: 'light' | 'dim' | 'dark';
  font: 'sans' | 'serif' | 'mono';
  accent: string;
  time?: string;
  replies?: number;
  reposts?: number;
  likes?: number;
  views?: number;
  showActions: boolean;
}

const THEMES = {
  light: { bg: '#ffffff', fg: '#0f1419', sub: '#536471', border: '#eff3f4', action: '#536471', like: '#f91880', repost: '#00ba7c', reply: '#1d9bf0' },
  dim:   { bg: '#15202b', fg: '#f7f9f9', sub: '#8b98a5', border: '#38444d', action: '#8b98a5', like: '#f91880', repost: '#00ba7c', reply: '#1d9bf0' },
  dark:  { bg: '#000000', fg: '#e7e9ea', sub: '#71767b', border: '#2f3336', action: '#71767b', like: '#f91880', repost: '#00ba7c', reply: '#1d9bf0' },
} as const;

const FONTS = {
  sans:  '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif',
  serif: 'Georgia,"Times New Roman",serif',
  mono:  '"SFMono-Regular",Menlo,Consolas,"Liberation Mono",monospace',
} as const;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' :
    c === '<' ? '&lt;' :
    c === '>' ? '&gt;' :
    c === '"' ? '&quot;' : '&#39;',
  );
}

// Inline SVG initial avatar when none provided. Uses accent colour as bg.
function initialAvatar(name: string, accent: string): string {
  const initial = esc((name.trim()[0] ?? 'A').toUpperCase());
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' fill='${accent}'/><text x='32' y='42' font-family='Arial,sans-serif' font-size='32' font-weight='700' text-anchor='middle' fill='#fff'>${initial}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

const VERIFIED_BADGE = `
<svg viewBox="0 0 22 22" width="20" height="20" aria-label="Verified">
  <path fill="currentColor" d="M20.396 11c-.018-.646-.215-1.275-.57-1.816-.354-.54-.852-.972-1.438-1.246.223-.607.27-1.264.14-1.897-.131-.634-.437-1.218-.882-1.687-.47-.445-1.053-.75-1.687-.882-.633-.13-1.29-.083-1.897.14-.273-.587-.704-1.086-1.245-1.44S11.647 1.62 11 1.604c-.646.017-1.273.213-1.813.568s-.969.854-1.24 1.44c-.608-.223-1.267-.272-1.902-.14-.635.13-1.22.436-1.69.882-.445.47-.749 1.055-.878 1.688-.13.633-.08 1.29.144 1.896-.587.274-1.087.705-1.443 1.245-.356.54-.555 1.17-.574 1.817.02.647.218 1.276.574 1.817.356.54.856.972 1.443 1.245-.224.606-.274 1.263-.144 1.896.13.634.433 1.218.877 1.688.47.443 1.054.747 1.687.878.633.132 1.29.084 1.897-.136.274.586.705 1.084 1.246 1.439.54.354 1.17.551 1.816.569.647-.016 1.276-.213 1.817-.567s.972-.854 1.245-1.44c.604.239 1.266.296 1.903.164.636-.132 1.22-.447 1.68-.907.46-.46.776-1.044.908-1.681s.075-1.299-.165-1.903c.586-.274 1.084-.705 1.439-1.246.354-.54.551-1.17.569-1.816zM9.662 14.85l-3.429-3.428 1.293-1.302 2.072 2.072 4.4-4.794 1.347 1.246z"/>
</svg>`;

/** X glyphs, drawn at 18px to match the action row. */
const ICONS = {
  reply: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>`,
  repost: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>`,
  like: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l8.84 8.84 8.84-8.84a5.5 5.5 0 0 0 0-7.78z"/></svg>`,
  views: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 20h18"/><rect x="5" y="11" width="3" height="6" rx="0.5"/><rect x="10.5" y="7" width="3" height="10" rx="0.5"/><rect x="16" y="13" width="3" height="4" rx="0.5"/></svg>`,
  bookmark: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>`,
  share: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><path d="M16 6l-4-4-4 4"/><path d="M12 2v13"/></svg>`,
} as const;

function formatCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) {
    const v = n / 1000;
    return (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10).toString().replace('.', ',') + ' rb';
  }
  const v = n / 1_000_000;
  return (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10).toString().replace('.', ',') + ' jt';
}

export function renderQuoteHtml(opts: QuoteTemplateOptions): string {
  const t = THEMES[opts.theme];
  const fontStack = FONTS[opts.font] + `,${EMOJI_FAMILY}`;
  const avatar = opts.avatar ?? initialAvatar(opts.name, opts.accent);
  // Preserve line breaks the user typed; CSS `white-space: pre-wrap` handles it.
  const safeText = esc(opts.text);

  const count = (n: number | undefined) => (typeof n === 'number' && n > 0 ? formatCount(n) : '');

  const actions = opts.showActions
    ? `<div class="actions">
      <span class="act reply">${ICONS.reply}${count(opts.replies) ? `<b>${count(opts.replies)}</b>` : ''}</span>
      <span class="act repost">${ICONS.repost}${count(opts.reposts) ? `<b>${count(opts.reposts)}</b>` : ''}</span>
      <span class="act like">${ICONS.like}${count(opts.likes) ? `<b>${count(opts.likes)}</b>` : ''}</span>
      <span class="act views">${ICONS.views}${count(opts.views) ? `<b>${count(opts.views)}</b>` : ''}</span>
      <span class="act extra">${ICONS.bookmark}</span>
      <span class="act extra">${ICONS.share}</span>
    </div>`
    : '';

  return `<!doctype html>
<html><head><meta charset="utf-8"><style>${emojiFontFace()}
  html,body{margin:0;padding:0;background:transparent;}
  body{padding:24px;font-family:${FONTS[opts.font]};-webkit-font-smoothing:antialiased;}
  /* Emoji font is a fallback, never the base: applying it to a whole run makes
     Chromium use its wide advances for ASCII too. */
  .text,.name,.handle,.meta,.act,.who{font-family:${FONTS[opts.font]},${EMOJI_FAMILY};}
  #card{
    display:inline-block;
    width:${opts.width - 48}px;
    background:${t.bg};
    color:${t.fg};
    border:1px solid ${t.border};
    border-radius:16px;
    padding:20px 22px;
    box-sizing:border-box;
    box-shadow:0 1px 3px rgba(0,0,0,.04);
  }
  .head{display:flex;align-items:flex-start;gap:12px;}
  .avatar{width:48px;height:48px;border-radius:50%;object-fit:cover;flex:0 0 48px;background:${t.border};}
  .who{display:flex;flex-direction:column;line-height:1.3;min-width:0;flex:1;}
  .name-row{display:flex;align-items:center;gap:5px;}
  .name{font-weight:700;font-size:16px;color:${t.fg};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .badge{color:${opts.accent};display:inline-flex;align-items:center;}
  .handle{font-size:14.5px;color:${t.sub};white-space:nowrap;}
  .more{margin-left:auto;color:${t.sub};font-size:19px;line-height:1;letter-spacing:1px;padding-top:2px;}
  .text{
    margin-top:12px;
    font-size:20px;
    line-height:1.4;
    color:${t.fg};
    white-space:pre-wrap;
    word-wrap:break-word;
    overflow-wrap:break-word;
  }
  .meta{margin-top:12px;font-size:14px;color:${t.sub};display:flex;gap:6px;flex-wrap:wrap;align-items:baseline;}
  .meta b{color:${t.fg};font-weight:700;}
  .actions{
    margin-top:14px;
    padding-top:12px;
    border-top:1px solid ${t.border};
    display:flex;align-items:center;gap:0;
    font-size:13px;color:${t.action};
  }
  .act{display:inline-flex;align-items:center;gap:5px;flex:1;min-width:0;}
  .act b{font-weight:400;font-size:13px;}
  .act.reply{color:${t.action};}
  .act.repost{color:${t.action};}
  .act.like{color:${t.action};}
  .act.views{color:${t.action};}
  .act.extra{justify-content:flex-end;flex:0 0 auto;margin-left:14px;}
  .x-logo{margin-top:12px;display:flex;justify-content:flex-end;color:${opts.accent};opacity:.85;}
</style></head><body>
<div id="card">
  <div class="head">
    <img class="avatar" src="${esc(avatar)}" />
    <div class="who">
      <div class="name-row">
        <span class="name">${esc(opts.name)}</span>
        ${opts.verified ? `<span class="badge">${VERIFIED_BADGE}</span>` : ''}
        <span class="more">···</span>
      </div>
      <span class="handle">@${esc(opts.handle)}</span>
    </div>
  </div>
  <div class="text">${safeText}</div>
  ${opts.time ? `<div class="meta"><span>${esc(opts.time)}</span>${typeof opts.views === 'number' && opts.views > 0 ? `<span>·</span><b>${formatCount(opts.views)}</b><span>Tayangan</span>` : ''}</div>` : ''}
  ${actions}
</div>
<script>document.documentElement.dataset.ready='1';</script>
</body></html>`;
}
