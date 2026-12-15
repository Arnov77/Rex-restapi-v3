import { z } from 'zod';

/**
 * Lyrics lookup backed by LRCLIB (lrclib.net) — free, keyless, and it returns
 * both plain lyrics and LRC time-synced lines.
 *
 * Two input styles:
 *   - artist + title (+ optional album/duration)  -> /api/get, the precise path
 *   - q only                                      -> /api/search, then best match
 */
export const LyricsQuery = z
  .object({
    artist: z.string().trim().max(120).optional().describe('Nama artis, mis. "Coldplay".'),
    title: z.string().trim().max(160).optional().describe('Judul lagu, mis. "Yellow".'),
    album: z.string().trim().max(160).optional().describe('Opsional: nama album untuk pencocokan lebih akurat.'),
    duration: z.coerce.number().int().min(1).max(3600).optional().describe('Opsional: durasi detik, membuat pencocokan hampir pasti.'),
    q: z.string().trim().min(1).max(200).optional().describe('Kueri bebas, mis. "yellow coldplay".'),
    synced: z.coerce.boolean().default(true).describe('Sertakan lirik LRC ber-timestamp.'),
  })
  .superRefine((v, ctx) => {
    const hasPair = Boolean(v.artist && v.title);
    if (!hasPair && !v.q) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['q'],
        message: 'Provide q, or both artist and title.',
      });
    }
  });

export type LyricsQuery = z.infer<typeof LyricsQuery>;
