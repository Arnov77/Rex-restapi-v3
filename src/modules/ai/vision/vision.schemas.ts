import { z } from 'zod';

/**
 * Vision: ask a question about an image.
 *
 * Runs through the project's own OpenAI-compatible router
 * (routergo.rexapi.my.id/v1), the same key the chat personas use. The `heru`
 * alias resolves to deepseek-v4-1-flash-1017; the persona itself lives in the
 * bot's system prompt, not in the alias, so nothing of it leaks in here.
 *
 * The model is fixed on purpose: callers want an answer, not a model menu, and
 * an open field invites requests the deployment is not paid for.
 */
export const VISION_MODES = ['describe', 'ocr', 'both'] as const;

/** Single place to change when the router's alias moves. */
export const VISION_MODEL = 'heru';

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
  lang: z.enum(['id', 'en']).default('id').describe('Bahasa jawaban.'),
});
export type VisionQuery = z.infer<typeof VisionQuery>;
