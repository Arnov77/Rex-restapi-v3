/**
 * TikTok downloader service.
 *
 * Media comes from cobalt first (a self-hosted instance via COBALT_API_URL —
 * cobalt already handles TikTok's endpoint changes, and tikwm started
 * answering 403 from datacenter IPs). tikwm.com stays as the fallback.
 *
 * Metadata (title/author/thumbnail/duration) comes from Apify's
 * `clockworks/tiktok-video-scraper`, which only returns data if
 * APIFY_API_TOKEN is set; without it the response carries generic metadata.
 * The lookup runs next to the media fetch and never fails the download.
 */

import { LruCache } from '@shared/utils/lruCache.js';
import { loadEnv } from '../../../config/env.js';

export interface TiktokResult {
  title: string;
  author: { name: string; username: string };
  thumbnail: string | null;
  duration: number | null;
  media: Array<{ type: 'video' | 'audio' | 'image'; url: string; quality?: string }>;
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const APIFY_ACTOR = 'clockworks~tiktok-video-scraper';

type TiktokMeta = Pick<TiktokResult, 'title' | 'author' | 'thumbnail' | 'duration'>;

// Same video is often retried (a failed proxy download, a user refreshing),
// and every Apify run costs money, so remember the metadata.
const metaCache = new LruCache<string, Partial<TiktokMeta>>({ max: 500, ttlMs: 15 * 60 * 1000 });

/**
 * Best-effort metadata from Apify (cobalt returns media only). Returns only
 * the fields the actor actually provided, so `{ ...media, ...meta }` merges.
 */
async function fetchApifyMeta(url: string, signal?: AbortSignal): Promise<Partial<TiktokMeta>> {
  const token = loadEnv().APIFY_API_TOKEN;
  if (!token) return {};

  const cached = metaCache.get(url);
  if (cached) return cached;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  const mergedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;

  try {
    const res = await fetch(
      `https://api.apify.com/v2/acts/${APIFY_ACTOR}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          postURLs: [url],
          scrapeRelatedVideos: false,
          shouldDownloadVideos: false,
          shouldDownloadCovers: false,
          shouldDownloadSlideshowImages: false,
          downloadSubtitlesOptions: 'NEVER_DOWNLOAD_SUBTITLES',
        }),
        signal: mergedSignal,
      },
    );
    if (!res.ok) return {};

    const items = (await res.json()) as any[];
    const item = Array.isArray(items) ? items[0] : null;
    if (!item) return {};

    const meta: Partial<TiktokMeta> = {};
    const title = (item.text || '').replace(/[\r\n]+/g, ' ').trim();
    if (title) meta.title = title;
    if (item.authorMeta?.nickName || item.authorMeta?.name) {
      meta.author = { name: item.authorMeta.nickName || '', username: item.authorMeta.name || '' };
    }
    const thumbnail = item.videoMeta?.coverUrl || item.authorMeta?.avatar;
    if (thumbnail) meta.thumbnail = thumbnail;
    if (typeof item.videoMeta?.duration === 'number') meta.duration = item.videoMeta.duration;

    metaCache.set(url, meta);
    return meta;
  } catch {
    return {};
  } finally {
    clearTimeout(timeout);
  }
}

/** cobalt's filename carries the uploader: `tiktok_<user>_<videoid>.mp4`. */
function usernameFromFilename(filename: string | undefined): string {
  return /^tiktok_([^_]+)_/.exec(filename || '')?.[1] ?? '';
}

/**
 * Primary method: cobalt (self-hosted). Returns direct media URLs: a single
 * tunnel/redirect for videos, a `picker` list for photo slideshows.
 */
async function fetchViaCobalt(url: string, signal?: AbortSignal): Promise<TiktokResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  const mergedSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;

  try {
    const env = loadEnv();
    const res = await fetch(env.COBALT_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ url }),
      signal: mergedSignal,
    });

    // cobalt returns its error code in a JSON body even on 400.
    const raw = await res.text().catch(() => '');
    let json: any = {};
    try {
      json = raw ? JSON.parse(raw) : {};
    } catch {
      /* non-JSON error page */
    }

    if (!res.ok || json.status === 'error') {
      throw new Error(`cobalt ${res.status}: ${json?.error?.code || raw.slice(0, 120) || 'error'}`);
    }

    const media: TiktokResult['media'] = [];
    if (json.status === 'picker' && Array.isArray(json.picker)) {
      for (const item of json.picker) {
        if (!item?.url) continue;
        media.push({ type: item.type === 'video' ? 'video' : 'image', url: item.url });
      }
    } else if (json.url) {
      media.push({ type: 'video', url: json.url, quality: 'hd' });
    }

    if (media.length === 0) throw new Error('cobalt: no media returned');

    return {
      title: media.some((m) => m.type === 'image') ? 'TikTok Slideshow' : 'TikTok Video',
      author: { name: '', username: usernameFromFilename(json.filename) },
      thumbnail: null,
      duration: null,
      media,
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Fallback: tikwm.com API (community mirror). Returns video URL without
 * watermark + audio + metadata.
 */
async function fetchViaTikwm(url: string, signal?: AbortSignal): Promise<TiktokResult> {
  const res = await fetch('https://www.tikwm.com/api/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA },
    body: `url=${encodeURIComponent(url)}&count=12&cursor=0&web=1&hd=1`,
    signal,
  });

  if (!res.ok) throw new Error(`tikwm returned ${res.status}`);
  const json = (await res.json()) as any;

  if (json.code !== 0 || !json.data) {
    throw new Error(json.msg || 'tikwm: no data returned');
  }

  const d = json.data;

  // Handle image slideshow posts
  if (d.images && d.images.length > 0) {
    return {
      title: (d.title || 'TikTok Slideshow').replace(/[\r\n]+/g, ' ').trim(),
      author: { name: d.author?.nickname || '', username: d.author?.unique_id || '' },
      thumbnail: d.cover ? `https://www.tikwm.com${d.cover}` : null,
      duration: null,
      media: [
        ...d.images.map((img: string) => ({
          type: 'image' as const,
          url: img.startsWith('http') ? img : `https://www.tikwm.com${img}`,
        })),
        ...(d.music ? [{ type: 'audio' as const, url: d.music_info?.play || d.music }] : []),
      ],
    };
  }

  // Video post
  const hdUrl = d.hdplay || d.play;
  const sdUrl = d.play || d.wmplay;

  const media: TiktokResult['media'] = [];
  if (hdUrl) media.push({ type: 'video', url: hdUrl.startsWith('http') ? hdUrl : `https://www.tikwm.com${hdUrl}`, quality: 'hd' });
  if (sdUrl && sdUrl !== hdUrl) media.push({ type: 'video', url: sdUrl.startsWith('http') ? sdUrl : `https://www.tikwm.com${sdUrl}`, quality: 'sd' });
  if (d.music) media.push({ type: 'audio', url: d.music_info?.play || d.music, quality: undefined });

  return {
    title: (d.title || 'TikTok Video').replace(/[\r\n]+/g, ' ').trim(),
    author: { name: d.author?.nickname || '', username: d.author?.unique_id || '' },
    thumbnail: d.cover ? (d.cover.startsWith('http') ? d.cover : `https://www.tikwm.com${d.cover}`) : null,
    duration: d.duration || null,
    media,
  };
}

/**
 * Download TikTok video/slideshow metadata + direct URLs.
 */
export async function downloadTiktok(url: string, signal?: AbortSignal): Promise<TiktokResult> {
  // Start the paid metadata lookup next to the media fetch: the common
  // failure (tikwm/cobalt blocked) is exactly when Apify still has data.
  const metaPromise = fetchApifyMeta(url, signal);
  const errors: string[] = [];

  let base: TiktokResult | null = null;
  try {
    base = await fetchViaCobalt(url, signal);
  } catch (err: any) {
    errors.push(`cobalt: ${err.message}`);
  }

  if (!base) {
    try {
      base = await fetchViaTikwm(url, signal);
    } catch (err: any) {
      errors.push(`tikwm: ${err.message}`);
    }
  }

  if (!base) throw new Error(`TikTok download failed (${errors.join('; ')})`);

  return { ...base, ...(await metaPromise) };
}
