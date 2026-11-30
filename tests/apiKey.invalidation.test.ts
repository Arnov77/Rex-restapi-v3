import './setupEnv.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';

// A rotated-out or deleted key must stop authenticating immediately. The auth
// hot path memoises positive key lookups for API_KEY_CACHE_TTL_SEC (30s by
// default), so the mutation routes have to invalidate that entry — otherwise
// the old secret keeps working until the TTL expires.

const USER_ID = '11111111-1111-1111-1111-111111111111';
const KEY_ID = '22222222-2222-2222-2222-222222222222';
const OLD_PLAINTEXT = 'rex_' + 'a'.repeat(40);

let currentHash = '';

const usersRepoMock = {
  findById: vi.fn(),
  findByEmail: vi.fn(),
  findByUsername: vi.fn(),
  insert: vi.fn(),
  touchLogin: vi.fn(),
  setApiKeyId: vi.fn(),
  setPasswordHash: vi.fn(),
  rotatePassword: vi.fn().mockResolvedValue(undefined),
  remove: vi.fn(),
  publicView: vi.fn((rec: any) => {
    const { passwordHash, providerId: _p, passwordChangedAt: _c, ...rest } = rec;
    return { ...rest, hasPassword: passwordHash !== null };
  }),
};

const apiKeysRepoMock = {
  findByHash: vi.fn(),
  findById: vi.fn(),
  insert: vi.fn(),
  list: vi.fn(),
  revoke: vi.fn(),
  update: vi.fn(),
  rotateHash: vi.fn(),
  touch: vi.fn().mockResolvedValue(undefined),
  publicView: vi.fn((rec: any) => {
    const { keyHash: _h, keyEncrypted: _e, ...rest } = rec;
    return rest;
  }),
};

const rateLimitRepoMock = {
  hit: vi.fn().mockResolvedValue({ allowed: true, count: 1, resetAt: new Date(Date.now() + 60_000) }),
  gc: vi.fn().mockResolvedValue(0),
};

vi.mock('../src/plugins/supabase.js', async () => {
  const fp = (await import('fastify-plugin')).default;
  return {
    default: fp(async (app: FastifyInstance) => {
      app.decorate('supabase', {
        from: vi.fn(() => ({ select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), delete: vi.fn().mockReturnThis(), update: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }) })),
        rpc: vi.fn(async () => ({ data: [{ allowed: true, used: 0, limit_value: 1000 }], error: null })),
        auth: { admin: { deleteUser: vi.fn(async () => ({ error: null })) } },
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
const { hashApiKey } = await import('../src/modules/apiKeys/apiKeys.crypto.js');

const env = process.env;

function userRecord() {
  return {
    id: USER_ID,
    username: 'arnov',
    displayName: null,
    email: 'arnov@example.com',
    apiKeyId: KEY_ID,
    createdAt: '2026-01-01T00:00:00Z',
    lastLoginAt: null,
    provider: 'local',
    providerId: null,
    passwordHash: '',
    passwordChangedAt: null,
  };
}

function keyRecord(hash: string) {
  return {
    id: KEY_ID,
    name: 'default',
    keyHash: hash,
    keyEncrypted: null,
    tier: 'user' as const,
    dailyLimit: 1000,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: null,
    lastUsedAt: null,
    revoked: false,
    revokedAt: null,
  };
}

function makeJwt(): string {
  return jwt.sign({ sub: USER_ID, type: 'access' }, env.JWT_SECRET as string, { expiresIn: '1h' });
}

let app: FastifyInstance;

beforeEach(async () => {
  vi.clearAllMocks();
  currentHash = hashApiKey(OLD_PLAINTEXT);
  const user = userRecord();
  user.passwordHash = await bcrypt.hash('secret123', 4);

  usersRepoMock.findById.mockResolvedValue(user);
  usersRepoMock.remove.mockResolvedValue(undefined);
  apiKeysRepoMock.findByHash.mockImplementation(async (h: string) =>
    h === currentHash ? keyRecord(currentHash) : null,
  );
  apiKeysRepoMock.findById.mockImplementation(async () => keyRecord(currentHash));
  // Rotation replaces the stored hash — the old secret no longer resolves.
  apiKeysRepoMock.rotateHash.mockImplementation(async () => {
    currentHash = hashApiKey('rex_' + 'b'.repeat(40));
    return keyRecord(currentHash);
  });
  apiKeysRepoMock.revoke.mockImplementation(async () => {
    currentHash = '<revoked-and-gone>';
    return keyRecord(currentHash);
  });
  rateLimitRepoMock.hit.mockResolvedValue({ allowed: true, count: 1, resetAt: new Date(Date.now() + 60_000) });

  app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(errorHandler);
  await app.register(supabasePlugin);
  await app.register(authPlugin);
  await app.register(rateLimitPlugin);
  await app.register(meRoutes, { prefix: '/api/me' });
  // Probe: echoes the resolved API key, so the assertion only covers the auth
  // path. /api/me itself requires a JWT, not a key.
  app.get('/probe', async (req) => ({ id: req.apiKey?.id ?? null }));
  await app.ready();
});

afterEach(async () => {
  if (app) await app.close();
});

// The probe echoes req.apiKey: null means the cache no longer vouches for the
// old secret. A rejected key throws 401 before the handler runs.
const probe = () => app.inject({ method: 'GET', url: '/probe', headers: { 'x-api-key': OLD_PLAINTEXT } });
const probeWorks = async () => {
  const res = await probe();
  return res.statusCode === 200 && res.json().id === KEY_ID;
};

describe('key invalidation', () => {
  it('stops accepting the old key immediately after regenerate', async () => {
    // Prime the auth cache: the old key authenticates once.
    expect(await probeWorks()).toBe(true);

    const res = await app.inject({
      method: 'POST',
      url: '/api/me/key/regenerate',
      headers: { authorization: `Bearer ${makeJwt()}` },
      payload: { password: 'secret123' },
    });
    expect(res.statusCode).toBe(200);

    // No TTL wait: the cached record must be gone, so the old secret dies now.
    expect(await probeWorks()).toBe(false);
  });

  it('stops accepting the key immediately after the account is deleted', async () => {
    expect(await probeWorks()).toBe(true);

    const res = await app.inject({
      method: 'POST',
      url: '/api/me/delete',
      headers: { authorization: `Bearer ${makeJwt()}` },
      payload: { password: 'secret123' },
    });
    expect(res.statusCode).toBe(200);

    expect(await probeWorks()).toBe(false);
  });
});
