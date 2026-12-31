import { z } from 'zod';

/**
 * Vision: ask a question about an image.
 *
 * Runs through the project's own OpenAI-compatible router
 * (routergo.rexapi.my.id/v1), the same key the chat personas use. The `heru`
 * alias resolves to deepseek-v4-1-flash-1017; the persona itself lives in the
 * bot's system prompt, not in the alias, so nothing of it leaks in here.
 */
export const VISION_MODES = ['describe', 'ocr', 'both'] as const;

export const VisionQuery = z.object({
  image: z
    .string()
    .trim()
    .max(2048)
    .optional()
    .describe('URL gambar publik, data URI, atau base64 polos. Kosongkan kalau upload file.'),
  prompt: z
    .string()
    .trim()
    .max(600)
    .optional()
    .describe('Pertanyaan bebas tentang gambar. Kalau diisi, `mode` diabaikan.'),
  mode: z
    .enum(VISION_MODES)
    .default('describe')
    .describe('describe = jelaskan isi; ocr = baca teks; both = dua-duanya.'),
  lang: z
    .enum(['id', 'en'])
    .default('id')
    .describe('Bahasa jawaban.'),
  model: z
    .string()
    .trim()
    .max(80)
    .default('heru')
    .describe('Nama model di router. Default "heru".'),
  maxTokens: z.coerce.number().int().min(50).max(2000).default(600),
});
export type VisionQuery = z.infer<typeof VisionQuery>;
