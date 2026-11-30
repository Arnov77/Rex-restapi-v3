import './setupEnv.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';

// /api/me/* used one limiter (5/min, keyed by IP) shared by all 8 routes. One
// dashboard load makes 2 calls, so two loads exhausted the budget, and every
// account behind one office/NAT IP shared the same bucket.
//
// Buckets are asserted through the repo's `hit()` key: read routes must key by
// user, and separate users on one IP must not share a bucket.

const USER_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const USER_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const IP = '203.0.113.7';

const buckets: string[] = [];
const rateLimitRepoMock = {
  hit: vi.fn(async (bucket: string) => {
    buckets.push(bucket);
    return { allowed: true, count: 1, resetAt: new Date(Date.now() + 60_000) };
  }),
  gc: vi.fn().mockResolvedValue(0),
};

const usersRepoMock = {
  findById: vi.fn(),
  publicView: vi.fn((rec: any) => {
    const { passwordHash, providerId: _p, passwordChangedAt: _c, ...rest } = rec;
    return { ...rest, hasPassword: passwordHash !== null };
  }),
};

const apiKeysRepoMock = {
  findByHash: vi.fn(),
  findById: vi.fn(),
  touch: vi.fn().mockResolvedValue(undefined),
};

vi.mock('../src/plugins/supabase.js', async () => {
  const fp = (await import('fastify-plugin')).default;
  return {
    default: fp(async (app: FastifyInstance) => {
      app.decorate('supabase', {
        rpc: vi.fn(async () => ({ data: { count: 0 }, error: null })),
        from: vi.fn(() => ({
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          maybeSingle: vi.fn().mockResolvedValue({ data: { count: 0 }, error: null }),
        })),
      } as any);
    }, { name: 'supabase' }),
  };
});

vi.mock('../src/modules/auth/users.repo.js', () => ({ usersRepo: () => usersRepoMock }));
vi.mock('../src/modules/apiKeys/apiKeys.repo.js', () => ({ apiKeysRepo: () => apiKeysRepoMock }));
vi.mock('../src/modules/rateLimit/rateLimit.repo.js', () => ({ rateLimitRepo: () => rateLimitRepoMock }));

const supabasePlugin = (await import('../src/plugins/supabase.js')).default;
const errorHandler = (await import('../src/plugins/errorHandler.js')).default;
const authPlugin = (await import('../src/plugins/auth.js')).default;
const rateLimitPlugin = (await import('../src/plugins/rateLimit.js')).default;
const meRoutes = (await import('../src/modules/me/me.routes.js')).default;

const env = process.env;
let app: FastifyInstance;

function makeJwt(sub: string): string {
  return jwt.sign({ sub, type: 'access' }, env.JWT_SECRET as string, { expiresIn: '1h' });
}

beforeEach(async () => {
  buckets.length = 0;
  rateLimitRepoMock.hit.mockClear();
  apiKeysRepoMock.findById.mockImplementation(async (id: string) => ({
    id,
    name: 'default',
    keyHash: 'h'.repeat(64),
    keyEncrypted: null,
    tier: 'user',
    dailyLimit: 1000,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: null,
    lastUsedAt: null,
    revoked: false,
    revokedAt: null,
  }));
  usersRepoMock.findById.mockImplementation(async (id: string) => ({
    id,
    username: id === USER_A ? 'alice' : 'bob',
    displayName: null,
    email: `${id}@example.com`,
    apiKeyId: `key-${id}`,
    createdAt: '2026-01-01T00:00:00Z',
    lastLoginAt: null,
    provider: 'local',
    providerId: null,
    passwordHash: await bcrypt.hash('secret123', 4),
    passwordChangedAt: null,
  }));

  app = Fastify({ logger: false, trustProxy: 'loopback,linklocal,uniquelocal' })
    .withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(errorHandler);
  await app.register(supabasePlugin);
  await app.register(authPlugin);
  await app.register(rateLimitPlugin);
  await app.register(meRoutes, { prefix: '/api/me' });
  await app.ready();
});

afterEach(async () => {
  if (app) await app.close();
});

const read = (path: string, user: string) =>
  app.inject({
    method: 'GET',
    url: `/api/me${path}`,
    headers: { authorization: `Bearer ${makeJwt(user)}`, 'x-forwarded-for': IP },
  });

describe('/api/me rate limiting', () => {
  it('lets repeated dashboard loads through instead of sharing one 5/min budget', async () => {
    // Two loads = 4 calls: profile + usage each time.
    for (let i = 0; i < 2; i++) {
      expect((await read('/', USER_A)).statusCode).toBe(200);
      expect((await read('/usage', USER_A)).statusCode).toBe(200);
    }
    // Every call was counted, and under the same per-user bucket (not per-IP).
    expect(buckets.length).toBe(4);
    expect(new Set(buckets).size).toBe(1);
    expect(buckets[0]).toContain(USER_A);
    expect(buckets[0]).not.toContain(IP);
  });

  it('does not pool accounts that share one IP', async () => {
    await read('/', USER_A);
    await read('/', USER_B);

    expect(buckets.length).toBe(2);
    expect(buckets[0]).not.toBe(buckets[1]);
  });

  it('keeps a tighter budget on password-confirming writes', async () => {
    await read('/', USER_A);
    const readBucket = buckets[0]!;
    const readLimit = Number(
      (await read('/', USER_A)).headers['ratelimit-limit'],
    );

    buckets.length = 0;
    await app.inject({
      method: 'POST',
      url: '/api/me/password/change',
      headers: { authorization: `Bearer ${makeJwt(USER_A)}`, 'x-forwarded-for': IP },
      payload: { currentPassword: 'secret123', newPassword: 'newsecret123' },
    });
    const writeBucket = buckets[0]!;
    const writeLimit = Number(
      (
        await app.inject({
          method: 'POST',
          url: '/api/me/password/change',
          headers: { authorization: `Bearer ${makeJwt(USER_A)}`, 'x-forwarded-for': IP },
          payload: { currentPassword: 'secret123', newPassword: 'newsecret123' },
        })
      ).headers['ratelimit-limit'],
    );

    expect(writeBucket).not.toBe(readBucket);
    expect(writeLimit).toBeLessThan(readLimit);
  });
});
