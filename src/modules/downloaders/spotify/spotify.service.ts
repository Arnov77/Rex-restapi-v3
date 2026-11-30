import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { parseFile } from 'music-metadata';
import { AppError } from '@shared/errors.js';
import { storeSpotifyFile } from './spotify.store.js';
import { shortProxyUrl } from '@modules/downloaders/_proxy/proxy.token.js';
import { getProxyArgs, YTDLP_CLIENT_ARGS_FALLBACK } from '@modules/downloaders/youtube/ytdlp.js';

const execFileAsync = promisify(execFile);

const TEMP_BASE = join(tmpdir(), 'rex-spotify');
mkdirSync(TEMP_BASE, { recursive: true });

/**
 * Caps for playlist/album downloads.
 *
 * Each track spawns a yt-dlp process with a 60s timeout, three at a time.
 * Without a cap a 2,000-track playlist holds one request for hours, burns
 * thousands of processes, and cannot finish before any client gives up —
 * so the work is wasted either way. 50 tracks is ~17 sequential batches,
 * still a long request, which is why the deadline exists below.
 */
export const MAX_TRACKS = 50;
/** Total wall-clock budget for one download call (all tracks together). */
export const DOWNLOAD_DEADLINE_MS = 10 * 60 * 1000;

/** Throws 504 once the deadline passes, so in-flight batches stop promptly. */
function assertWithinDeadline(deadline: number): void {
  if (Date.now() >= deadline) {
    throw new AppError(504, 'SPOTIFY_TIMEOUT', 'Download timeout — coba lagi atau gunakan track tunggal');
  }
}

/** Remove every file in a per-request temp dir (success and failure). */
function cleanTempDir(tempDir: string): void {
  try {
    for (const f of readdirSync(tempDir)) unlinkSync(join(tempDir, f));
  } catch {
    /* best effort */
  }
}

export interface SpotifyTrack {
  title: string;
  artist: string;
  album: string | null;
  playlist: string | null;
  duration: number | null;
  url: string;
}

// ─── Spotify Auth ─────────────────────────────────────────────────────────────

let cachedToken: { token: string; expiresAt: number } | null = null;

async function getSpotifyToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 5000) {
    return cachedToken.token;
  }

  const clientId = process.env['SPOTIFY_CLIENT_ID'];
  const clientSecret = process.env['SPOTIFY_CLIENT_SECRET'];
  if (!clientId || !clientSecret) {
    throw new AppError(503, 'SPOTIFY_NO_CREDENTIALS', 'SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET belum diset');
  }

  const creds = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${creds}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });

  if (!res.ok) {
    throw new AppError(502, 'SPOTIFY_AUTH_FAILED', `Spotify auth gagal: HTTP ${res.status}`);
  }

  const json = await res.json() as { access_token: string; expires_in: number };
  cachedToken = {
    token: json.access_token,
    expiresAt: Date.now() + json.expires_in * 1000,
  };
  return cachedToken.token;
}

// ─── Spotify Metadata ─────────────────────────────────────────────────────────

interface SpotifyTrackMeta {
  title: string;
  artist: string;
  album: string | null;
  duration: number | null; // detik
  spotifyId: string;
}

interface SpotifyAlbumMeta {
  tracks: SpotifyTrackMeta[];
}

function extractTrackMeta(item: any): SpotifyTrackMeta {
  return {
    title: item.name ?? 'Unknown',
    artist: (item.artists as any[])?.map((a: any) => a.name).join(', ') ?? 'Unknown',
    album: item.album?.name ?? null,
    duration: item.duration_ms ? Math.round(item.duration_ms / 1000) : null,
    spotifyId: item.id,
  };
}

async function fetchTrackMeta(id: string, token: string): Promise<SpotifyTrackMeta> {
  const res = await fetch(`https://api.spotify.com/v1/tracks/${id}?market=ID`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new AppError(403, 'SPOTIFY_TRACK_NOT_FOUND', `Track tidak ditemukan: ${id} (HTTP ${res.status})`);
  }
  return extractTrackMeta(await res.json());
}

async function fetchAlbumMeta(id: string, token: string): Promise<SpotifyTrackMeta[]> {
  const res = await fetch(`https://api.spotify.com/v1/albums/${id}/tracks?limit=50`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new AppError(404, 'SPOTIFY_ALBUM_NOT_FOUND', `Album tidak ditemukan: ${id}`);
  const json = await res.json() as { items: any[] };

  // Album tracks tidak include album name, fetch album dulu
  const albumRes = await fetch(`https://api.spotify.com/v1/albums/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const albumJson = await albumRes.json() as { name: string };

  return json.items.map((item: any) => ({
    ...extractTrackMeta(item),
    album: albumJson.name,
  }));
}

async function fetchPlaylistMeta(id: string, token: string): Promise<SpotifyTrackMeta[]> {
  const tracks: SpotifyTrackMeta[] = [];
  let url: string | null = `https://api.spotify.com/v1/playlists/${id}/tracks?limit=50&fields=next,items(track(id,name,artists,album,duration_ms))`;

  while (url) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
    throw new AppError(404, 'SPOTIFY_PLAYLIST_NOT_FOUND', `Playlist tidak ditemukan: ${id}`);
  }
    const json = await res.json() as { items: any[]; next: string | null };
    for (const item of json.items) {
      if (item.track) tracks.push(extractTrackMeta(item.track));
    }
    url = json.next;
  }
  return tracks;
}

async function searchTrackMeta(query: string, token: string): Promise<SpotifyTrackMeta> {
  const res = await fetch(
    `https://api.spotify.com/v1/search?q=${encodeURIComponent(query)}&type=track&limit=1`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) throw new AppError(502, 'SPOTIFY_SEARCH_FAILED', 'Gagal search di Spotify');
  const json = await res.json() as { tracks: { items: any[] } };
  const item = json.tracks?.items?.[0];
  if (!item) throw new AppError(404, 'SPOTIFY_NOT_FOUND', `Lagu tidak ditemukan: "${query}"`);
  return extractTrackMeta(item);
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
 * Normalize berbagai format URL Spotify ke open.spotify.com.
 * - https://spotify.com/intl-id/track/ID → https://open.spotify.com/track/ID
 * - https://open.spotify.com/track/ID    → tidak berubah
 */
function normalizeSpotifyUrl(input: string): string {
  if (!isSpotifyUrl(input)) return input;
  const match = input.match(/\/(track|album|playlist)\/([A-Za-z0-9]+)/i);
  if (!match) return input;
  return `https://open.spotify.com/${match[1]}/${match[2]}`;
}

function extractSpotifyId(url: string): string {
  const match = url.match(/\/(track|album|playlist)\/([A-Za-z0-9]+)/);
  if (!match) throw new AppError(400, 'INVALID_SPOTIFY_URL', `URL Spotify tidak valid: ${url}`);
  return match[2]!;
}

async function readMp3Meta(filePath: string) {
  try {
    const meta = await parseFile(filePath, { duration: true });
    return {
      title: meta.common.title ?? null,
      artist: meta.common.artist ?? null,
      album: meta.common.album ?? null,
      duration: meta.format.duration ? Math.round(meta.format.duration) : null,
    };
  } catch {
    return { title: null, artist: null, album: null, duration: null };
  }
}

// ─── Download via yt-dlp ──────────────────────────────────────────────────────

async function downloadTrack(
  meta: SpotifyTrackMeta,
  tempDir: string,
  cookiesPath: string,
): Promise<string> {
  const query = `${meta.title} ${meta.artist}`;
  const outTemplate = join(tempDir, `${meta.spotifyId}.%(ext)s`);
  const proxyArgs = getProxyArgs();

  try {
    await execFileAsync('yt-dlp', [
      `ytsearch1:${query}`,
      '--format', 'bestaudio[ext=m4a]/bestaudio',
      '--output', outTemplate,
      '--no-playlist',
      '--cookies', cookiesPath,
      ...proxyArgs,
      '--no-warnings',
      '--quiet',
    ], { timeout: 60 * 1000 });
  } catch (err) {
    if (!proxyArgs.length) throw err;
    await execFileAsync('yt-dlp', [
      `ytsearch1:${query}`,
      '--format', '18/bestaudio/best',
      '--output', outTemplate,
      '--no-playlist',
      ...YTDLP_CLIENT_ARGS_FALLBACK,
      ...proxyArgs,
      '--no-warnings',
      '--quiet',
    ], { timeout: 60 * 1000 });
  }

  const files = readdirSync(tempDir).filter((f) => f.startsWith(meta.spotifyId) && (f.endsWith('.m4a') || f.endsWith('.webm') || f.endsWith('.opus') || f.endsWith('.mp4')));
  if (!files.length) throw new AppError(502, 'DOWNLOAD_FAILED', `Gagal download: ${query}`);
  return join(tempDir, files[0]!);
}


// ─── Playlist via Spotify Embed scrape + yt-dlp ──────────────────────────────

interface EmbedTrack {
  name: string;
  artist: string;
  album_name: string | null;
  duration: number | null;
  song_id: string;
}

async function fetchPlaylistTracksViaEmbed(playlistId: string): Promise<{ tracks: EmbedTrack[]; playlistName: string }> {
  const embedUrl = `https://open.spotify.com/embed/playlist/${playlistId}?utm_source=oembed`;
  const res = await fetch(embedUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });

  if (!res.ok) throw new AppError(502, 'SPOTIFY_EMBED_FAILED', `Gagal fetch embed: HTTP ${res.status}`);

  const html = await res.text();
  const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">([^<]+)<\/script>/);
  if (!match) throw new AppError(502, 'SPOTIFY_EMBED_PARSE_FAILED', 'Tidak bisa parse embed Spotify');

  const json = JSON.parse(match[1]!);
  const entity = json?.props?.pageProps?.state?.data?.entity;
  const trackList: any[] = entity?.trackList ?? [];
  const playlistName: string = entity?.name ?? 'Unknown Playlist';

  if (!trackList.length) throw new AppError(404, 'SPOTIFY_PLAYLIST_EMPTY', 'Playlist kosong');

  const tracks = trackList.map((t: any) => ({
    name: t.title ?? 'Unknown',
    artist: t.subtitle ?? 'Unknown',
    album_name: null as string | null,
    duration: t.duration ? Math.round(t.duration / 1000) : null,
    song_id: t.uri?.split(':').pop() ?? String(Math.random()),
  }));

  // Enrich album name via Spotify API (batch max 50)
  try {
    const token = await getSpotifyToken();
    for (let i = 0; i < tracks.length; i += 50) {
      const ids = tracks.slice(i, i + 50).map((t) => t.song_id).join(',');
      const res = await fetch(`https://api.spotify.com/v1/tracks?ids=${ids}&market=ID`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const json = await res.json() as { tracks: any[] };
        json.tracks.forEach((item: any, idx: number) => {
          if (item?.album?.name) tracks[i + idx]!.album_name = item.album.name;
        });
      }
    }
  } catch {
    // Album enrichment gagal — tidak apa-apa, lanjut tanpa album
  }

  return { tracks, playlistName };
}

/** Map tracks through yt-dlp in batches of 3, honouring the track cap and deadline. */
async function downloadAll(
  metas: SpotifyTrackMeta[],
  playlist: string | null,
  tempDir: string,
  cookiesPath: string,
  base: string,
  deadline: number,
): Promise<SpotifyTrack[]> {
  if (metas.length > MAX_TRACKS) {
    throw new AppError(
      413,
      'SPOTIFY_PLAYLIST_TOO_LARGE',
      `Playlist berisi ${metas.length} track, maksimal ${MAX_TRACKS} per request. ` +
        'Gunakan link track atau album, atau pecah playlist-nya.',
    );
  }

  const CONCURRENCY = 3;
  const results: SpotifyTrack[] = [];

  for (let i = 0; i < metas.length; i += CONCURRENCY) {
    assertWithinDeadline(deadline);
    const batch = metas.slice(i, i + CONCURRENCY);
    const batchResults = await Promise.all(
      batch.map(async (meta) => {
        const filePath = await downloadTrack(meta, tempDir, cookiesPath);
        const filename = `${meta.title} - ${meta.artist}.m4a`;

        const fileId = storeSpotifyFile(filePath, filename);
        const internalUrl = `${base}/api/downloader/spotify/file/${fileId}`;
        const url = await shortProxyUrl(base, internalUrl, {
          filename,
          contentType: 'audio/mp4',
          ttlSec: 10 * 60,
        });

        return {
          title: meta.title,
          artist: meta.artist,
          album: meta.album,
          playlist,
          duration: meta.duration,
          url,
        };
      }),
    );
    results.push(...batchResults);
  }
  return results;
}

async function downloadWithSpotdl(
  input: string,
  type: 'track' | 'album' | 'playlist',
  tempDir: string,
  cookiesPath: string,
  base: string,
  deadline: number,
): Promise<{ type: 'track' | 'album' | 'playlist'; tracks: SpotifyTrack[] }> {
  // Step 1: Extract track list via Spotify embed (cepat, tanpa download)
  const playlistId = extractSpotifyId(input);
  const { tracks: entries, playlistName } = await fetchPlaylistTracksViaEmbed(playlistId);
  if (!entries.length) {
    throw new AppError(404, 'SPOTIFY_PLAYLIST_EMPTY', 'Playlist kosong atau tidak bisa diakses');
  }

  // Step 2: Download via yt-dlp (cap + deadline enforced in downloadAll)
  const metas: SpotifyTrackMeta[] = entries.map((entry) => ({
    title: entry.name,
    artist: entry.artist,
    album: entry.album_name,
    duration: entry.duration,
    spotifyId: entry.song_id,
  }));

  const tracks = await downloadAll(metas, playlistName, tempDir, cookiesPath, base, deadline);
  return { type, tracks };
}

// ─── Main Export ──────────────────────────────────────────────────────────────

export async function downloadSpotify(
  input: string,
  base: string,
): Promise<{ type: 'track' | 'album' | 'playlist'; tracks: SpotifyTrack[] }> {
  input = normalizeSpotifyUrl(input);
  const type = detectType(input);
  const tempDir = join(TEMP_BASE, `${Date.now()}`);
  mkdirSync(tempDir, { recursive: true });

  const cookiesPath = process.env['YTDLP_COOKIES_PATH'] ?? './cookies.txt';
  const deadline = Date.now() + DOWNLOAD_DEADLINE_MS;

  try {
    const token = await getSpotifyToken();

    // ── Ambil metadata dari Spotify ──────────────────────────────────────
    let trackMetas: SpotifyTrackMeta[];
    if (!isSpotifyUrl(input)) {
      // Nama lagu bebas → search di Spotify
      trackMetas = [await searchTrackMeta(input, token)];
    } else {
      const id = extractSpotifyId(input);
      if (type === 'track') {
        trackMetas = [await fetchTrackMeta(id, token)];
      } else if (type === 'album') {
        trackMetas = await fetchAlbumMeta(id, token);
      } else {
        // Playlist tidak bisa diakses via Client Credentials — pakai spotdl
        return await downloadWithSpotdl(input, type, tempDir, cookiesPath, base, deadline);
      }
    }

    // ── Download semua track (cap + deadline enforced in downloadAll) ───
    // Keep the files: spotify.store serves them straight from this dir, and
    // deletes them when their TTL expires.
    const tracks = await downloadAll(trackMetas, null, tempDir, cookiesPath, base, deadline);
    return { type, tracks };
  } catch (err: any) {
    cleanTempDir(tempDir);

    if (err instanceof AppError) throw err;
    if (err.code === 'ENOENT') {
      throw new AppError(503, 'YTDLP_NOT_INSTALLED', 'yt-dlp tidak ditemukan. Install dengan: pip install yt-dlp');
    }
    if (err.killed || err.signal === 'SIGTERM') {
      throw new AppError(504, 'SPOTIFY_TIMEOUT', 'Download timeout — coba lagi atau gunakan track tunggal');
    }
    const stderr = err.stderr?.toString() ?? '';
    throw new AppError(502, 'SPOTIFY_ERROR', stderr.slice(0, 300) || err.message);
  }
}