/**
 * Pinterest leaves only HLS for most video pins.
 *
 * The pin page exposes a manifest (`.m3u8`) plus a separate audio-only
 * manifest — there is no progressive mp4. Handing that URL to a client as
 * `video/mp4` produces a text playlist with a video content type, which every
 * player refuses to open.
 *
 * So a video pin is downloaded here, transcoded to a real mp4, and served from
 * disk. ffmpeg is already required by the yt-mp3 path, so this adds no new
 * dependency.
 */

import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Internal } from '@shared/errors.js';

const execFileAsync = promisify(execFile);

const TEMP_DIR = resolve(process.cwd(), '.pinterest-temp');
if (!existsSync(TEMP_DIR)) mkdirSync(TEMP_DIR, { recursive: true });

/** Uploaded/videos expire quickly; the proxy link has its own TTL. */
const MAX_AGE_MS = 30 * 60 * 1000;

export function getPinterestTempDir(): string {
  return TEMP_DIR;
}

/** Drop files left behind by requests that never completed a download. */
function sweepTemp(): void {
  try {
    const now = Date.now();
    for (const name of readdirSync(TEMP_DIR)) {
      const path = join(TEMP_DIR, name);
      try {
        if (now - statSync(path).mtimeMs > MAX_AGE_MS) unlinkSync(path);
      } catch {
        /* another request may have removed it */
      }
    }
  } catch {
    /* directory vanished — nothing to clean */
  }
}

export interface PinterestVideoFile {
  /** Absolute path to the mp4 on disk. */
  filePath: string;
  /** Basename, used to build the file-serving URL. */
  fileId: string;
}

/**
 * Download a Pinterest video pin and mux it into a single mp4.
 *
 * `bv*+ba` asks for the best video plus the best audio and merges them —
 * Pinterest keeps the two streams in separate manifests, so a bare `b` would
 * silently produce a silent video.
 */
export async function downloadPinterestVideo(
  pageUrl: string,
  cookiesPath?: string,
): Promise<PinterestVideoFile> {
  sweepTemp();

  const id = randomBytes(8).toString('hex');
  const outputTemplate = join(TEMP_DIR, `${id}.%(ext)s`);

  const args = [
    '--no-warnings',
    '--no-playlist',
    '--no-part',
    '-f', 'bv*+ba/b',
    '--merge-output-format', 'mp4',
    // Pin pages are region-locked and sometimes need the session cookie to
    // expose the manifest at all.
    ...(cookiesPath ? ['--cookies', cookiesPath] : []),
    '-o', outputTemplate,
    pageUrl,
  ];

  try {
    await execFileAsync('yt-dlp', args, { timeout: 180_000, maxBuffer: 10 * 1024 * 1024 });
  } catch (err) {
    throw Internal(`Pinterest video download failed: ${(err as Error).message.slice(0, 300)}`);
  }

  // yt-dlp may write `.mp4` or another extension depending on the muxer.
  const produced = readdirSync(TEMP_DIR).find((name) => name.startsWith(`${id}.`));
  if (!produced) {
    throw Internal('Pinterest video download produced no file');
  }

  return { filePath: join(TEMP_DIR, produced), fileId: produced };
}
