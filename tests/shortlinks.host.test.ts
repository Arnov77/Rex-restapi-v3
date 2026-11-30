import './setupEnv.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import jwt from 'jsonwebtoken';

// Short-link URLs fall back to a request-derived origin when
// SHORTLINK_BASE_URL is unset. req.hostname follows X-Forwarded-Host, and
// Fastify's default trustProxy trusts loopback hops, so a spoofed header could
// make the API hand back a shortlink on the caller's domain.

delete process.env.SHORTLINK_BASE_URL;
process.env.PUBLIC_BASE_URL = 'https://api.example.com';

const USER_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

const shortlinksServiceMock = {
  create: vi.fn(async () => ({
    id: 'abc12345',
    slug: 'abc12345',
    url: 'https://example.org/target',
    clicks: 0,
    created_at: '2026-01-01T00:00:00Z',
    expires_at: null,
  })),
  list: vi.fn(async () => []),
};

vi.mock('../src/modules/tools/shortlinks/shortlinks.service.js', () => ({
  shortlinksService: () => shortlinksServiceMock,
}));

const usersRepoMock = {
  findById: vi.fn(async () => ({
    id: USER_ID,
    username: 'alice',
    displayName: null,
    email: 'alice@example.com',
    apiKeyId: null,
    createdAt: '2026-01-01T00:00:00Z',
    lastLoginAt: null,
    provider: 'local',
    providerId: null,
    passwordHash: 'x',
    passwordChangedAt: null,
  })),
  publicView: vi.fn((rec: any) => {
    const { passwordHash: _p, providerId: _pr, passwordChangedAt: _pc, ...rest } = rec;
    return { ...rest, hasPassword: true };
  }),
};
const apiKeysRepoMock = { findByHash: vi.fn(), findById: vi.fn() };
vi.mock('../src/modules/auth/users.repo.js', () => ({ usersRepo: () => usersRepoMock }));
vi.mock('../src/modules/apiKeys/apiKeys.repo.js', () => ({ apiKeysRepo: () => apiKeysRepoMock }));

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
const shortlinksRoutes = (await import('../src/modules/tools/shortlinks/shortlinks.routes.js')).default;

const env = process.env;
let app: FastifyInstance;

function makeJwt(): string {
  return jwt.sign({ sub: USER_ID, type: 'access' }, env.JWT_SECRET as string, { expiresIn: '1h' });
}

beforeEach(async () => {
  app = Fastify({
    logger: false,
    // Mirrors the app default: loopback hops are trusted.
    trustProxy: 'loopback,linklocal,uniquelocal',
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(errorHandler);
  await app.register(supabasePlugin);
  await app.register(authPlugin);
  await app.register(rateLimitPlugin);
  await app.register(shortlinksRoutes, { prefix: '/api/tools/shortlink' });
  await app.ready();
});

afterEach(async () => {
  if (app) await app.close();
});

describe('shortlink URLs ignore caller-controlled host headers', () => {
  it('does not use a spoofed X-Forwarded-Host when SHORTLINK_BASE_URL is unset', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/tools/shortlink',
      headers: {
        authorization: `Bearer ${makeJwt()}`,
        'x-forwarded-host': 'evil.example',
        host: 'evil.example',
      },
      payload: { url: 'https://example.org/target' },
    });

    expect(res.statusCode).toBe(200);
    const shortUrl = res.json().data.short_url as string;
    expect(shortUrl).toBe('https://api.example.com/s/abc12345');
    expect(shortUrl).not.toContain('evil.example');
  });

});
