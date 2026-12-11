import axios from 'axios';
import { AppError, BadRequest } from '@shared/errors.js';
import { loadEnv } from '../../../config/env.js';

export interface DeezloadResult {
  success: boolean;
  file_path: string;
  file_name: string;
  file_token: string;
  title: string | null;
  description: string | null;
  duration: number | null;
}

export interface DeezloadCollectionResult {
  success: boolean;
  type: 'album' | 'playlist';
  total: number | null;
  jumlah: number;
  lengkap: boolean;
  files: DeezloadResult[];
}

const DEFAULT_DEEZLOAD_URL = 'http://127.0.0.1:8001/download';

/**
 * DEEZLOAD_INTERNAL_URL points at the `/download` endpoint. The Spotify
 * helpers live next to it (`/download/spotify`, `/download/spotify/collection`),
 * so derive the origin and append the requested path.
 */
function deezloadUrl(path: string): string {
  const configured = (loadEnv().DEEZLOAD_INTERNAL_URL ?? DEFAULT_DEEZLOAD_URL).replace(/\/+$/, '');
  const base = configured.endsWith('/download')
    ? configured.slice(0, -'/download'.length)
    : configured;
  return `${base}/${path}`;
}

async function postDeezload<T>(path: string, body: unknown, timeout: number): Promise<T> {
  const { data } = await axios.post<T>(deezloadUrl(path), body, {
    timeout,
    headers: {
      'X-Internal-Secret': loadEnv().DEEZLOAD_INTERNAL_SECRET,
    },
  });
  return data;
}

function errorDetail(err: any, fallback: string): string {
  return err?.response?.data?.detail ?? fallback;
}

/** Album/playlist too large is reported by the service as 422. */
function spotifyError(err: any, fallback: string): AppError {
  const status = err?.response?.status;
  const detail = errorDetail(err, fallback);

  if (status === 404) {
    return new AppError(404, 'SPOTIFY_NOT_FOUND', detail, undefined, detail);
  }
  if (status === 422) {
    return new AppError(413, 'SPOTIFY_COLLECTION_TOO_LARGE', detail, undefined, detail);
  }
  if (status === 400) {
    return BadRequest(detail, undefined, detail);
  }
  return new AppError(502, 'DEEZLOAD_UPSTREAM_ERROR', detail);
}

export async function downloadDeezload(
  query: string,
  artist?: string,
): Promise<DeezloadResult> {
  try {
    return await postDeezload<DeezloadResult>('download', { query, artist }, 180000);
  } catch (err: any) {
    throw BadRequest(errorDetail(err, 'Failed to download from DeezLoad'));
  }
}

export async function downloadDeezloadSpotify(url: string): Promise<DeezloadResult> {
  try {
    return await postDeezload<DeezloadResult>(
      'download/spotify',
      { url },
      180_000,
    );
  } catch (err: any) {
    throw spotifyError(err, 'Failed to download Spotify track from DeezLoad');
  }
}

export async function downloadDeezloadSpotifyCollection(
  url: string,
): Promise<DeezloadCollectionResult> {
  try {
    return await postDeezload<DeezloadCollectionResult>(
      'download/spotify/collection',
      { url },
      10 * 60 * 1000,
    );
  } catch (err: any) {
    throw spotifyError(err, 'Failed to download Spotify collection from DeezLoad');
  }
}
