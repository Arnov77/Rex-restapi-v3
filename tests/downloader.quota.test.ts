import './setupEnv.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';

// Downloaders and image generation were the most expensive endpoints and had
// no daily quota (mediafire/facebook/twitch/youtube/tiktok/instagram/twitter
// had no limiter at all). Pin that the public entry point now rejects on both
// limits before the expensive service is ever called.

const rpcCalls: string[] = [];
let rateLimitAllowed = true;
let quotaAllowed = true;

const rpcMock = vi.fn(async (name: string) => {
  rpcCalls.push(name);
  if (name === 'increment_usage') {
    return { data: [{ allowed: quotaAllowed, used: 1, limit_value: 1000 }], error: null };
  }
  return {
    data: [{ allowed: rateLimitAllowed, count: 1, reset_at: new Date(Date.now() + 60_000) }],
    error: null,
  };
});

vi.mock('../src/plugins/supabase.js', async () => {
  const fp = (await import('fastify-plugin')).default;
  return {
    default: fp(async (app: FastifyInstance) => {
      app.decorate('supabase', { rpc: rpcMock, from: vi.fn() } as any);
    }, { name: 'supabase' }),
  };
});

const downloadSpy = vi.fn(async (_url: string, _quality?: string) => {
  void _url;
  void _quality;
  throw new Error('downloadYoutube must not run for a rejected request');
});
vi.mock('../src/modules/downloaders/youtube/youtube.service.js', () => ({
  downloadYoutube: (url: string, quality?: string) => downloadSpy(url, quality),
}));

const supabasePlugin = (await import('../src/plugins/supabase.js')).default;
const errorHandler = (await import('../src/plugins/errorHandler.js')).default;
const authPlugin = (await import('../src/plugins/auth.js')).default;
const rateLimitPlugin = (await import('../src/plugins/rateLimit.js')).default;
const quotaPlugin = (await import('../src/plugins/quota.js')).default;
const youtubeRoutes = (await import('../src/modules/downloaders/youtube/youtube.routes.js')).default;

let app: FastifyInstance;

beforeEach(async () => {
  rpcCalls.length = 0;
  rateLimitAllowed = true;
  quotaAllowed = true;
  downloadSpy.mockClear();
  app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(errorHandler);
  await app.register(supabasePlugin);
  await app.register(authPlugin);
  await app.register(rateLimitPlugin);
  await app.register(quotaPlugin);
  await app.register(youtubeRoutes, { prefix: '/api/downloader/youtube' });
  await app.ready();
});

afterEach(async () => {
  if (app) await app.close();
});

describe('downloader quota', () => {
  it('rejects a throttled request before it can consume quota', async () => {
    rateLimitAllowed = false;
    const res = await app.inject({
      method: 'GET',
      url: '/api/downloader/youtube?url=https://youtube.com/watch?v=x',
    });

    expect(res.statusCode).toBe(429);
    expect(rpcCalls).not.toContain('increment_usage');
    expect(downloadSpy).not.toHaveBeenCalled();
  });

  it('rejects when the daily quota is exhausted, without starting the download', async () => {
    quotaAllowed = false;
    const res = await app.inject({
      method: 'GET',
      url: '/api/downloader/youtube?url=https://youtube.com/watch?v=x',
    });

    expect(res.statusCode).toBe(429);
    expect(rpcCalls).toContain('increment_usage');
    expect(downloadSpy).not.toHaveBeenCalled();
  });
});
