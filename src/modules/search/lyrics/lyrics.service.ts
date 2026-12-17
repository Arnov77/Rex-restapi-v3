import { AppError, Internal } from '@shared/errors.js';
import { LruCache } from '@shared/utils/lruCache.js';
import { spotifyService } from '@modules/spotify/spotify.service.js';
import { splitArtistTitle, spotifyTrackId, type LyricsQuery } from './lyrics.schemas.js';

/**
 * LRCLIB (lrclib.net) — free lyrics API, no key.
 *
 * Notes that cost time to learn:
 *  - Do NOT send `Lrclib-App-Id`: anonymous access is what works (a made-up
 *    app id is rejected with 401).
 *  - `/api/get` matches on artist + track (+ optional duration) and is the
 *    accurate path; `/api/search` is fuzzy and its first hit can be wrong, so
 *    candidates are scored instead of trusting result order.
 *  - 404 means "no record", a clean not-found rather than a failure.
 */

const BASE = 'https://lrclib.net/api';

export interface LyricsRecord {
  id: number | null;
  trackName: string;
  artistName: string;
  albumName: string | null;
  duration: number | null;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
  source: 'lrclib';
}

const cache = new LruCache<string, LyricsRecord>({ max: 300, ttlMs: 12 * 60 * 60 * 1000 });
const inflight = new Map<string, Promise<LyricsRecord>>();

interface RawRecord {
  id?: number;
  trackName?: string;
  name?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

function normalize(raw: RawRecord): LyricsRecord {
  return {
    id: raw.id ?? null,
    trackName: raw.trackName ?? raw.name ?? '',
    artistName: raw.artistName ?? '',
    albumName: raw.albumName ?? null,
    duration: raw.duration ?? null,
    instrumental: Boolean(raw.instrumental),
    plainLyrics: raw.plainLyrics ?? null,
    syncedLyrics: raw.syncedLyrics ?? null,
    source: 'lrclib',
  };
}

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T | null> {
  const timeout = AbortSignal.timeout(12_000);
  const composed = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let res: Response;
  try {
    res = await fetch(url, {
      signal: composed,
      headers: { accept: 'application/json' },
    });
  } catch (err) {
    throw Internal(`LRCLIB unreachable: ${(err as Error).message}`);
  }

  if (res.status === 404) return null;
  if (res.status === 429) {
    throw new AppError(429, 'LYRICS_RATE_LIMITED', 'LRCLIB rate limit hit, retry shortly');
  }
  if (!res.ok) {
    throw new AppError(502, 'LYRICS_FAILED', `LRCLIB returned ${res.status}`);
  }

  return (await res.json()) as T;
}

function similarity(a: string, b: string): number {
  const x = a.toLowerCase().trim();
  const y = b.toLowerCase().trim();
  if (!x || !y) return 0;
  if (x === y) return 5;
  if (x.includes(y) || y.includes(x)) return 3;
  const words = new Set(x.split(/\s+/));
  return y.split(/\s+/).some((w) => words.has(w)) ? 1 : 0;
}

/** Score a search hit against what the caller asked for (higher is better). */
function score(hit: RawRecord, artist: string | undefined, title: string): number {
  let s = similarity(hit.trackName ?? hit.name ?? '', title) * 2;
  if (artist) s += similarity(hit.artistName ?? '', artist) * 3;
  return s;
}

async function lookup(
  title: string,
  artist: string | undefined,
  signal?: AbortSignal,
): Promise<LyricsRecord> {
  // Precise path: /api/get needs artist + track.
  if (artist) {
    const params = new URLSearchParams({ artist_name: artist, track_name: title });
    const exact = await fetchJson<RawRecord>(`${BASE}/get?${params}`, signal);
    if (exact) return normalize(exact);
    // Fall through: /api/get is strict about the signature.
  }

  const term = artist ? `${artist} ${title}` : title;
  const list =
    (await fetchJson<RawRecord[]>(`${BASE}/search?q=${encodeURIComponent(term)}`, signal)) ?? [];

  const usable = list.filter((r) => !r.instrumental && (r.plainLyrics || r.syncedLyrics));
  if (!usable.length) {
    throw new AppError(
      404,
      'LYRICS_NOT_FOUND',
      `No lyrics found for "${term}"`,
      undefined,
      `Lirik untuk "${term}" tidak ditemukan. Coba tulis "artis - judul".`,
    );
  }

  const best = usable
    .map((r) => ({ r, s: score(r, artist, title) }))
    .sort((a, b) => b.s - a.s)[0]!;

  return normalize(best.r);
}

export async function findLyrics(query: LyricsQuery, signal?: AbortSignal): Promise<LyricsRecord> {
  const raw = query.q.trim();
  const key = raw.toLowerCase();

  const hit = cache.get(key);
  if (hit) return hit;

  const existing = inflight.get(key);
  if (existing) return existing;

  const run = async (): Promise<LyricsRecord> => {
    // A Spotify track link identifies the song exactly, so read its metadata.
    const trackId = spotifyTrackId(raw);
    if (trackId) {
      const meta = await spotifyService
        .itemByUrl(`https://open.spotify.com/track/${trackId}`, signal)
        .catch(() => null);

      const name = typeof meta?.name === 'string' ? meta.name : null;
      const artists = typeof meta?.artists === 'string' ? meta.artists : null;
      if (!name) {
        throw new AppError(
          404,
          'LYRICS_NOT_FOUND',
          'Could not read that Spotify track',
          undefined,
          'Tautan Spotify itu tidak bisa dibaca. Pastikan link track-nya benar.',
        );
      }

      const seconds =
        typeof meta?.duration === 'number' ? Math.round(meta.duration / 1000) : null;
      const params = new URLSearchParams({ artist_name: artists ?? '', track_name: name });
      if (seconds) params.set('duration', String(seconds));

      const exact = await fetchJson<RawRecord>(`${BASE}/get?${params}`, signal);
      return exact ? normalize(exact) : lookup(name, artists ?? undefined, signal);
    }

    const { artist, title } = splitArtistTitle(raw);
    return lookup(title, artist, signal);
  };

  const promise = run()
    .then((record) => {
      cache.set(key, record);
      return record;
    })
    .finally(() => inflight.delete(key));

  inflight.set(key, promise);
  return promise;
}

export const lyricsService = { findLyrics, cache };
