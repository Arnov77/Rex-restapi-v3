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

/** Response for the audio-only YouTube routes (ytmp3 / ytplay). */
export const YoutubeAudioResponse = z.object({
  ok: z.literal(true),
  data: z.object({
    title: z.string(),
    author: z.string(),
    // Signed proxy URL. Typed as a plain string: a Promise here would mean a
    // missing await, which must fail at compile time, not serialize as {}.
    url: z.string(),
    format: z.literal('mp3'),
  }),
});

/** Response for ytplay, which also echoes how the query was interpreted. */
export const YtPlayResponse = YoutubeAudioResponse.extend({
  data: YoutubeAudioResponse.shape.data.extend({
    thumbnail: z.string().nullable(),
    duration: z.number().nullable(),
    source: z.enum(['url', 'search']),
  }),
});

/** Response for the YouTube video route: a single media entry. */
export const YoutubeVideoResponse = z.object({
  ok: z.literal(true),
  data: z.object({
    title: z.string(),
    author: z.object({ name: z.string(), username: z.string() }),
    thumbnail: z.string().nullable(),
    duration: z.number().nullable(),
    media: z.array(
      z.object({ type: z.literal('video'), url: z.string(), quality: z.string().optional() }),
    ),
  }),
});
