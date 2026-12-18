/**
 * Music recognition via Shazam (Apify actor `omkar-cloud/shazam-song-recognition`).
 *
 * Why this actor: it returns the full Apple Music catalogue record (ISRC,
 * label, composers, artwork, preview) rather than title+artist, it is billed
 * per successful match only, and it runs on the Apify credit the project
 * already pays for — no card needed, unlike AudD's Stripe billing.
 *
 * The actor takes a public file URL, so an uploaded buffer is written to a
 * short-lived temporary file served over the app's own static route.
 */

import { AppError, Internal } from '@shared/errors.js';
import { LruCache } from '@shared/utils/lruCache.js';
import { assertPublicUrl } from '@shared/utils/ssrfGuard.js';
import { resolveShareUrl } from '@shared/utils/shareUrl.js';
import { apifyRunSync, translateApifyError } from '@shared/utils/apify.js';
import type { MusicMatch } from './music.schemas.js';

const ACTOR = 'omkar-cloud~shazam-song-recognition';

/** Matches are stable — the same recording identifies the same way forever. */
const cache = new LruCache<string, MusicMatch>({ max: 300, ttlMs: 24 * 60 * 60 * 1000 });

interface RawGuess {
  title?: string;
  artist_name?: string;
  album_name?: string;
  genre?: string;
  release_date?: string;
  duration_seconds?: number;
  isrc?: string;
  record_label?: string;
  composers?: string;
  has_lyrics?: boolean;
  cover_art_url?: string;
  cover_art_large_url?: string;
  cover_art_color_primary?: string;
  artist_image_url?: string;
  match_start_in_file_seconds?: number;
  shazam_url?: string;
  link?: string;
  apple_music_url?: string;
  preview_url?: string;
  offset?: number;
}

function normalise(raw: RawGuess): MusicMatch {
  return {
    title: raw.title ?? '',
    artist: raw.artist_name ?? '',
    album: raw.album_name ?? null,
    genre: raw.genre ?? null,
    releaseDate: raw.release_date ?? null,
    durationSeconds: typeof raw.duration_seconds === 'number' ? raw.duration_seconds : null,
    isrc: raw.isrc ?? null,
    label: raw.record_label ?? null,
    composers: raw.composers ?? null,
    hasLyrics: Boolean(raw.has_lyrics),
    artwork: raw.cover_art_large_url ?? raw.cover_art_url ?? null,
    artworkSmall: raw.cover_art_url ?? null,
    dominantColor: raw.cover_art_color_primary ?? null,
    artistImage: raw.artist_image_url ?? null,
    shazamUrl: raw.shazam_url ?? raw.link ?? null,
    appleMusicUrl: raw.apple_music_url ?? null,
    previewUrl: raw.preview_url ?? null,
    offsetSeconds:
      typeof raw.match_start_in_file_seconds === 'number' ? raw.match_start_in_file_seconds : null,
  };
}


/**
 * Identify the song in an audio file.
 *
 * `url` must be reachable from Apify's servers (public), so it is SSRF-checked
 * before we forward it.
 */
export async function recognize(rawUrl: string, signal?: AbortSignal): Promise<MusicMatch> {
  await assertPublicUrl(rawUrl);

  // File hosts (tmpfiles and friends) hand out viewer pages, not the file.
  // Apify downloads whatever is at this URL, so it must be the audio itself.
  const url = await resolveShareUrl(rawUrl, signal);

  const cached = cache.get(url);
  if (cached) return cached;

  let rows: RawGuess[];
  try {
    rows = await apifyRunSync<RawGuess>(ACTOR, { audioUrls: [url] }, { signal, timeoutMs: 120_000 });
  } catch (err) {
    throw translateApifyError(err, 'MUSIC');
  }
  const first = Array.isArray(rows) ? rows.find((r) => r && r.title) : undefined;

  if (!first) {
    // The actor bills nothing for a miss, so this is an honest 404.
    throw new AppError(404, 'MUSIC_NOT_RECOGNIZED', 'Shazam could not identify this audio clip');
  }

  const match = normalise(first);
  cache.set(url, match);
  return match;
}

export const musicService = { recognize, cache };
