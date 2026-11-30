import './setupEnv.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';

// The daily quota counter is a database write, and the per-minute rate
// limiter must reject BEFORE it. Otherwise a throttled request still burns
// quota (and its DB round-trip). Driven through the real brat route so the
// preHandler order under test is the one that actually ships.

const rpcCalls: string[] = [];
const rpcMock = vi.fn(async (name: string) => {
  rpcCalls.push(name);
  if (name === 'increment_usage') {
    return { data: [{ allowed: true, used: 1, limit_value: 100 }], error: null };
  }
  // rate_limit_hit → blocked
  return { data: [{ allowed: false, count: 6, reset_at: new Date(Date.now() + 60_000) }], error: null };
});

vi.mock('../src/plugins/supabase.js', async () => {
  const fp = (await import('fastify-plugin')).default;
  return {
    default: fp(async (app: FastifyInstance) => {
      app.decorate('supabase', { rpc: rpcMock, from: vi.fn() } as any);
    }, { name: 'supabase' }),
  };
});

const supabasePlugin = (await import('../src/plugins/supabase.js')).default;
const errorHandler = (await import('../src/plugins/errorHandler.js')).default;
const authPlugin = (await import('../src/plugins/auth.js')).default;
const rateLimitPlugin = (await import('../src/plugins/rateLimit.js')).default;
const quotaPlugin = (await import('../src/plugins/quota.js')).default;
const bratRoutes = (await import('../src/modules/makers/brat/brat.routes.js')).default;

let app: FastifyInstance;

beforeEach(async () => {
  rpcCalls.length = 0;
  app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(errorHandler);
  await app.register(supabasePlugin);
  await app.register(authPlugin);
  await app.register(rateLimitPlugin);
  await app.register(quotaPlugin);
  await app.register(bratRoutes, { prefix: '/api/brat' });
  await app.ready();
});

afterEach(async () => {
  if (app) await app.close();
});

describe('rate limit runs before quota', () => {
  it('rejects a throttled request without incrementing the daily quota', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/brat?text=hi' });

    expect(res.statusCode).toBe(429);
    expect(rpcCalls).toContain('rate_limit_hit');
    expect(rpcCalls).not.toContain('increment_usage');
  });
});
