/**
 * yt-dlp source for TikTok.
 *
 * The Apify scraper was the only source, and it reports `POST_NOT_FOUND_OR_PRIVATE`
 * whenever TikTok serves its "Please wait" bot wall to Apify's datacenter IPs —
 * which is most of the time. The video is fine; the actor just cannot see it.
 *
 * yt-dlp reaches the same post through the session cookies already used for
 * YouTube, and returns more: view/like/comment counts, upload date, the
 * original sound name, and every quality tier.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface YtdlpTiktokFormat {
  format_id: string;
  ext?: string;
  url?: string;
  vcodec?: string;
  acodec?: string;
  width?: number;
  height?: number;
  tbr?: number;
  filesize?: number;
}

export interface YtdlpTiktokInfo {
  id?: string;
  title?: string;
  description?: string;
  uploader?: string;
  uploader_id?: string;
  channel?: string;
  thumbnail?: string;
  duration?: number;
  timestamp?: number;
  upload_date?: string;
  view_count?: number;
  like_count?: number;
  comment_count?: number;
  repost_count?: number;
  track?: string;
  artist?: string;
  width?: number;
  height?: number;
  formats?: YtdlpTiktokFormat[];
  entries?: YtdlpTiktokInfo[];
}

export interface ResolvedTiktok {
  info: YtdlpTiktokInfo;
  /** Best progressive mp4 (video+audio already muxed), if any. */
  videoUrl: string | null;
  videoQuality: string | null;
  /** The post is a photo carousel rather than a video. */
  isSlideshow: boolean;
  images: string[];
}

const UA_ARGS = ['--user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'];

function rank(format: YtdlpTiktokFormat): number {
  return (format.height ?? 0) * 1000 + (format.tbr ?? 0);
}

/**
 * Extract a TikTok post's metadata and direct media URLs.
 *
 * Returns null when yt-dlp itself fails (cookie expired, post genuinely gone),
 * so the caller can fall back to the Apify scraper.
 */
export async function resolveTiktokWithYtdlp(
  url: string,
  cookiesPath: string | null,
  signal?: AbortSignal,
): Promise<ResolvedTiktok | null> {
  const args = [
    '--no-warnings',
    '--ignore-config',
    '-J',
    '--no-playlist',
    ...UA_ARGS,
    ...(cookiesPath ? ['--cookies', cookiesPath] : []),
    url,
  ];

  // TikTok answers 403 to its own page on a coin flip; the same URL succeeds
  // seconds later. Three attempts turns a coin flip into a near certainty at a
  // few seconds' cost, which is cheaper than falling back to the scraper.
  let stdout: string | null = null;
  for (let attempt = 0; attempt < 3 && !stdout; attempt += 1) {
    try {
      ({ stdout } = await execFileAsync('yt-dlp', args, {
        timeout: 60_000,
        maxBuffer: 30 * 1024 * 1024,
        signal,
      }));
    } catch {
      if (attempt < 2) await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  if (!stdout) return null;

  let info: YtdlpTiktokInfo;
  try {
    info = JSON.parse(stdout) as YtdlpTiktokInfo;
  } catch {
    return null;
  }

  const formats = info.formats ?? [];
  const images = formats
    .filter((f) => /^(jpe?g|png|webp)$/i.test(f.ext ?? ''))
    .map((f) => f.url)
    .filter((u): u is string => !!u);

  // A carousel has image formats and no video: TikTok lists each photo as a
  // separate entry, and the merged entry carries only images.
  const isSlideshow = images.length > 0 && !formats.some((f) => f.vcodec && f.vcodec !== 'none');

  // Prefer a muxed mp4 (yt-dlp returns a `download` format for TikTok) over
  // video-only tiers, which would play without sound.
  const muxed = formats
    .filter((f) => f.url && f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none')
    .sort((a, b) => rank(b) - rank(a));

  const best = muxed[0] ?? null;

  return {
    info,
    videoUrl: best?.url ?? null,
    videoQuality: best?.height ? `${best.height}p` : null,
    isSlideshow,
    images,
  };
}
