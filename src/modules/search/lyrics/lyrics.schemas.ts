import { z } from 'zod';

/**
 * Lyrics lookup backed by LRCLIB (lrclib.net) — free and keyless.
 *
 * Kept deliberately simple: one `q` field for a song title, optionally with the
 * artist ("yellow", "coldplay - yellow"). A Spotify/YouTube music link is
 * accepted too; when it is a link we try to identify the song from it.
 */
export const LyricsQuery = z.object({
  q: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe('Judul lagu (boleh dengan artis), mis. "coldplay - yellow". Bisa juga link musik.'),
  // z.coerce.boolean() turns the string "false" into true (only "" and "0" are falsy),
  // so parse the query value explicitly.
  synced: z
    .enum(['true', 'false', '1', '0'])
    .default('true')
    .transform((v) => v === 'true' || v === '1')
    .describe('true = hanya lirik ber-timestamp (LRC), false = hanya lirik polos.'),
});

export type LyricsQuery = z.infer<typeof LyricsQuery>;

/** Split "artist - title" / "title by artist" into a pair, when possible. */
export function splitArtistTitle(raw: string): { artist?: string; title: string } {
  const text = raw.trim();

  // "Artist - Title" (dash with optional spaces on both sides).
  const dash = text.split(/\s+[-–—]\s+/);
  if (dash.length === 2 && dash[0]!.trim() && dash[1]!.trim()) {
    return { artist: dash[0]!.trim(), title: dash[1]!.trim() };
  }

  // "Title by Artist".
  const by = text.match(/^(.+?)\s+by\s+(.+)$/i);
  if (by) return { title: by[1]!.trim(), artist: by[2]!.trim() };

  return { title: text };
}

/** Spotify track links can be resolved through the metadata API. */
export function spotifyTrackId(raw: string): string | null {
  const m = raw.trim().match(
    /(?:open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/|spotify:track:)([A-Za-z0-9]{10,})/i,
  );
  return m ? m[1]! : null;
}
