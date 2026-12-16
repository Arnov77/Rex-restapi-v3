import { z } from 'zod';

/**
 * Welcome / leave member card.
 *
 * One endpoint serves both events and both designs:
 *   type=welcome|leave, template=1|2
 *
 * Template 1 = glassmorphism (soft gradients, blur, circular avatar).
 * Template 2 = neo-brutalist (dots, hard borders, rotated badges).
 */
export const WelcomeQuery = z.object({
  type: z.enum(['welcome', 'leave']).default('welcome')
    .describe('welcome = member baru, leave = member keluar.'),
  template: z.enum(['1', '2']).default('1')
    .describe('1 = glassmorphism, 2 = neo-brutalist.'),
  name: z.string().trim().min(1).max(40)
    .describe('Teks sambutan di baris besar, mis. "Selamat Datang!" atau "Sampai Jumpa!".'),
  subtitle: z.string().trim().max(60).optional()
    .describe('Nama orang yang masuk/keluar, mis. "Amanda Putri".'),
  footer: z.string().trim().max(80).optional()
    .describe('Baris ketiga / info komunitas, mis. "Welcome to Dev Community • 85 Members".'),
  avatar: z.string().url().max(2048).optional()
    .describe('URL avatar (opsional). Tanpa ini template memakai siluet bawaan.'),
  format: z.enum(['png', 'jpeg', 'webp']).default('png'),
  quality: z.coerce.number().int().min(1).max(100).default(92),
});

export type WelcomeQuery = z.infer<typeof WelcomeQuery>;
