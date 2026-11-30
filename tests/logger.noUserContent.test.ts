import './setupEnv.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.SERPAPI_KEYS = 'test-key';
process.env.GEMINI_API_KEYS = 'test-key';

// User content and upstream response bodies used to be printed with
// console.log/console.error, which writes straight to pm2-out.log and bypasses
// the pino logger. These tests pin that the rotators log through the injected
// app logger, and that the provider's error body never appears in the record.

const { warn, log } = vi.hoisted(() => {
  const warn = vi.fn();
  return { warn, log: { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() } };
});

const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});

const boom = () => {
  const err: any = new Error('quota exceeded for project 123');
  err.status = 429;
  // Real provider errors carry a body that can echo the request content.
  err.body = '{"prompt":"my private diary entry","image":"BASE64SECRET"}';
  err.errorDetails = [{ message: 'user prompt: my private diary entry' }];
  return err;
};

beforeEach(async () => {
  warn.mockClear();
  consoleError.mockClear();
  consoleLog.mockClear();
  vi.resetModules();
  const { initLogger } = await import('../src/shared/logger.js');
  initLogger(log as any);
});

describe('rotators log through the app logger', () => {
  it('gemini logs message/status only, never the provider body', async () => {
    const { withGemini } = await import('../src/shared/geminiRotator.js');

    await expect(
      withGemini(async () => {
        throw boom();
      }),
    ).rejects.toThrow();

    expect(warn).toHaveBeenCalled();
    const payload = JSON.stringify(warn.mock.calls);
    expect(payload).not.toContain('my private diary entry');
    expect(payload).not.toContain('BASE64SECRET');
    // The useful part is still there.
    expect(payload).toContain('quota exceeded');
  });

  it('serpapi logs message/status only, never the provider body', async () => {
    const { withSerpApi } = await import('../src/shared/serpapiRotator.js');

    await expect(
      withSerpApi(async () => {
        throw boom();
      }),
    ).rejects.toThrow();

    expect(warn).toHaveBeenCalled();
    const payload = JSON.stringify(warn.mock.calls);
    expect(payload).not.toContain('my private diary entry');
    expect(payload).not.toContain('BASE64SECRET');
  });

  it('does not fall back to console.*', async () => {
    const { withGemini } = await import('../src/shared/geminiRotator.js');
    await withGemini(async () => {
      throw boom();
    }).catch(() => {});

    expect(consoleError).not.toHaveBeenCalled();
    expect(consoleLog).not.toHaveBeenCalled();
  });
});

describe('upstreamErrorSummary', () => {
  it('keeps only a bounded message and status', async () => {
    const { upstreamErrorSummary } = await import('../src/shared/logger.js');
    const summary = upstreamErrorSummary(boom());

    expect(summary).toEqual({ message: 'quota exceeded for project 123', status: 429 });
    expect(Object.keys(summary).sort()).toEqual(['message', 'status']);
  });
});
