/**
 * TikTok downloader service.
 *
 * Cobalt's TikTok extraction is blocked from this server's IP
 * (cobalt returns error.api.fetch.fail) and tikwm answers 403 there, so
 * both only added ~1s of latency plus a misleading error before the real
 * source ran. Apify's `clockworks/tiktok-video-scraper` is the only source.
 *
 * The actor writes the video to an Apify key-value store, and that URL only
 * answers with APIFY_API_TOKEN. The proxy cannot send the token, so the file
 * is downloaded here and streamed from our own response instead of being
 * handed to the client as a link.
 *
 * Requires APIFY_API_TOKEN. Lookups are cached per URL for 15 minutes,
 * failures included, because every run is paid.
 */

import { LruCache } from '@shared/utils/lruCache.js';
import { AppError } from '@shared/errors.js';
import { assertPublicUrl } from '@shared/utils/ssrfGuard.js';
import { loadEnv } from '../../../config/env.js';

export interface TiktokResult {
  title: string;
  author: { name: string; username: string };
  thumbnail: string | null;
  duration: number | null;
  media: Array<{ type: 'video' | 'audio' | 'image'; url: string; quality?: string }>;
}

const APIFY_ACTOR = 'clockworks~tiktok-video-scraper';

type TiktokMeta = Pick<TiktokResult, 'title' | 'author' | 'thumbnail' | 'duration'>;

interface ApifyLookup {
  meta: Partial<TiktokMeta>;
  /** Video URL from the Apify key-value store, or null for slideshows. */
  mediaUrl: string | null;
  /** Slideshow/photo URLs, in post order. Empty for video posts. */
  images: string[];
  isSlideshow: boolean;
}

const lookupCache = new LruCache<string, ApifyLookup>({ max: 500, ttlMs: 15 * 60 * 1000 });

const EMPTY_LOOKUP: ApifyLookup = { meta: {}, mediaUrl: null, images: [], isSlideshow: false };

/** Pull http(s) URLs out of the actor's various media field shapes. */
function collectUrls(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const urls: string[] = [];
  for (const entry of value) {
    if (typeof entry === 'string' && /^https?:\/\//i.test(entry)) {
      urls.push(entry);
      continue;
    }
    if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      for (const key of ['downloadLink', 'tiktokLink', 'url', 'downloadAddr']) {
        const candidate = obj[key];
        if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate)) {
          urls.push(candidate);
          break;
        }
      }
    }
  }
  return [...new Set(urls)];
}

async function fetchApifyLookup(url: string, signal?: AbortSignal): Promise<ApifyLookup> {
  const token = loadEnv().APIFY_API_TOKEN;
  if (!token) return EMPTY_LOOKUP;

  const cached = lookupCache.get(url);
  if (cached) return cached;

  const lookup = await runApifyLookup(url, token, signal);
  lookupCache.set(url, lookup);
  return lookup;
}

async function runApifyLookup(url: string, token: string, signal?: AbortSignal): Promise<ApifyLookup> {
  const controller = new AbortController();
  // The actor downloads the video when shouldDownloadVideos is on, which is
  // what makes it return videoMeta.downloadAddr.
  const timeout = setTimeout(() => controller.abort(), 60_000);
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
          // Add-on charged per video, and the only thing that fills
          // videoMeta.downloadAddr.
          shouldDownloadVideos: true,
          shouldDownloadCovers: false,
          shouldDownloadSlideshowImages: false,
          downloadSubtitlesOptions: 'NEVER_DOWNLOAD_SUBTITLES',
        }),
        signal: mergedSignal,
      },
    );
    if (!res.ok) return EMPTY_LOOKUP;

    const items = (await res.json()) as any[];
    const item = Array.isArray(items) ? items[0] : null;
    if (!item) return EMPTY_LOOKUP;

    const meta: Partial<TiktokMeta> = {};
    const title = (item.text || '').replace(/[\r\n]+/g, ' ').trim();
    if (title) meta.title = title;
    if (item.authorMeta?.nickName || item.authorMeta?.name) {
      meta.author = { name: item.authorMeta.nickName || '', username: item.authorMeta.name || '' };
    }
    const thumbnail = item.videoMeta?.coverUrl || item.authorMeta?.avatar;
    if (thumbnail) meta.thumbnail = thumbnail;
    if (typeof item.videoMeta?.duration === 'number') meta.duration = item.videoMeta.duration;

    // The actor stores videos in an Apify key-value store. Photo/slideshow
    // posts have no downloadAddr; their images live in slideshowImageLinks
    // (and, when the download add-on is enabled, mediaUrls).
    const mediaUrls = collectUrls(item.mediaUrls);
    const slideshowUrls = collectUrls(item.slideshowImageLinks);
    const isSlideshow = item.isSlideshow === true || slideshowUrls.length > 0;
    const images = isSlideshow ? [...new Set([...slideshowUrls, ...mediaUrls])] : [];

    if (isSlideshow) {
      return { meta, mediaUrl: null, images, isSlideshow: true };
    }

    const downloadAddr: unknown = item.videoMeta?.downloadAddr;
    const mediaUrl = typeof downloadAddr === 'string' && downloadAddr.startsWith('https://api.apify.com/')
      ? downloadAddr
      : mediaUrls[0]?.startsWith('https://api.apify.com/')
        ? mediaUrls[0]
        : null;

    return { meta, mediaUrl, images: [], isSlideshow: false };
  } catch {
    return EMPTY_LOOKUP;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Open the video the actor stored, with our token. Caller-owned fetch: send
 * the result through `sendUpstream`, which re-checks the URL and streams.
 */
export async function openTiktokMedia(url: string, signal?: AbortSignal): Promise<Response> {
  const lookup = await fetchApifyLookup(url, signal);
  const mediaUrl = lookup.mediaUrl;
  if (!mediaUrl) {
    if (lookup.isSlideshow) {
      throw new AppError(
        400,
        'TIKTOK_SLIDESHOW',
        'This post is a slideshow/photo post. Use GET /api/downloader/tiktok and download data.media[].url.',
      );
    }
    throw new AppError(502, 'TIKTOK_DOWNLOAD_FAILED', 'Could not download this TikTok video. It may be private, deleted, or the scraper is out of credit.');
  }

  const safe = await assertPublicUrl(mediaUrl);
  const res = await fetch(safe, {
    headers: { Authorization: `Bearer ${loadEnv().APIFY_API_TOKEN}` },
    signal,
  });
  if (!res.ok) {
    throw new AppError(502, 'TIKTOK_DOWNLOAD_FAILED', `Apify storage returned ${res.status} for this video.`);
  }
  return res;
}

/**
 * Download TikTok video metadata + a direct URL, via Apify only.
 */
export async function downloadTiktok(url: string, signal?: AbortSignal): Promise<TiktokResult> {
  if (!loadEnv().APIFY_API_TOKEN) {
    throw new AppError(503, 'TIKTOK_NOT_CONFIGURED', 'TikTok downloads are unavailable: APIFY_API_TOKEN is not set.');
  }

  const lookup = await fetchApifyLookup(url, signal);
  const media: TiktokResult['media'] = lookup.isSlideshow
    ? lookup.images.map((imageUrl) => ({ type: 'image', url: imageUrl }))
    : lookup.mediaUrl
      ? [{ type: 'video', url: lookup.mediaUrl, quality: 'hd' }]
      : [];

  if (!media.length) {
    throw new AppError(502, 'TIKTOK_DOWNLOAD_FAILED', 'Could not download this TikTok post. It may be private, deleted, or the scraper is out of credit.');
  }

  return {
    title: lookup.isSlideshow ? 'TikTok Slideshow' : 'TikTok Video',
    author: { name: '', username: '' },
    thumbnail: null,
    duration: null,
    ...lookup.meta,
    media,
  };
}
