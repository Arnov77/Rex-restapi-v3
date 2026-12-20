import { AppError } from '@shared/errors.js';
import { LruCache } from '@shared/utils/lruCache.js';
import { apifyRunSync, translateApifyError } from '@shared/utils/apify.js';
import type { PresetFinderQuery, PresetLink, PresetFinderResponse } from './presetFinder.schemas.js';

const COMMENTS_ACTOR = 'clockworks~tiktok-comments-scraper';
const VIDEO_ACTOR = 'clockworks~tiktok-video-scraper';

const cache = new LruCache<string, PresetFinderResponse>({ max: 200, ttlMs: 6 * 60 * 60 * 1000 });

interface RawComment {
  text?: string;
  uniqueId?: string;
  diggCount?: number;
  pinnedByAuthor?: boolean;
  createTime?: number;
}

/**
 * Link patterns preset creators actually paste in comments.
 *
 * Alight Motion share links look like
 *   alightcreative.com/am/share/u/<user>/p/<slug>-<hash>
 * and Google Drive as /file/d/<id>/view, /open?id=<id>, or /drive/folders/<id>.
 * Trailing punctuation is trimmed because people end sentences with "." or ")".
 */
const LINK_PATTERNS: Array<{ type: string; re: RegExp; idGroup?: number }> = [
  { type: 'alight', re: /https?:\/\/(?:www\.)?alightcreative\.com\/am\/share\/u\/[^\s/]+\/p\/([A-Za-z0-9_-]+)/i, idGroup: 1 },
  { type: 'alight', re: /https?:\/\/(?:www\.)?alightcreative\.com\/[^\s]*?(?:p|preset)\/([A-Za-z0-9_-]+)/i, idGroup: 1 },
  { type: 'drive', re: /https?:\/\/(?:drive|docs)\.google\.com\/file\/d\/([A-Za-z0-9_-]{10,})/i, idGroup: 1 },
  { type: 'drive', re: /https?:\/\/(?:drive|docs)\.google\.com\/open\?id=([A-Za-z0-9_-]{10,})/i, idGroup: 1 },
  { type: 'drive', re: /https?:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]{10,})/i, idGroup: 1 },
  { type: 'youtube', re: /https?:\/\/(?:www\.)?youtu\.be\/([A-Za-z0-9_-]{11})/i, idGroup: 1 },
  { type: 'youtube', re: /https?:\/\/(?:www\.)?youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})/i, idGroup: 1 },
  // Anything else with a scheme; kept so "part 2" style links are not lost.
  { type: 'other', re: /https?:\/\/[^\s<>"']+/i },
];

const TRAILING = /[.,;:!?)\]}'"]+$/;

/** Shorten comment text for display without losing the link itself. */
function excerpt(text: string, limit = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit - 1)}…`;
}

function extractFrom(text: string, comment: RawComment): PresetLink[] {
  const found: PresetLink[] = [];
  const claimed = new Set<string>();

  // Specific patterns first, generic last. A Drive link matched by its own
  // rule must not also show up as type 'other' — dedupe by the matched span,
  // not just by URL, so the trailing '/view' variant collapses into the file.
  for (const { type, re, idGroup } of LINK_PATTERNS) {
    for (const match of text.matchAll(new RegExp(re, 'gi'))) {
      // Trim sentence punctuation and trailing emoji, which people glue to
      // links without a space ("…/ZSxTF9Y6c/💝").
      const raw = match[0]
        .replace(TRAILING, '')
        .replace(/[^\x20-\x7E]+$/u, '');
      const span = `${match.index}:${match[0].length}`;
      if (claimed.has(span)) continue;

      // A generic rule must not re-report a URL a specific rule already took
      // (…/file/d/<id> vs …/file/d/<id>/view?usp=sharing).
      if (type === 'other' && found.some((f) => raw.startsWith(f.url) || f.url.startsWith(raw))) {
        claimed.add(span);
        continue;
      }

      const id = idGroup ? (match[idGroup] ?? null) : null;
      // Same id already recorded under a more specific rule → skip.
      if (id && found.some((f) => f.id === id)) {
        claimed.add(span);
        continue;
      }

      claimed.add(span);
      found.push({
        type,
        url: raw,
        id,
        from: excerpt(text),
        author: comment.uniqueId ? `@${comment.uniqueId}` : null,
        likes: comment.diggCount ?? 0,
        pinned: !!comment.pinnedByAuthor,
      });
    }
  }
  return found;
}

/** vt.tiktok.com and other shorteners need resolving to a canonical video URL. */
async function resolveVideoUrl(url: string, signal?: AbortSignal): Promise<string> {
  if (/tiktok\.com\/@[^/]+\/video\/\d+/i.test(url)) return url;
  try {
    const res = await fetch(url, { redirect: 'follow', signal });
    return res.url || url;
  } catch {
    return url;
  }
}

export async function findPresets(
  query: PresetFinderQuery,
  signal?: AbortSignal,
): Promise<PresetFinderResponse> {
  const key = `${query.url}|${query.maxComments}|${query.includeReplies}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const videoUrl = await resolveVideoUrl(query.url, signal);

  let comments: RawComment[];
  let caption: string | null = null;
  let author: string | null = null;

  try {
    comments = await apifyRunSync<RawComment>(
      COMMENTS_ACTOR,
      {
        postURLs: [videoUrl],
        maxItems: query.maxComments,
        includeReplies: query.includeReplies,
      },
      { signal, timeoutMs: 180_000 },
    );
  } catch (err) {
    throw translateApifyError(err, 'PRESET');
  }

  // Caption is context only — the video lookup is cheap and already cached by
  // the downloader's actor, but a failure here must not fail the request.
  try {
    const videos = await apifyRunSync<{ text?: string; authorMeta?: { name?: string } }>(
      VIDEO_ACTOR,
      { postURLs: [videoUrl], shouldDownloadVideos: false, shouldDownloadCovers: false },
      { signal, timeoutMs: 90_000 },
    );
    caption = videos[0]?.text?.trim() || null;
    author = videos[0]?.authorMeta?.name ? `@${videos[0]!.authorMeta!.name}` : null;
  } catch {
    // ignored on purpose
  }

  if (!comments.length) {
    throw new AppError(
      404,
      'PRESET_NO_COMMENTS',
      `No comments could be read for ${videoUrl}`,
      undefined,
      'Video itu tidak punya komentar publik, atau komentarnya ditutup.',
    );
  }

  const presets: PresetLink[] = [];
  const others: PresetLink[] = [];
  const seen = new Set<string>();

  for (const comment of comments) {
    if (!comment.text) continue;
    for (const link of extractFrom(comment.text, comment)) {
      if (seen.has(link.url)) continue;
      seen.add(link.url);
      if (link.type === 'alight' || link.type === 'drive') presets.push(link);
      else others.push(link);
    }
  }

  // Pinned and most-liked first: creators pin the working link.
  const rank = (a: PresetLink, b: PresetLink) =>
    Number(b.pinned) - Number(a.pinned) || b.likes - a.likes;
  presets.sort(rank);
  others.sort(rank);

  const result: PresetFinderResponse = {
    videoUrl,
    caption,
    author,
    commentsRead: comments.length,
    presets,
    others,
  };

  cache.set(key, result);
  return result;
}
