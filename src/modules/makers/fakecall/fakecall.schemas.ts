import { z } from 'zod';

/**
 * Fake WhatsApp incoming-call screen, Android or iOS skin.
 *
 * Both artworks are 720x1280 and expose the same three slots — name, the
 * running duration under it, and the circular avatar — so the parameters are
 * shared and only the SVG differs.
 */
export const FAKE_CALL_PLATFORMS = ['android', 'ios'] as const;

export const FakeCallQuery = z.object({
  platform: z
    .enum(FAKE_CALL_PLATFORMS)
    .default('android')
    .describe('Tampilan: android (dasar) atau ios (status bar & dock ala iPhone).'),
  name: z
    .string()
    .trim()
    .min(1)
    .max(28)
    .describe('Nama pemanggil yang tampil di header, mis. "Budi".'),
  duration: z
    .string()
    .trim()
    // No upper bound per segment: a call can run past 99 hours, and there is
    // no reason to make the caller count digits.
    .regex(
      /^\d+(?::\d+){1,2}$/,
      'Format durasi m:ss, mm:ss, atau hh:mm:ss — mis. 0:18, 12:45, 1:02:30',
    )
    .default('0:18')
    .describe(
      'Durasi panggilan, format m:ss, mm:ss, atau hh:mm:ss (mis. 1:02:30). ' +
        'Menit dan detik dinormalkan otomatis, jadi 05:09 menjadi 5:09.',
    )
    .transform((v) => {
      // Normalise to the way WhatsApp counts up: no padded minutes, no
      // leftover 60-second/60-minute overflow, and no zero-hour prefix.
      //   05:09   -> 5:09
      //   0:00:18 -> 0:18
      //   0:90    -> 1:30
      //   1:75:00 -> 2:15:00
      const parts = v.split(':').map((n) => Number(n));
      let total: number;
      if (parts.length === 3) {
        total = parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
      } else {
        total = parts[0]! * 60 + parts[1]!;
      }

      const hours = Math.floor(total / 3600);
      const minutes = Math.floor((total % 3600) / 60);
      const seconds = total % 60;
      const pad = (n: number) => String(n).padStart(2, '0');

      return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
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
