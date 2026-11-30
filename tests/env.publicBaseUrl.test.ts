import { beforeEach, describe, expect, it, vi } from 'vitest';

// env.ts does `import 'dotenv/config'`, and vi.resetModules() re-runs it, so a
// real .env would refill PUBLIC_BASE_URL after we delete it. Stub dotenv out
// so "unset" means unset.
vi.mock('dotenv/config', () => ({}));

// PUBLIC_BASE_URL has a default (https://rexapi.my.id) so dev setups work
// without configuration. In production that default is dangerous: it would
// silently emit download links and signed proxy tokens pointing at a domain
// we do not control. So production must supply it explicitly.
//
// loadEnv() memoises, so every case reloads the module.

const baseEnv: Record<string, string> = {
  NODE_ENV: 'development',
  LOG_LEVEL: 'silent',
  JWT_SECRET: 'test-secret-test-secret-test-secret-1234',
  JWT_EXPIRES_IN: '1h',
  API_KEY_ENC_KEY: '0'.repeat(64),
  SUPABASE_URL: 'http://localhost',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role',
  USER_DAILY_QUOTA: '1000',
};

async function loadWith(overrides: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(baseEnv)) process.env[k] = v;
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return import('../src/config/env.js');
}

beforeEach(() => {
  delete process.env.PUBLIC_BASE_URL;
});

describe('PUBLIC_BASE_URL validation', () => {
  it('fails to start in production when unset', async () => {
    const { loadEnv } = await loadWith({ NODE_ENV: 'production', PUBLIC_BASE_URL: undefined });

    expect(() => loadEnv()).toThrow(/Invalid environment configuration/);
    expect(() => loadEnv()).toThrow(/PUBLIC_BASE_URL/);
  });

  it('accepts production when set', async () => {
    const { loadEnv } = await loadWith({
      NODE_ENV: 'production',
      PUBLIC_BASE_URL: 'https://api.example.com',
    });

    expect(loadEnv().PUBLIC_BASE_URL).toBe('https://api.example.com');
  });

  it('still works in development without it, falling back to the default', async () => {
    const { loadEnv } = await loadWith({ NODE_ENV: 'development', PUBLIC_BASE_URL: undefined });

    expect(loadEnv().PUBLIC_BASE_URL).toBe('https://rexapi.my.id');
  });

  it('rejects a malformed value in any environment', async () => {
    const { loadEnv } = await loadWith({ NODE_ENV: 'production', PUBLIC_BASE_URL: 'not-a-url' });

    expect(() => loadEnv()).toThrow(/Invalid environment configuration/);
  });
});

describe('SHORTLINK_BASE_URL stays optional', () => {
  // Unlike PUBLIC_BASE_URL this is a *different* host used for short links
  // only, so an unset value is a legitimate configuration, not a mistake.
  it('is not required in production', async () => {
    const { loadEnv } = await loadWith({
      NODE_ENV: 'production',
      PUBLIC_BASE_URL: 'https://api.example.com',
      SHORTLINK_BASE_URL: undefined,
    });

    expect(loadEnv().SHORTLINK_BASE_URL).toBeUndefined();
  });
});
