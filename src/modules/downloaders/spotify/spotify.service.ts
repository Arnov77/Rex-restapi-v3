import { basename } from 'node:path';
import { BadRequest } from '@shared/errors.js';
import { contentTypeFor, storeSpotifyFile } from './spotify.store.js';
import { shortProxyUrl } from '@modules/downloaders/_proxy/proxy.token.js';
import {
  downloadDeezload,
  downloadDeezloadSpotify,
  downloadDeezloadSpotifyCollection,
  type DeezloadResult,
} from '@modules/downloaders/deezload/deezload.service.js';

export interface SpotifyTrack {
  title: string;
  artist: string;
  album: string | null;
  playlist: string | null;
  duration: number | null;
  url: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function detectType(input: string): 'track' | 'album' | 'playlist' {
  if (input.includes('/track/')) return 'track';
  if (input.includes('/album/')) return 'album';
  if (input.includes('/playlist/')) return 'playlist';
  return 'track';
}

function isSpotifyUrl(input: string): boolean {
  return /^https?:\/\/(open\.)?spotify\.com\/.*(track|album|playlist)\//i.test(input);
}

/**
 * Normalize various Spotify URL formats to open.spotify.com.
 * - https://spotify.com/intl-id/track/ID → https://open.spotify.com/track/ID
 * - https://open.spotify.com/track/ID    → unchanged
 */
function normalizeSpotifyUrl(input: string): string {
  if (!isSpotifyUrl(input)) return input;
  const match = input.match(/\/(track|album|playlist)\/([A-Za-z0-9]+)/i);
  if (!match) return input;
  return `https://open.spotify.com/${match[1]}/${match[2]}`;
}

/** "Golden Hour - JVKE" → { title: "Golden Hour", artist: "JVKE" } */
function parseQuery(raw: string): { title: string; artist?: string } {
  const dashIdx = raw.indexOf(' - ');
  if (dashIdx === -1) return { title: raw.trim() };
  const title = raw.slice(0, dashIdx).trim();
  const artist = raw.slice(dashIdx + 3).trim() || undefined;
  return { title, artist };
}

/** DeezLoad inline descriptions look like "Artist: X\nAlbum: Y". */
function parseDescription(desc: string | null): { artist: string | null; album: string | null } {
  if (!desc) return { artist: null, album: null };
  const artistMatch = desc.match(/Artist:\s*(.+)/i);
  const albumMatch = desc.match(/Album:\s*(.+)/i);
  if (artistMatch || albumMatch) {
    return {
      artist: artistMatch?.[1]?.trim() || null,
      album: albumMatch?.[1]?.trim() || null,
    };
  }
  return { artist: desc.trim() || null, album: null };
}

async function toTrack(result: DeezloadResult, base: string, playlist: string | null): Promise<SpotifyTrack> {
  const filename = result.file_name || basename(result.file_path);
  const fileId = storeSpotifyFile(result.file_path, filename);
  const internalUrl = `${base}/api/downloader/spotify/file/${fileId}`;
  const { artist, album } = parseDescription(result.description);

  const url = await shortProxyUrl(base, internalUrl, {
    filename,
    contentType: contentTypeFor(filename),
    ttlSec: 10 * 60,
  });

  return {
    title: result.title ?? 'Unknown',
    artist: artist ?? 'Unknown',
    album,
    playlist,
    duration: result.duration ?? null,
    url,
  };
}

// ─── Download via DeezLoad ────────────────────────────────────────────────────

async function downloadTrack(url: string, base: string): Promise<SpotifyTrack> {
  const result = await downloadDeezloadSpotify(url);
  return toTrack(result, base, null);
}

async function downloadCollection(
  url: string,
  type: 'album' | 'playlist',
  base: string,
): Promise<SpotifyTrack[]> {
  const collection = await downloadDeezloadSpotifyCollection(url);
  if (!collection.files.length) {
    throw BadRequest('Koleksi Spotify kosong atau gagal diunduh');
  }
  return Promise.all(collection.files.map((file) => toTrack(file, base, null)));
}

// ─── Main Export ──────────────────────────────────────────────────────────────

export async function downloadSpotify(
  input: string,
  base: string,
): Promise<{ type: 'track' | 'album' | 'playlist'; tracks: SpotifyTrack[] }> {
  input = input.trim();

  // Bare song title → DeezLoad inline search, not Spotify.
  // Accepts "Golden Hour" or "Golden Hour - JVKE".
  if (!isSpotifyUrl(input)) {
    const { title, artist } = parseQuery(input);
    const result = await downloadDeezload(title, artist);
    return { type: 'track', tracks: [await toTrack(result, base, null)] };
  }

  input = normalizeSpotifyUrl(input);
  const type = detectType(input);

  if (type === 'track') {
    return { type, tracks: [await downloadTrack(input, base)] };
  }

  return { type, tracks: await downloadCollection(input, type, base) };
}
