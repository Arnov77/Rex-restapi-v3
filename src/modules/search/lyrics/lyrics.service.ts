import { AppError, Internal } from '@shared/errors.js';
import { LruCache } from '@shared/utils/lruCache.js';
import type { LyricsQuery } from './lyrics.schemas.js';

/**
 * LRCLIB (lrclib.net) — free lyrics API, no key.
 *
 * Notes that cost time to learn:
 *  - Do NOT send `Lrclib-App-Id`: anonymous access is what works (a made-up
 *    app id is rejected with 401).
 *  - `/api/get` matches on artist + track (+ optional album/duration) and is
 *    the accurate path; `/api/search` is fuzzy and its first hit can be wrong.
 *  - 404 means "no record", which is a clean not-found, not a failure.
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

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<{ status: number; body: T | null }> {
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

  if (res.status === 404) return { status: 404, body: null };
  if (res.status === 429) {
    throw new AppError(429, 'LYRICS_RATE_LIMITED', 'LRCLIB rate limit hit, retry shortly');
  }
  if (!res.ok) {
    throw new AppError(502, 'LYRICS_FAILED', `LRCLIB returned ${res.status}`);
  }

  return { status: res.status, body: (await res.json()) as T };
}

/** Score a search hit against what the caller asked for (higher is better). */
function score(hit: RawRecord, query: LyricsQuery): number {
  let s = 0;
  const wantTitle = (query.title ?? '').toLowerCase().trim();
  const wantArtist = (query.artist ?? '').toLowerCase().trim();

  if (wantTitle) {
    const t = (hit.trackName ?? hit.name ?? '').toLowerCase();
    if (t === wantTitle) s += 5;
    else if (t.includes(wantTitle) || wantTitle.includes(t)) s += 3;
  }
  if (wantArtist) {
    const a = (hit.artistName ?? '').toLowerCase();
    if (a === wantArtist) s += 5;
    else if (a.includes(wantArtist) || wantArtist.includes(a)) s += 2;
  }
  if (query.album) {
    const al = (hit.albumName ?? '').toLowerCase();
    if (al.includes(query.album.toLowerCase())) s += 2;
  }
  if (query.duration && hit.duration) {
    const delta = Math.abs(hit.duration - query.duration);
    if (delta <= 2) s += 6;
    else if (delta <= 8) s += 3;
    else if (delta > 30) s -= 2;
  }
  return s;
}

async function lookupOnce(query: LyricsQuery, signal?: AbortSignal): Promise<LyricsRecord> {
  // Precise path: /api/get needs artist + track.
  if (query.artist && query.title) {
    const params = new URLSearchParams({
      artist_name: query.artist,
      track_name: query.title,
    });
    if (query.album) params.set('album_name', query.album);
    if (query.duration) params.set('duration', String(query.duration));

    const { body } = await fetchJson<RawRecord>(`${BASE}/get?${params}`, signal);
    if (body) return normalize(body);
    // Fall through to search: /api/get is strict about the signature.
  }

  const term = query.q ?? [query.artist, query.title].filter(Boolean).join(' ');
  const { body } = await fetchJson<RawRecord[]>(
    `${BASE}/search?q=${encodeURIComponent(term)}`,
    signal,
  );

  const list = (body ?? []).filter((r) => !r.instrumental);
  if (!list.length) {
    throw new AppError(404, 'LYRICS_NOT_FOUND', `No lyrics found for "${term}"`);
  }

  const best = list
    .map((r) => ({ r, s: score(r, query) }))
    .sort((a, b) => b.s - a.s)[0]!;
  return normalize(best.r);
}

export async function findLyrics(query: LyricsQuery, signal?: AbortSignal): Promise<LyricsRecord> {
  const key = JSON.stringify([
    query.artist ?? '',
    query.title ?? '',
    query.album ?? '',
    query.duration ?? 0,
    query.q ?? '',
  ]);

  const hit = cache.get(key);
  if (hit) return hit;

  const existing = inflight.get(key);
  if (existing) return existing;

  const promise = lookupOnce(query, signal)
    .then((record) => {
      cache.set(key, record);
      return record;
    })
    .finally(() => inflight.delete(key));

  inflight.set(key, promise);
  return promise;
}

export const lyricsService = { findLyrics, cache };
