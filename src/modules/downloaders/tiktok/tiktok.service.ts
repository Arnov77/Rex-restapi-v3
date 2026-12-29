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

import { apifyRunSync } from '@shared/utils/apify.js';
import { LruCache } from '@shared/utils/lruCache.js';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { AppError } from '@shared/errors.js';
import { assertPublicUrl } from '@shared/utils/ssrfGuard.js';
import { getCookiesPath } from '../youtube/ytdlp.js';
import { resolveTiktokWithYtdlp, downloadTiktokFileWithYtdlp } from './tiktok.ytdlp.js';
import { loadEnv } from '../../../config/env.js';

const TEMP_DIR = resolve(process.cwd(), '.tiktok-temp');
if (!existsSync(TEMP_DIR)) mkdirSync(TEMP_DIR, { recursive: true });

/** yt-dlp writes here; the route serves it and the proxy forwards to clients. */
export function getTiktokTempDir(): string {
  return TEMP_DIR;
}

/** Sweep leftovers from requests that never completed. */
function sweepTiktokTemp(): void {
  try {
    const now = Date.now();
    for (const name of readdirSync(TEMP_DIR)) {
      const path = join(TEMP_DIR, name);
      try {
        if (now - statSync(path).mtimeMs > 30 * 60 * 1000) unlinkSync(path);
      } catch {
        /* already gone */
      }
    }
  } catch {
    /* directory missing — nothing to clean */
  }
}

export interface TiktokResult {
  title: string;
  author: { name: string; username: string };
  thumbnail: string | null;
  duration: number | null;
  media: Array<{ type: 'video' | 'audio' | 'image'; url: string; quality?: string }>;
  /** Engagement figures — only yt-dlp provides these. */
  id?: string | null;
  description?: string | null;
  uploadDate?: string | null;
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  music?: string | null;
  width?: number | null;
  height?: number | null;
  /**
   * Set when the video must be transferred by yt-dlp rather than fetched from
   * its URL: TikTok signs CDN URLs to the requesting TLS fingerprint, so a
   * plain fetch from Node gets 403.
   */
  needsYtdlp?: boolean;
}

const APIFY_ACTOR = 'clockworks~tiktok-scraper';

type TiktokMeta = Pick<TiktokResult, 'title' | 'author' | 'thumbnail' | 'duration'>;

interface ApifyLookup {
  meta: Partial<TiktokMeta>;
  /** Video URL from the Apify key-value store, or null for slideshows. */
  mediaUrl: string | null;
  /** Slideshow/photo URLs, in post order. Empty for video posts. */
  images: string[];
  isSlideshow: boolean;
  /**
   * The actor said the post is gone (`POST_NOT_FOUND_OR_PRIVATE`). Note this
   * is also what it says when TikTok merely walls its IP, so it is a hint, not
   * proof — the caller only trusts it after yt-dlp has failed too.
   */
  notFound?: boolean;
  errorCode?: string;
}

const lookupCache = new LruCache<string, ApifyLookup>({ max: 500, ttlMs: 15 * 60 * 1000 });

const EMPTY_LOOKUP: ApifyLookup = { meta: {}, mediaUrl: null, images: [], isSlideshow: false };

const NOT_FOUND_LOOKUP: ApifyLookup = {
  meta: {},
  mediaUrl: null,
  images: [],
  isSlideshow: false,
  notFound: true,
};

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

async function runApifyLookup(url: string, _token: string, signal?: AbortSignal): Promise<ApifyLookup> {
  // token is kept for call-site compatibility; the shared runner owns rotation.
  let items: any[];
  try {
    items = await apifyRunSync<any>(
      APIFY_ACTOR,
      {
        postURLs: [url],
        scrapeRelatedVideos: false,
        // Add-on charged per video, and the only thing that fills
        // videoMeta.downloadAddr.
        shouldDownloadVideos: true,
        shouldDownloadCovers: false,
        shouldDownloadSlideshowImages: false,
        downloadSubtitlesOptions: 'NEVER_DOWNLOAD_SUBTITLES',
      },
      {
        // The actor downloads the video when shouldDownloadVideos is on,
        // which is what makes it return videoMeta.downloadAddr.
        signal,
        timeoutMs: 60_000,
      },
    );
  } catch {
    return EMPTY_LOOKUP;
  }

    const item = Array.isArray(items) ? items[0] : null;
    if (!item) return EMPTY_LOOKUP;

    if (item.errorCode) {
      return { ...NOT_FOUND_LOOKUP, errorCode: item.errorCode };
    }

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
/**
 * TikTok download: yt-dlp first, Apify as the fallback.
 *
 * Apify's scrapers run from datacenter IPs that TikTok walls behind a "Please
 * wait" challenge, and every walled response is reported as
 * POST_NOT_FOUND_OR_PRIVATE — so live videos look deleted. yt-dlp reads the
 * post with the session cookies and also returns engagement counts, the
 * upload date and the original sound, none of which the actor gives us.
 */
export async function downloadTiktok(url: string, signal?: AbortSignal): Promise<TiktokResult> {
  const fromYtdlp = await resolveTiktokWithYtdlp(url, getCookiesPath(), signal).catch(() => null);

  if (fromYtdlp && (fromYtdlp.videoUrl || fromYtdlp.images.length)) {
    const info = fromYtdlp.info;

    const media: TiktokResult['media'] = fromYtdlp.isSlideshow
      ? fromYtdlp.images.map((imageUrl) => ({ type: 'image' as const, url: imageUrl }))
      : [{ type: 'video' as const, url: fromYtdlp.videoUrl!, ...(fromYtdlp.videoQuality ? { quality: fromYtdlp.videoQuality } : {}) }];

    return {
      title: info.title || info.description || 'TikTok Video',
      author: {
        name: info.channel || info.uploader || '',
        username: info.uploader || '',
      },
      thumbnail: info.thumbnail ?? null,
      duration: typeof info.duration === 'number' ? Math.round(info.duration) : null,
      media,
      ...(fromYtdlp.isSlideshow ? {} : { needsYtdlp: true }),
      id: info.id ?? null,
      description: info.description ?? null,
      uploadDate: info.upload_date ?? null,
      views: info.view_count ?? null,
      likes: info.like_count ?? null,
      comments: info.comment_count ?? null,
      shares: info.repost_count ?? null,
      music: info.track ?? null,
      width: info.width ?? null,
      height: info.height ?? null,
    };
  }

  // Fallback: the Apify scraper.
  if (!loadEnv().APIFY_API_TOKEN) {
    throw new AppError(
      404,
      'TIKTOK_NOT_FOUND',
      'yt-dlp could not read this post and APIFY_API_TOKEN is not set for the fallback.',
      undefined,
      'Video TikTok itu tidak bisa diambil. Kemungkinan sudah dihapus, atau akunnya privat.',
    );
  }

  let lookup: ApifyLookup;
  try {
    lookup = await fetchApifyLookup(url, signal);
  } catch (err) {
    // yt-dlp saw a WAF wall (403) and Apify failed too, so we genuinely cannot
    // tell whether the post exists. Say that instead of blaming the video.
    throw new AppError(
      503,
      'TIKTOK_UNAVAILABLE',
      `Both sources failed: ${(err as Error).message.slice(0, 200)}`,
      undefined,
      'TikTok sedang menolak permintaan dari server. Coba lagi beberapa saat lagi.',
    );
  }

  if (lookup.notFound) {
    // The actor knows the post is gone — say so plainly instead of 502, which
    // Cloudflare replaces with its own error page.
    throw new AppError(
      404,
      'TIKTOK_NOT_FOUND',
      `TikTok post not found: ${lookup.errorCode ?? 'unknown'}`,
      undefined,
      'Video TikTok itu tidak ditemukan — kemungkinan sudah dihapus atau akunnya privat.',
    );
  }

  const media: TiktokResult['media'] = lookup.isSlideshow
    ? lookup.images.map((imageUrl) => ({ type: 'image', url: imageUrl }))
    : lookup.mediaUrl
      ? [{ type: 'video', url: lookup.mediaUrl, quality: 'hd' }]
      : [];

  if (!media.length) {
    throw new AppError(
      502,
      'TIKTOK_DOWNLOAD_FAILED',
      'Apify returned no media for this post.',
      undefined,
      'Video TikTok itu tidak bisa diunduh sekarang. Coba lagi sebentar lagi.',
    );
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

/**
 * Fetch a TikTok video for streaming.
 *
 * When the metadata came from yt-dlp the CDN URL cannot simply be fetched, so
 * yt-dlp downloads the file and we stream it from disk. Only the Apify path
 * yields directly fetchable URLs.
 */
export async function openTiktokFile(
  url: string,
  needsYtdlp: boolean,
  signal?: AbortSignal,
): Promise<{ filePath: string; cleanup: () => void } | Response> {
  if (!needsYtdlp) return openTiktokMedia(url, signal);

  sweepTiktokTemp();
  const id = randomBytes(8).toString('hex');
  const outPath = join(TEMP_DIR, `${id}.mp4`);

  const ok = await downloadTiktokFileWithYtdlp(url, outPath, getCookiesPath(), signal);
  if (!ok) {
    throw new AppError(
      502,
      'TIKTOK_DOWNLOAD_FAILED',
      'yt-dlp could not transfer this video',
      undefined,
      'Video TikTok itu gagal diunduh dari server. Coba lagi sebentar lagi.',
    );
  }

  return { filePath: outPath, cleanup: () => { try { unlinkSync(outPath); } catch { /* gone */ } } };
}
