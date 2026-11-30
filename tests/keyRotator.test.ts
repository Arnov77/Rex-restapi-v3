import './setupEnv.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/shared/errors.js';

// The four rotators now share one skeleton (load keys, round-robin, retry on
// retryable errors, terminal "all keys exhausted" error). Retry rules stay
// per provider, so these tests pin both the helper and each provider's rules.

process.env.GEMINI_API_KEYS = 'g1,g2,g3';
process.env.GROQ_API_KEYS = 'q1,q2';
process.env.SERPAPI_KEYS = 's1,s2';
process.env.BANDELBANGET_API_KEYS = 'b1,b2';

const http = (status: number, message = 'boom') => {
  const err: any = new Error(message);
  err.status = status;
  return err;
};

describe('createRotator', () => {
  beforeEach(() => vi.resetModules());

  it('hands out keys in round-robin order', async () => {
    const { createRotator } = await import('../src/shared/keyRotator.js');
    process.env.GEMINI_API_KEYS = 'a,b,c';
    const rotate = createRotator({
      envVar: 'GEMINI_API_KEYS',
      notConfiguredCode: 'TEST_NOT_CONFIGURED',
      isRetryable: () => true,
      exhausted: (n) => new AppError(429, 'TEST_EXHAUSTED', `${n}`),
    });

    const seen: string[] = [];
    for (let i = 0; i < 4; i++) await rotate(async (k) => void seen.push(k));
    expect(seen).toEqual(['a', 'b', 'c', 'a']);
  });

  it('retries with the next key on a retryable error', async () => {
    const { createRotator } = await import('../src/shared/keyRotator.js');
    process.env.GEMINI_API_KEYS = 'a,b,c';
    const rotate = createRotator({
      envVar: 'GEMINI_API_KEYS',
      notConfiguredCode: 'TEST_NOT_CONFIGURED',
      isRetryable: () => true,
      exhausted: (n) => new AppError(429, 'TEST_EXHAUSTED', `${n}`),
    });

    const keys: string[] = [];
    const out = await rotate(async (k) => {
      keys.push(k);
      if (keys.length < 3) throw http(429);
      return 'ok';
    });

    expect(out).toBe('ok');
    expect(keys).toHaveLength(3);
  });

  it('rethrows a non-retryable error immediately without trying more keys', async () => {
    const { createRotator } = await import('../src/shared/keyRotator.js');
    process.env.GEMINI_API_KEYS = 'a,b,c';
    const rotate = createRotator({
      envVar: 'GEMINI_API_KEYS',
      notConfiguredCode: 'TEST_NOT_CONFIGURED',
      isRetryable: (err) => (err as any).status === 429,
      exhausted: (n) => new AppError(429, 'TEST_EXHAUSTED', `${n}`),
    });

    let calls = 0;
    await expect(
      rotate(async () => {
        calls++;
        throw http(400, 'bad request');
      }),
    ).rejects.toThrow('bad request');
    expect(calls).toBe(1);
  });

  it('throws the provider terminal error when every key is retryable-busy', async () => {
    const { createRotator } = await import('../src/shared/keyRotator.js');
    process.env.GEMINI_API_KEYS = 'a,b';
    const rotate = createRotator({
      envVar: 'GEMINI_API_KEYS',
      notConfiguredCode: 'TEST_NOT_CONFIGURED',
      isRetryable: () => true,
      exhausted: (n) => new AppError(429, 'TEST_EXHAUSTED', `all ${n} failed`),
    });

    await expect(rotate(async () => { throw http(429); })).rejects.toMatchObject({
      code: 'TEST_EXHAUSTED',
      statusCode: 429,
    });
  });

  it('throws 503 when no key is configured', async () => {
    const { createRotator } = await import('../src/shared/keyRotator.js');
    delete process.env.BANDELBANGET_API_KEYS;
    const rotate = createRotator({
      envVar: 'BANDELBANGET_API_KEYS',
      notConfiguredCode: 'TEST_NOT_CONFIGURED',
      isRetryable: () => true,
      exhausted: () => new AppError(429, 'X', 'x'),
    });

    await expect(rotate(async () => 'never')).rejects.toMatchObject({
      code: 'TEST_NOT_CONFIGURED',
      statusCode: 503,
    });
  });
});

describe('per-provider retry rules are unchanged', () => {
  // Keys are cached per module instance, so restore the real lists here.
  beforeEach(() => {
    vi.resetModules();
    process.env.GEMINI_API_KEYS = 'g1,g2,g3';
    process.env.GROQ_API_KEYS = 'q1,q2';
    process.env.SERPAPI_KEYS = 's1,s2';
    process.env.BANDELBANGET_API_KEYS = 'b1,b2';
  });

  const attempts = async (run: (n: number) => Promise<never>, call: (fn: any) => Promise<unknown>) => {
    let calls = 0;
    await call(async () => run(++calls)).catch(() => {});
    return calls;
  };

  it('gemini retries 429/500/503 and 403-denied, not 400', async () => {
    const { withGemini } = await import('../src/shared/geminiRotator.js');

    expect(await attempts(async () => { throw http(500); }, withGemini)).toBe(3);
    expect(await attempts(async () => { throw http(503); }, withGemini)).toBe(3);
    expect(await attempts(async () => { throw http(403, 'permission denied'); }, withGemini)).toBe(3);
    expect(await attempts(async () => { throw http(400, 'bad request'); }, withGemini)).toBe(1);
  });

  it('gemini reports overload when the last key failed with 503', async () => {
    const { withGemini } = await import('../src/shared/geminiRotator.js');

    await expect(withGemini(async () => { throw http(503); })).rejects.toMatchObject({
      code: 'GEMINI_OVERLOADED',
      statusCode: 503,
    });
    await expect(withGemini(async () => { throw http(429); })).rejects.toMatchObject({
      code: 'GEMINI_ALL_KEYS_EXHAUSTED',
      statusCode: 429,
    });
  });

  it('groq retries only 429, not 500', async () => {
    const { withGroq } = await import('../src/shared/groqRotator.js');

    expect(await attempts(async () => { throw http(429); }, withGroq)).toBe(2);
    expect(await attempts(async () => { throw http(500); }, withGroq)).toBe(1);
  });

  it('serpapi retries 401/403/429/5xx, not 400', async () => {
    const { withSerpApi } = await import('../src/shared/serpapiRotator.js');

    expect(await attempts(async () => { throw http(401); }, withSerpApi)).toBe(2);
    expect(await attempts(async () => { throw http(403); }, withSerpApi)).toBe(2);
    expect(await attempts(async () => { throw http(502); }, withSerpApi)).toBe(2);
    expect(await attempts(async () => { throw http(400, 'bad request'); }, withSerpApi)).toBe(1);
  });

  it('bandelbanget retries only 429, and keeps its error code for heru fallback', async () => {
    const { withBandelbanget } = await import('../src/shared/bandelbangetRotator.js');

    expect(await attempts(async () => { throw http(429); }, withBandelbanget)).toBe(2);
    expect(await attempts(async () => { throw http(500); }, withBandelbanget)).toBe(1);

    await expect(withBandelbanget(async () => { throw http(429); })).rejects.toMatchObject({
      code: 'BANDELBANGET_ALL_KEYS_EXHAUSTED',
    });
  });
});

describe('secondsUntilUtcMidnight', () => {
  it('is exported once and measures to the next UTC midnight', async () => {
    const { secondsUntilUtcMidnight } = await import('../src/modules/quota/quota.repo.js');
    const at = new Date(Date.UTC(2026, 0, 1, 23, 59, 0));
    expect(secondsUntilUtcMidnight(at)).toBe(60);
  });
});
