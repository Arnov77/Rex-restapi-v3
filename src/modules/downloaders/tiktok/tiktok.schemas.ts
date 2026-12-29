import { z } from 'zod';

export const TiktokQuery = z.object({
  url: z.string().url().refine(
    (u) => /tiktok\.com|vm\.tiktok\.com|vt\.tiktok\.com/i.test(u),
    { message: 'Must be a valid TikTok URL' },
  ),
});
export type TiktokQuery = z.infer<typeof TiktokQuery>;

const MediaItem = z.object({
  type: z.enum(['video', 'audio', 'image']),
  url: z.string(),
  quality: z.string().optional(),
});

/**
 * Extra fields come from yt-dlp, which reads the post through the session
 * cookies. The Apify fallback fills whatever it can, so every field here is
 * nullable rather than required.
 */
export const TiktokResponse = z.object({
  ok: z.literal(true),
  data: z.object({
    title: z.string(),
    author: z.object({
      name: z.string(),
      username: z.string(),
    }),
    thumbnail: z.string().nullable(),
    duration: z.number().nullable(),
    media: z.array(MediaItem),
    // Added: engagement and post details.
    id: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    uploadDate: z.string().nullable().optional(),
    views: z.number().nullable().optional(),
    likes: z.number().nullable().optional(),
    comments: z.number().nullable().optional(),
    shares: z.number().nullable().optional(),
    music: z.string().nullable().optional(),
    width: z.number().nullable().optional(),
    height: z.number().nullable().optional(),
  }),
});
