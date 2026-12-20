import { z } from 'zod';
import { booleanQuery } from '@shared/utils/booleanQuery.js';

/**
 * Preset finder: given a TikTok video, read its comments and pull out the
 * Alight Motion / Google Drive links creators drop there.
 *
 * Comments rather than the caption on purpose — Indonesian preset creators
 * put the WhatsApp channel and author credit in the caption and bio, and the
 * actual preset in the comments.
 */
export const PresetFinderQuery = z.object({
  url: z
    .string()
    .trim()
    .max(2048)
    .describe('Link video TikTok (https://www.tiktok.com/@user/video/… atau vt.tiktok.com/…).'),
  maxComments: z.coerce
    .number()
    .int()
    .min(10)
    .max(300)
    .default(100)
    .describe('Jumlah komentar yang dibaca (makin banyak, makin mahal).'),
  includeReplies: booleanQuery(false).describe('true = ikutkan balasan komentar.'),
});
export type PresetFinderQuery = z.infer<typeof PresetFinderQuery>;

export const PresetLink = z.object({
  /** alight | drive | youtube | other */
  type: z.string(),
  url: z.string(),
  /** Preset slug or Drive file id, when the link carries one. */
  id: z.string().nullable(),
  /** Comment text that carried the link, trimmed for context. */
  from: z.string(),
  author: z.string().nullable(),
  likes: z.number().int(),
  pinned: z.boolean(),
});
export type PresetLink = z.infer<typeof PresetLink>;

export const PresetFinderResponse = z.object({
  videoUrl: z.string(),
  caption: z.string().nullable(),
  author: z.string().nullable(),
  commentsRead: z.number().int(),
  presets: z.array(PresetLink),
  /** Links that are not presets — WhatsApp channels, credits, "part 2" posts. */
  others: z.array(PresetLink),
});
export type PresetFinderResponse = z.infer<typeof PresetFinderResponse>;
