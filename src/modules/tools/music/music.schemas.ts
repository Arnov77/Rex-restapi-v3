import { z } from 'zod';

/**
 * Music recognition (Shazam via Apify).
 *
 * Two input styles, one endpoint:
 *   - `?url=`      a public audio/video URL
 *   - upload       multipart `file` field (audio/video)
 *
 * Pick whichever suits the caller; a bot holding a voice note uploads, a
 * service holding a link passes the URL. If both are given the upload wins.
 */
export const MusicRecognizeQuery = z.object({
  url: z
    .string()
    .url()
    .max(2048)
    .optional()
    .describe('URL publik ke file audio/video (mp3, m4a, wav, mp4, ...).'),
});

export type MusicRecognizeQuery = z.infer<typeof MusicRecognizeQuery>;

/** What Apify's Shazam actor returns, normalised for our callers. */
export interface MusicMatch {
  title: string;
  artist: string;
  album: string | null;
  genre: string | null;
  releaseDate: string | null;
  durationSeconds: number | null;
  isrc: string | null;
  label: string | null;
  composers: string | null;
  hasLyrics: boolean;
  artwork: string | null;
  artworkSmall: string | null;
  /** Dominant colour of the cover, handy for theming a caption. */
  dominantColor: string | null;
  artistImage: string | null;
  shazamUrl: string | null;
  appleMusicUrl: string | null;
  previewUrl: string | null;
  /** Where in the song the clip plays, when Shazam reports it. */
  offsetSeconds: number | null;
}
