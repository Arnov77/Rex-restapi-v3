import { z } from 'zod';

/** YouTube channel lookup — reads the public channel page. */
export const YoutubeStalkQuery = z.object({
  channel: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe('Handle channel (mis. @MrBeast), ID channel (UC...), atau URL channel YouTube'),
});
export type YoutubeStalkQuery = z.infer<typeof YoutubeStalkQuery>;

export const YoutubeStalkResponse = z.object({
  channelId: z.string(),
  handle: z.string().nullable(),
  title: z.string(),
  description: z.string(),
  profileUrl: z.string(),
  avatarUrl: z.string().nullable(),
  bannerUrl: z.string().nullable(),
  subscribers: z.number().int().nullable(),
  subscribersText: z.string().nullable(),
  videos: z.number().int().nullable(),
  views: z.number().int().nullable(),
  viewsText: z.string().nullable(),
  isVerified: z.boolean(),
  joinedAt: z.string().nullable(),
  country: z.string().nullable(),
  links: z.array(z.string()),
});
export type YoutubeStalkResponse = z.infer<typeof YoutubeStalkResponse>;
