import './setupEnv.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';

// Download links and signed proxy tokens must come from PUBLIC_BASE_URL, not
// from the request. req.host follows X-Forwarded-Host, and Fastify's default
// trustProxy trusts loopback-era hops, so a caller could otherwise make the
// API hand back — and sign — a URL on their own domain.

process.env.PUBLIC_BASE_URL = 'https://api.example.com';

const downloadSoundcloud = vi.fn(async () => ({
  title: 'Track',
  author: { name: 'Artist', username: 'artist' },
  thumbnail: null,
  duration: 120,
  audioUrl: 'https://cdn.example.org/audio.mp3',
}));

vi.mock('../src/plugins/supabase.js', async () => {
  const fp = (await import('fastify-plugin')).default;
  return {
    default: fp(async (app: FastifyInstance) => {
      app.decorate('supabase', { rpc: vi.fn(), from: vi.fn() } as any);
    }, { name: 'supabase' }),
  };
});

vi.mock('../src/modules/downloaders/soundcloud/soundcloud.service.js', () => ({
  downloadSoundcloud: () => downloadSoundcloud(),
}));

const supabasePlugin = (await import('../src/plugins/supabase.js')).default;
const errorHandler = (await import('../src/plugins/errorHandler.js')).default;
const authPlugin = (await import('../src/plugins/auth.js')).default;
const rateLimitPlugin = (await import('../src/plugins/rateLimit.js')).default;
const quotaPlugin = (await import('../src/plugins/quota.js')).default;
const soundcloudRoutes = (await import('../src/modules/downloaders/soundcloud/soundcloud.routes.js')).default;

let app: FastifyInstance;

beforeEach(async () => {
  app = Fastify({
    logger: false,
    // Same value as the app's default: loopback hops are trusted.
    trustProxy: 'loopback,linklocal,uniquelocal',
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(errorHandler);
  await app.register(supabasePlugin);
  await app.register(authPlugin);
  await app.register(rateLimitPlugin);
  await app.register(quotaPlugin);
  await app.register(soundcloudRoutes, { prefix: '/api/downloader/soundcloud' });
  await app.ready();
});

afterEach(async () => {
  if (app) await app.close();
});

describe('download links ignore caller-controlled host headers', () => {
  it('uses PUBLIC_BASE_URL, not a spoofed X-Forwarded-Host', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/downloader/soundcloud?url=https://soundcloud.com/artist/track',
      headers: { 'x-forwarded-host': 'evil.example', host: 'evil.example' },
    });

    expect(res.statusCode).toBe(200);
    const url = res.json().data.url as string;
    expect(url.startsWith('https://api.example.com/p/')).toBe(true);
    expect(url).not.toContain('evil.example');
  });

  it('does not sign a token pointing at the spoofed origin', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/downloader/soundcloud?url=https://soundcloud.com/artist/track',
      headers: { 'x-forwarded-host': 'evil.example' },
    });

    // The signed payload lives behind the short id; the returned URL is the
    // only thing a caller can redirect to, and it must stay on our origin.
    const url = new URL(res.json().data.url as string);
    expect(url.host).toBe('api.example.com');
  });
});
