import './setupEnv.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';

// shortProxyUrl() became async in dffae6f. A call site that forgot its await
// put a Promise into the response body, which the response schema serialized
// as "url": {}. Each route below is exercised through its real handler and
// response schema; a missing await now fails the z.string() url check (500 or
// an object where a string is expected) instead of shipping "{}".

const m = vi.hoisted(() => ({
  ytdlpDownloadAudio: vi.fn(),
  getTempDir: vi.fn(() => '/tmp/rex-test'),
  downloadYoutube: vi.fn(),
  vcGenerate: vi.fn(),
  stickerGeneratePack: vi.fn(),
}));

vi.mock('../src/modules/downloaders/youtube/ytdlp.js', () => ({
  ytdlpDownloadAudio: m.ytdlpDownloadAudio,
  getTempDir: m.getTempDir,
}));
vi.mock('../src/modules/downloaders/youtube/youtube.service.js', () => ({
  downloadYoutube: m.downloadYoutube,
}));
vi.mock('../src/modules/makers/vc/vc.service.js', () => ({
  vcService: { generate: m.vcGenerate },
}));
vi.mock('../src/modules/tools/tgsticker/sticker.service.js', () => ({
  stickerService: { generatePack: m.stickerGeneratePack },
}));

process.env.PUBLIC_BASE_URL = 'https://api.test';

const audioResult = {
  title: 'Judul',
  author: 'Uploader',
  thumbnail: null,
  duration: 42,
  filePath: '/tmp/rex-test/clip.mp3',
};

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  // The routes only need these to exist; the limiters themselves are tested
  // elsewhere. Decorating with a no-op keeps this file about the response.
  (app as any).decorate('rateLimit', () => async () => {});
  (app as any).decorate('quota', () => async () => {});

  const youtube = (await import('../src/modules/downloaders/youtube/youtube.routes.js')).default;
  const ytmp3 = (await import('../src/modules/downloaders/youtube/ytmp3.routes.js')).default;
  const ytplay = (await import('../src/modules/downloaders/youtube/ytplay.routes.js')).default;
  const vc = (await import('../src/modules/makers/vc/vc.routes.js')).default;
  const sticker = (await import('../src/modules/tools/tgsticker/sticker.routes.js')).default;

  await app.register(youtube, { prefix: '/api/downloader/youtube' });
  await app.register(ytmp3, { prefix: '/api/downloader/ytmp3' });
  await app.register(ytplay, { prefix: '/api/downloader/ytplay' });
  await app.register(vc, { prefix: '/api/maker/vc' });
  await app.register(sticker, { prefix: '/api/maker/sticker' });
  await app.ready();
  return app;
}

let app: FastifyInstance;

beforeEach(async () => {
  Object.values(m).forEach((fn) => (fn as any).mockReset?.());
  m.getTempDir.mockReturnValue('/tmp/rex-test');
  app = await buildApp();
});

afterEach(async () => {
  await app.close();
});

function expectProxyUrl(url: unknown): void {
  expect(typeof url).toBe('string');
  expect(url as string).toMatch(/^https:\/\/api\.test\//);
}

describe('routes emit a resolved proxy URL', () => {
  it('GET /api/downloader/youtube', async () => {
    m.downloadYoutube.mockResolvedValue({
      title: 'Video',
      author: { name: 'Uploader', username: 'uploader' },
      thumbnail: null,
      duration: 10,
      media: [{ type: 'video', filePath: '/tmp/rex-test/v.mp4', quality: '720p' }],
    });

    const res = await app.inject({
      method: 'GET',
      url: '/api/downloader/youtube/?url=https://www.youtube.com/watch?v=abc',
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Array.isArray(body.data.media)).toBe(true);
    for (const item of body.data.media) expectProxyUrl(item.url);
  });

  it('GET /api/downloader/ytmp3', async () => {
    m.ytdlpDownloadAudio.mockResolvedValue(audioResult);

    const res = await app.inject({
      method: 'GET',
      url: '/api/downloader/ytmp3/?url=https://www.youtube.com/watch?v=abc',
    });

    expect(res.statusCode).toBe(200);
    expectProxyUrl(res.json().data.url);
  });

  it('GET /api/downloader/ytplay', async () => {
    m.ytdlpDownloadAudio.mockResolvedValue(audioResult);

    const res = await app.inject({
      method: 'GET',
      url: '/api/downloader/ytplay/?query=hindia everything u are',
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.source).toBe('search');
    expectProxyUrl(body.data.url);
  });

  it('GET /api/maker/vc', async () => {
    m.vcGenerate.mockResolvedValue({
      filePath: '/tmp/rex-test/vc.mp3',
      format: 'mp3',
      mimeType: 'audio/mpeg',
    });

    const res = await app.inject({
      method: 'GET',
      url: '/api/maker/vc/?audio=https://example.com/a.mp3&effect=robot',
    });

    expect(res.statusCode).toBe(200);
    expectProxyUrl(res.json().data.url);
  });

  it('GET /api/maker/sticker/pack', async () => {
    m.stickerGeneratePack.mockResolvedValue({
      filePath: '/tmp/rex-test/pack.zip',
      mimeType: 'application/zip',
      filename: 'pack.zip',
    });

    const res = await app.inject({
      method: 'GET',
      url: '/api/maker/sticker/pack?input=https://t.me/addstickers/RexTest',
    });

    expect(res.statusCode).toBe(200);
    expectProxyUrl(res.json().data.url);
  });
});
