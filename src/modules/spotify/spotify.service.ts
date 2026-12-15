import { AppError, Internal } from '@shared/errors.js';
import { LruCache } from '@shared/utils/lruCache.js';
import {
  normalizeSpotifyUrl,
  spotifyKindOf,
  type SpotifyKind,
  type SpotifyLookupQuery,
  type SpotifySearchQuery,
} from './spotify.schemas.js';

/**
 * Spotify data comes from the Apify "automation-lab/spotify-scraper" Server
 * interface (no run start fee — billed per item scraped).
 *
 * Server mode returns full records for `/item`, but its `/search` endpoint has
 * no `includeDetails`, so search results carry null metrics. A name lookup is
 * therefore two calls: search to find the canonical URL, then item for the full
 * record. URLs skip the search and cost a single item.
 */

const DEFAULT_BASE = 'https://automation-lab--spotify-scraper.apify.actor';

function baseUrl(): string {
  return (process.env.APIFY_SPOTIFY_SERVER_URL ?? DEFAULT_BASE).replace(/\/$/, '');
}

function token(): string {
  const t = process.env.APIFY_API_TOKEN;
  if (!t) throw new AppError(503, 'SPOTIFY_NOT_CONFIGURED', 'APIFY_API_TOKEN is not configured');
  return t;
}

const cache = new LruCache<string, unknown>({ max: 200, ttlMs: 30 * 60 * 1000 });
const inflight = new Map<string, Promise<unknown>>();

interface ServerEnvelope<T> {
  ok?: boolean;
  count?: number;
  results?: T[];
  error?: { code?: string; message?: string; retryable?: boolean };
}

async function callServer<T>(path: string, signal?: AbortSignal): Promise<T[]> {
  const timeout = AbortSignal.timeout(60_000);
  const composed = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let res: Response;
  try {
    res = await fetch(`${baseUrl()}${path}`, {
      headers: { authorization: `Bearer ${token()}`, accept: 'application/json' },
      signal: composed,
    });
  } catch (err) {
    throw Internal(`Spotify scraper unreachable: ${(err as Error).message}`);
  }

  const raw = await res.text();
  let body: ServerEnvelope<T> | null = null;
  try {
    body = raw ? (JSON.parse(raw) as ServerEnvelope<T>) : null;
  } catch {
    /* non-JSON */
  }

  if (!res.ok || !body?.ok) {
    const code = body?.error?.code ?? '';
    const message = body?.error?.message ?? raw.slice(0, 200);

    // These are documented "free" failures — surface them as clean 404s.
    if (res.status === 404 || code === 'NOT_FOUND' || code === 'NO_RESULTS') {
      throw new AppError(404, 'SPOTIFY_NOT_FOUND', message || 'Not found on Spotify');
    }
    if (res.status === 400) {
      throw new AppError(400, 'SPOTIFY_INVALID_INPUT', message || 'Invalid Spotify input');
    }
    if (res.status === 402) {
      throw new AppError(402, 'SPOTIFY_LIMIT', 'Apify spending limit reached for this actor');
    }
    if (res.status === 503 || res.status === 504) {
      throw new AppError(503, 'SPOTIFY_BUSY', message || 'Spotify scraper is busy, try again');
    }
    throw new AppError(502, 'SPOTIFY_FAILED', message || `Spotify scraper returned ${res.status}`);
  }

  return body.results ?? [];
}

/** One cached round trip; identical requests share the promise. */
async function cachedCall<T>(key: string, run: () => Promise<T[]>): Promise<T[]> {
  const hit = cache.get(key);
  if (hit) return hit as T[];

  const existing = inflight.get(key);
  if (existing) return existing as Promise<T[]>;

  const promise = run()
    .then((items) => {
      cache.set(key, items);
      return items;
    })
    .finally(() => inflight.delete(key));

  inflight.set(key, promise);
  return promise;
}

/** `/item` — full record for a URL or spotify: URI. */
export async function itemByUrl(url: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const normalized = normalizeSpotifyUrl(url);
  const items = await cachedCall<Record<string, unknown>>(`item:${normalized}`, () =>
    callServer<Record<string, unknown>>(`/item?url=${encodeURIComponent(normalized)}`, signal),
  );
  const first = items[0];
  if (!first) throw new AppError(404, 'SPOTIFY_NOT_FOUND', 'Spotify returned no record for that URL');
  return first;
}

/** `/search` — type is the plural the endpoint expects. */
export async function search(query: SpotifySearchQuery, signal?: AbortSignal): Promise<unknown[]> {
  const params = new URLSearchParams({
    term: query.q,
    type: query.type,
    maxResults: String(query.limit),
  });
  return cachedCall(`search:${params.toString()}`, () =>
    callServer<Record<string, unknown>>(`/search?${params.toString()}`, signal),
  );
}

const SEARCH_TYPE_FOR: Record<SpotifyKind, SpotifySearchQuery['type']> = {
  artist: 'artists',
  track: 'tracks',
  album: 'albums',
  playlist: 'playlists',
  // Podcasts cannot be searched by keyword per the actor's docs.
  show: 'artists',
  episode: 'tracks',
};

/**
 * Resolve `q` to a full record.
 *
 * - URL / spotify: URI  -> single `/item` call.
 * - Plain text          -> `/search` for that kind, then `/item` on the top hit.
 */
export async function lookup(
  kind: SpotifyKind,
  query: SpotifyLookupQuery,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const raw = query.q.trim();
  const detected = spotifyKindOf(raw);

  if (detected) {
    if (detected !== kind) {
      throw new AppError(
        400,
        'SPOTIFY_WRONG_KIND',
        `That link points to a ${detected}, not a ${kind}. Use /api/spotify/${detected}.`,
      );
    }
    return itemByUrl(raw, signal);
  }

  // Keyword path: find the canonical URL, then hydrate it.
  const results = await search(
    { q: raw, type: SEARCH_TYPE_FOR[kind], limit: 1 } as SpotifySearchQuery,
    signal,
  );

  const top = results[0] as Record<string, unknown> | undefined;
  const url = typeof top?.url === 'string' ? top.url : null;
  if (!url) {
    throw new AppError(404, 'SPOTIFY_NOT_FOUND', `No ${kind} found for "${raw}"`);
  }

  return itemByUrl(url, signal);
}


const RUN_URL = 'https://api.apify.com/v2/acts/automation-lab~spotify-scraper/run-sync-get-dataset-items';

interface RunOptions {
  mode: 'search' | 'urls';
  searchTerms?: string[];
  searchType?: string;
  urls?: string[];
  maxResults?: number;
  includeDetails?: boolean;
  includeDiscography?: boolean;
}

/**
 * Full Actor run (`run-sync-get-dataset-items`). Unlike the server interface
 * this supports `includeDetails` and `includeDiscography`, at the cost of a
 * $0.005 run-start fee and a slower start (~10-20s).
 */
async function callRun<T>(input: RunOptions, signal?: AbortSignal): Promise<T[]> {
  const timeout = AbortSignal.timeout(120_000);
  const composed = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let res: Response;
  try {
    res = await fetch(`${RUN_URL}?token=${encodeURIComponent(token())}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      signal: composed,
    });
  } catch (err) {
    throw Internal(`Spotify actor run failed: ${(err as Error).message}`);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    if (res.status === 402) {
      throw new AppError(402, 'SPOTIFY_LIMIT', 'Apify spending limit reached for this actor');
    }
    throw new AppError(502, 'SPOTIFY_FAILED', text.slice(0, 200) || `Actor run ${res.status}`);
  }

  const body = (await res.json()) as T[] | { error?: { message?: string } };
  if (!Array.isArray(body)) {
    throw new AppError(502, 'SPOTIFY_FAILED', body?.error?.message ?? 'Actor run returned no dataset');
  }
  return body;
}

/** Artist by name WITH full metrics (monthly listeners, rank, top tracks). */
export async function artistByName(
  name: string,
  { discography = false, signal }: { discography?: boolean; signal?: AbortSignal } = {},
): Promise<Record<string, unknown>> {
  const key = `run:artist:${name}:${discography}`;
  const items = await cachedCall<Record<string, unknown>>(key, () =>
    callRun<Record<string, unknown>>(
      {
        mode: 'search',
        searchTerms: [name],
        searchType: 'artists',
        maxResults: discography ? 100 : 1,
        includeDetails: true,
        ...(discography ? { includeDiscography: true } : {}),
      },
      signal,
    ),
  );

  const first = items[0];
  if (!first) throw new AppError(404, 'SPOTIFY_NOT_FOUND', `No artist found for "${name}"`);
  return first;
}

/** Every release of an artist URL (each release is its own album record). */
export async function artistDiscography(
  url: string,
  { signal }: { signal?: AbortSignal } = {},
): Promise<unknown[]> {
  const normalized = normalizeSpotifyUrl(url);
  return cachedCall(`run:discography:${normalized}`, () =>
    callRun<Record<string, unknown>>(
      {
        mode: 'urls',
        urls: [normalized],
        maxResults: 100,
        includeDiscography: true,
      },
      signal,
    ),
  );
}

export const spotifyService = { lookup, search, itemByUrl, artistByName, artistDiscography, cache };
