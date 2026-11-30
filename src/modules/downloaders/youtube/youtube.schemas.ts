import { z } from 'zod';

/**
 * Exact hostname match for YouTube. A substring test on the whole URL is a
 * bypass: `evil.example/?youtube.com`, `youtube.com.evil.example` and the
 * userinfo form `youtube.com@evil.example` all passed it while pointing
 * somewhere else. Same approach as ttmp3's isTiktokHost.
 */
export function isYoutubeHost(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return (
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'youtu.be' ||
      host.endsWith('.youtu.be') ||
      host === 'youtube-nocookie.com' ||
      host.endsWith('.youtube-nocookie.com')
    );
  } catch {
    return false;
  }
}

export const YoutubeQuery = z.object({
  url: z.string().url().refine(isYoutubeHost, { message: 'Must be a valid YouTube URL' }),
  quality: z.enum(['1080', '720', '480', '360']).default('720').optional(),
});
export type YoutubeQuery = z.infer<typeof YoutubeQuery>;

const MediaItem = z.object({
  type: z.enum(['video', 'audio']),
  url: z.string(),
  quality: z.string().optional(),
});

export const YoutubeResponse = z.object({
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
  }),
});
