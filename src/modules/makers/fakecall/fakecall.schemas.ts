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
    .regex(/^\d{1,2}:\d{2}$/, 'Format durasi mm:ss, mis. 0:18')
    .default('0:18')
    .describe('Durasi panggilan berjalan, format m:ss atau mm:ss.'),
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
