import { z } from 'zod';

/**
 * Fake WhatsApp incoming-call screen.
 *
 * The artwork is a fixed 720x1280 SVG; only three things vary, matching the
 * slots it exposes: the caller's name, the call duration under it, and the
 * avatar in the middle.
 */
export const FakeCallQuery = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(28)
    .describe('Nama pemanggil yang tampil di header, mis. "Budi".'),
  duration: z
    .string()
    .trim()
    .regex(
      /^(?:\d{1,2}:)?\d{1,2}:\d{2}$/,
      'Format durasi m:ss, mm:ss, atau hh:mm:ss — mis. 0:18, 12:45, 1:02:30',
    )
    .default('0:18')
    .describe(
      'Durasi panggilan, format m:ss, mm:ss, atau hh:mm:ss (mis. 1:02:30). ' +
        'Tampil apa adanya di bawah nama.',
    )
    .transform((v) => {
      // WhatsApp counts up from zero: drop a leading "00:" so 0:00:18 shows as
      // 0:18 rather than a timecode. Hours stay when they are real.
      const m = v.match(/^(\d{1,2}):(\d{1,2}):(\d{2})$/);
      if (!m) return v;
      return Number(m[1]) === 0 ? `${Number(m[2])}:${m[3]}` : v;
    }),
  profile: z
    .string()
    .trim()
    .max(2048)
    .optional()
    .describe('URL foto profil (publik). Tanpa ini muncul siluet abu-abu.'),
  format: z.enum(['png', 'jpeg', 'webp']).default('png'),
  quality: z.coerce.number().int().min(1).max(100).default(92),
});
export type FakeCallQuery = z.infer<typeof FakeCallQuery>;
