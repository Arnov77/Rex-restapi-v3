import { unlinkSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

interface SpotifyEntry {
  filePath: string;
  filename: string;
  contentType: string;
  expiresAt: number;
}

const store = new Map<string, SpotifyEntry>();
const TTL_MS = 10 * 60 * 1000; // 10 menit

/** DeezLoad returns FLAC; keep other audio types if the bot ever changes. */
export function contentTypeFor(filename: string): string {
  const ext = filename.slice(filename.lastIndexOf('.')).toLowerCase();
  switch (ext) {
    case '.flac':
      return 'audio/flac';
    case '.mp3':
      return 'audio/mpeg';
    case '.m4a':
    case '.mp4':
      return 'audio/mp4';
    case '.ogg':
    case '.opus':
      return 'audio/ogg';
    case '.wav':
      return 'audio/wav';
    default:
      return 'application/octet-stream';
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of store) {
    if (entry.expiresAt < now) {
      store.delete(key);
      // Drop the file too: the store holds the temp path, not a copy, so an
      // evicted entry would otherwise orphan it on disk forever.
      try {
        unlinkSync(entry.filePath);
      } catch {
        /* already gone */
      }
    }
  }
}, TTL_MS).unref();

export function storeSpotifyFile(filePath: string, filename: string): string {
  let id = randomBytes(6).toString('base64url');
  while (store.has(id)) id = randomBytes(6).toString('base64url');
  store.set(id, { filePath, filename, contentType: contentTypeFor(filename), expiresAt: Date.now() + TTL_MS });
  return id;
}

export function getSpotifyFile(
  id: string,
): { filePath: string; filename: string; contentType: string } | null {
  const entry = store.get(id);
  if (!entry || entry.expiresAt < Date.now()) {
    store.delete(id);
    return null;
  }
  return { filePath: entry.filePath, filename: entry.filename, contentType: entry.contentType };
}
