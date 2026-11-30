import './setupEnv.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';

// The YouTube URL check used a substring regex over the whole string, so any
// URL that merely CONTAINED "youtube.com" passed and was handed to yt-dlp.
// Validation is now an exact hostname comparison.

const downloadYoutube = vi.fn(async (_url: string, _quality?: string) => {
  throw new Error('service must not run for a rejected URL');
});
const ytdlpDownloadAudio = vi.fn(async (_url: string) => {
  throw new Error('service must not run for a rejected URL');
});

vi.mock('../src/modules/downloaders/youtube/youtube.service.js', () => ({
  downloadYoutube: (url: string, quality?: string) => downloadYoutube(url, quality),
}));
vi.mock('../src/modules/downloaders/youtube/ytdlp.js', () => ({
  ytdlpDownloadAudio: (url: string) => ytdlpDownloadAudio(url),
  getTempDir: () => '/tmp',
}));

vi.mock('../src/plugins/supabase.js', async () => {
  const fp = (await import('fastify-plugin')).default;
  return {
    default: fp(async (app: FastifyInstance) => {
      app.decorate('supabase', {
        rpc: vi.fn(async () => ({ data: { allowed: true, used: 1, limit_value: 1000 }, error: null })),
        from: vi.fn(() => ({
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
        })),
      } as any);
    }, { name: 'supabase' }),
  };
});

const supabasePlugin = (await import('../src/plugins/supabase.js')).default;
const errorHandler = (await import('../src/plugins/errorHandler.js')).default;
const authPlugin = (await import('../src/plugins/auth.js')).default;
const rateLimitPlugin = (await import('../src/plugins/rateLimit.js')).default;
const quotaPlugin = (await import('../src/plugins/quota.js')).default;
const youtubeRoutes = (await import('../src/modules/downloaders/youtube/youtube.routes.js')).default;
const ytmp3Routes = await import('../src/modules/downloaders/youtube/ytmp3.routes.js').catch(() => null);

let app: FastifyInstance;

beforeEach(async () => {
  downloadYoutube.mockClear();
  ytdlpDownloadAudio.mockClear();
  app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(errorHandler);
  await app.register(supabasePlugin);
  await app.register(authPlugin);
  await app.register(rateLimitPlugin);
  await app.register(quotaPlugin);
  await app.register(youtubeRoutes, { prefix: '/api/downloader/youtube' });
  if (ytmp3Routes) await app.register(ytmp3Routes.default, { prefix: '/api/downloader/ytmp3' });
  await app.ready();
});

afterEach(async () => {
  if (app) await app.close();
});

// Every one of these passed the old substring regex.
const bypasses = [
  ['query string', 'https://evil.example/?youtube.com'],
  ['suffix host', 'https://youtube.com.evil.example/watch?v=x'],
  ['userinfo', 'https://youtube.com@evil.example/x'],
  ['fragment', 'https://evil.example/#youtube.com'],
  ['path segment', 'https://evil.example/youtube.com/watch'],
];

describe('YouTube URL validation', () => {
  it.each(bypasses)('rejects a non-YouTube URL via %s', async (_label, url) => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/downloader/youtube',
      query: { url },
    });

    expect(res.statusCode).toBe(400);
    expect(downloadYoutube).not.toHaveBeenCalled();
  });

  it.each(bypasses)('rejects a non-YouTube URL on the mp3 route via %s', async (_label, url) => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/downloader/ytmp3',
      query: { url },
    });

    expect(res.statusCode).toBe(400);
    expect(ytdlpDownloadAudio).not.toHaveBeenCalled();
  });

  it.each([
    'https://youtube.com/watch?v=x',
    'https://www.youtube.com/watch?v=x',
    'https://m.youtube.com/watch?v=x',
    'https://youtu.be/abc',
    'https://www.youtube-nocookie.com/embed/x',
  ])('still accepts %s', async (url) => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/downloader/youtube',
      query: { url },
    });

    // Validation passed; the stubbed service then throws, which is a 5xx —
    // the point is that it is NOT the 400 from the schema.
    expect(res.statusCode).not.toBe(400);
    expect(downloadYoutube).toHaveBeenCalledOnce();
  });
});
