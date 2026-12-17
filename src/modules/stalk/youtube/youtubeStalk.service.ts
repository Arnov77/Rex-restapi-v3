import { AppError, Internal } from '@shared/errors.js';
import { LruCache } from '@shared/utils/lruCache.js';
import type { YoutubeStalkResponse } from './youtubeStalk.schemas.js';

const cache = new LruCache<string, YoutubeStalkResponse>({ max: 300, ttlMs: 10 * 60 * 1000 });

/** Accepts @handle, a bare handle, a UC… channel id, or any YouTube channel URL. */
function normaliseInput(input: string): { kind: 'handle' | 'id' | 'url'; value: string } {
  const raw = input.trim();
  if (/^https?:\/\//i.test(raw) || raw.includes('youtube.com') || raw.includes('youtu.be')) {
    return { kind: 'url', value: raw };
  }
  if (/^UC[\w-]{20,}$/.test(raw)) return { kind: 'id', value: raw };
  return { kind: 'handle', value: raw.replace(/^@/, '') };
}

function channelUrl(kind: 'handle' | 'id' | 'url', value: string): string {
  if (kind === 'url') return value;
  if (kind === 'id') return `https://www.youtube.com/channel/${value}`;
  return `https://www.youtube.com/@${value}`;
}

/**
 * "73.8K subscribers" / "73.8 thousand subscribers" / "1,2 jt subscriber"
 * / "31 juta subscriber" → a number. Handles Indonesian and English forms
 * because YouTube's UI language decides which one the page carries.
 */
function parseCompactNumber(text: string | undefined | null): number | null {
  if (!text) return null;
  // "25,490,250" and "1.234.567" are plain thousands — strip those separators
  // before looking for a suffix, otherwise the comma ends the match at "25".
  const cleaned = text.replace(/\b\d{1,3}(?:[.,]\d{3})+\b/g, (m) => m.replace(/[.,]/g, ''));
  const match = cleaned.match(/([\d.,]+)\s*(ribu|juta|miliar|rb|jt|thousand|million|billion|k|m|b)?/i);
  if (!match) return null;
  const digits = match[1]!.replace(',', '.');
  const n = Number.parseFloat(digits);
  if (!Number.isFinite(n)) return null;
  const unit = (match[2] ?? '').toLowerCase();
  const scale: Record<string, number> = {
    k: 1e3, rb: 1e3, ribu: 1e3, thousand: 1e3,
    m: 1e6, jt: 1e6, juta: 1e6, million: 1e6,
    b: 1e9, billion: 1e9, miliar: 1e9,
  };
  return Math.round(n * (scale[unit] ?? 1));
}

/** Pull the first JSON object that starts at `"marker":{` using brace counting. */
function sliceJsonProperty(html: string, marker: string): string | null {
  const at = html.indexOf(`"${marker}":{`);
  if (at === -1) return null;
  const start = html.indexOf('{', at);
  let depth = 0;
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Reads the human text of a stat block (subscriberCountText and friends).
 * The same page mixes simpleText, accessibilityData.label, and runs[].text,
 * so try each shape in turn.
 */
/** The unit that must appear in a matching stat, per key. */
const STAT_UNIT: Record<string, RegExp> = {
  subscriberCountText: /subscriber|pelanggan/i,
  videoCountText: /video/i,
  viewCountText: /view|ditonton|tonton/i,
};

/** Like statText, but returns the largest value across every occurrence. */
function statTextMax(html: string, key: string): string | null {
  const seen: string[] = [];
  let from = 0;
  for (;;) {
    const at = html.indexOf(`"${key}":{`, from);
    if (at === -1) break;
    const got = statText(html.slice(at), key);
    if (got) seen.push(got);
    from = at + key.length;
    if (seen.length > 40) break;
  }
  if (!seen.length) return null;
  return seen.sort((a, b) => (parseCompactNumber(b) ?? 0) - (parseCompactNumber(a) ?? 0))[0]!;
}

function statText(html: string, key: string): string | null {
  const unit = STAT_UNIT[key] ?? /./;
  const scopes: string[] = [];

  // The page repeats these keys for other channels (sidebar, recommendations).
  // Walk every occurrence and keep the first whose text actually carries the
  // proportional unit.
  let from = 0;
  for (;;) {
    const at = html.indexOf(`"${key}":{`, from);
    if (at === -1) break;
    scopes.push(html.slice(at, at + 900));
    from = at + key.length;
    if (scopes.length > 40) break;
  }

  for (const slice of scopes) {
    const simple = slice.match(/"simpleText":"([^"]+)"/);
    if (simple && unit.test(simple[1]!)) return simple[1]!;

    // runs: [{text:"74"},{text:" videos"}] → join the text values.
    const runs = slice.match(/"runs":\[((?:\{"text":"[^"]*"\},?)+)\]/);
    if (runs) {
      const parts = [...runs[1]!.matchAll(/"text":"([^"]*)"/g)].map((m) => m[1] ?? '');
      const joined = parts.join('').trim();
      if (joined && unit.test(joined)) return joined;
    }

    const accessible = slice.match(/"label":"([^"]+)"/);
    if (accessible && unit.test(accessible[1]!)) return accessible[1]!;
  }
  return null;
}

function firstString(html: string, pattern: RegExp): string | null {
  const m = html.match(pattern);
  return m ? m[1] ?? null : null;
}

export async function stalkYoutube(input: string, signal?: AbortSignal): Promise<YoutubeStalkResponse> {
  const key = input.trim().toLowerCase();
  const cached = cache.get(key);
  if (cached) return cached;

  const parsed = normaliseInput(input);
  const url = channelUrl(parsed.kind, parsed.value);

  const res = await fetch(url, {
    headers: {
      // Without a browser-ish UA YouTube serves a consent interstitial.
      'user-agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'accept-language': 'en-US,en;q=0.9,id;q=0.8',
    },
    redirect: 'follow',
    signal: signal ?? AbortSignal.timeout(20_000),
  }).catch((err: Error) => {
    throw Internal(`youtube: ${err.message}`);
  });

  if (res.status === 404) {
    throw new AppError(
      404,
      'YOUTUBE_CHANNEL_NOT_FOUND',
      `YouTube channel "${input}" not found`,
      undefined,
      `Channel YouTube "${input}" tidak ditemukan.`,
    );
  }
  if (!res.ok) {
    throw new AppError(
      502,
      'YOUTUBE_STALK_FAILED',
      `YouTube returned ${res.status}`,
      undefined,
      'YouTube tidak bisa diakses sekarang. Coba lagi nanti.',
    );
  }

  const html = await res.text();

  // Channel header block holds title, avatar, banner and the stat lines.
  const header = sliceJsonProperty(html, 'pageHeaderRenderer') ?? html;
  const metadata = sliceJsonProperty(html, 'channelMetadataRenderer') ?? html;

  const title =
    firstString(metadata, /"title":"((?:[^"\\]|\\.)*)"/) ??
    firstString(header, /"title":"((?:[^"\\]|\\.)*)"/);

  if (!title) {
    throw new AppError(
      404,
      'YOUTUBE_CHANNEL_NOT_FOUND',
      `Could not read a channel page for "${input}"`,
      undefined,
      `Channel YouTube "${input}" tidak ditemukan.`,
    );
  }

  // Each stat block uses a different shape on the same page:
  //   subscriberCountText → accessibilityData.label  ("73.8 thousand subscribers")
  //   viewCountText       → simpleText               ("25,358,792 views")
  //   videoCountText      → runs[].text              ("74" + " videos")
  const subText = statText(html, 'subscriberCountText');
  // Sidebar recommendations repeat videoCountText for other channels, so take
  // the largest value — the channel's own total.
  const videoText = statTextMax(html, 'videoCountText');
  const viewText = statText(html, 'viewCountText');

  const channelId =
    firstString(metadata, /"externalId":"(UC[\w-]+)"/) ?? firstString(html, /"channelId":"(UC[\w-]+)"/) ?? '';
  const handle = firstString(metadata, /"vanityChannelUrl":"https:\/\/www\.youtube\.com\/@([^"]+)"/);
  const description = firstString(metadata, /"description":"((?:[^"\\]|\\.)*)"/) ?? '';
  const avatar = firstString(metadata, /"avatar":\{"thumbnails":\[\{"url":"([^"]+)"/);
  const banner = firstString(html, /"banner":\{"imageBannerViewModel":\{"image":\{"sources":\[\{"url":"([^"]+)"/);
  const joined = firstString(html, /Joined ([A-Z][a-z]{2} \d{1,2}, \d{4})/);
  const country = firstString(html, /"country":"([A-Z][A-Za-z ]+)"/);
  const isVerified = /"BADGE_STYLE_TYPE_VERIFIED"/.test(header) || /"BADGE_STYLE_TYPE_VERIFIED"/.test(html);

  // Only links the channel actually publishes in its About box: skip YouTube's
  // own assets and the sign-in redirects it embeds everywhere.
  const links = [
    ...html.matchAll(
      /"url":"(https?:\/\/(?!www\.youtube\.com|youtu\.be|i\.ytimg|yt3|rr\d|redirector|accounts\.google\.com|www\.gstatic\.com)[^"]+)"/g,
    ),
  ]
    .map((m) => m[1]!)
    .filter((u) => !u.includes('googlevideo') && !u.includes('ServiceLogin'))
    .filter((u, i, arr) => arr.indexOf(u) === i)
    .slice(0, 5);

  const result: YoutubeStalkResponse = {
    channelId,
    handle: handle ?? (parsed.kind === 'handle' ? parsed.value : null),
    title: title.replace(/\\u0026/g, '&').replace(/\\"/g, '"'),
    description: description.replace(/\\n/g, '\n').replace(/\\u0026/g, '&').replace(/\\"/g, '"'),
    profileUrl: handle ? `https://www.youtube.com/@${handle}` : url,
    avatarUrl: avatar ?? null,
    bannerUrl: banner ?? null,
    subscribers: parseCompactNumber(subText),
    subscribersText: subText,
    videos: parseCompactNumber(videoText),
    views: parseCompactNumber(viewText),
    viewsText: viewText,
    isVerified,
    joinedAt: joined ?? null,
    country: country ?? null,
    links,
  };

  cache.set(key, result);
  return result;
}
