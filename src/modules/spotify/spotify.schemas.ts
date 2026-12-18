import { z } from 'zod';
import { booleanQuery } from '@shared/utils/booleanQuery.js';

/**
 * Spotify lookup endpoints. `q` takes either a Spotify URL/URI or a plain name;
 * names are resolved through the scraper's search first (see spotify.service).
 */
export const SpotifyKind = z.enum(['artist', 'track', 'album', 'playlist', 'show', 'episode']);

const query = z.object({
  q: z.string().trim().min(1).max(300).describe('URL Spotify atau nama (mis. "Taylor Swift").'),
});

export const SpotifyLookupQuery = query;

/** Artist lookup with full metrics, optionally including every release. */
export const SpotifyArtistQuery = z.object({
  q: z.string().trim().min(1).max(300).describe('URL Spotify atau nama artist.'),
  discography: booleanQuery(false).describe('Sertakan semua rilis (album/single/EP).'),
});

export const SpotifySearchQuery = z.object({
  q: z.string().trim().min(1).max(200).describe('Kata kunci pencarian.'),
  type: z.enum(['tracks', 'artists', 'albums', 'playlists']).default('tracks'),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export type SpotifyLookupQuery = z.infer<typeof SpotifyLookupQuery>;
export type SpotifyArtistQuery = z.infer<typeof SpotifyArtistQuery>;
export type SpotifySearchQuery = z.infer<typeof SpotifySearchQuery>;
export type SpotifyKind = z.infer<typeof SpotifyKind>;

/** Which kind a Spotify URL points at, or null when it is not a Spotify link. */
export function spotifyKindOf(input: string): SpotifyKind | null {
  const raw = input.trim();

  const uri = raw.match(/^spotify:(artist|track|album|playlist|show|episode):/i);
  if (uri) return uri[1]!.toLowerCase() as SpotifyKind;

  const url = raw.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(artist|track|album|playlist|show|episode)\//i);
  if (url) return url[1]!.toLowerCase() as SpotifyKind;

  return null;
}

/** Normalise a spotify: URI into its open.spotify.com URL. */
export function normalizeSpotifyUrl(input: string): string {
  const raw = input.trim();
  const uri = raw.match(/^spotify:(artist|track|album|playlist|show|episode):([A-Za-z0-9]+)$/i);
  if (uri) return `https://open.spotify.com/${uri[1]!.toLowerCase()}/${uri[2]}`;
  return raw;
}
