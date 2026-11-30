import './setupEnv.js';
import { describe, expect, it, vi } from 'vitest';
import { PagePool } from '../src/shared/browser/pagePool.js';

// A cold pool under a burst must never create more contexts than its size.
// The size check and the push used to be separated by `await createSlot()`,
// so every caller in the burst passed the check before any push landed.

function makeBrowser(createDelayMs = 5) {
  return {
    newContext: vi.fn(
      () => new Promise((resolve) => setTimeout(() => resolve({ close: vi.fn() }), createDelayMs)),
    ),
  } as any;
}

describe('PagePool burst behaviour', () => {
  it('creates at most `size` contexts for a cold burst of concurrent acquires', async () => {
    const browser = makeBrowser();
    const pool = new PagePool({ size: 4, acquireTimeoutMs: 50 });
    pool.attach(browser);

    const results = await Promise.allSettled(
      Array.from({ length: 30 }, () => pool.acquire()),
    );

    // 4 get a slot, the rest queue and time out at 50 ms.
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(4);
    expect(browser.newContext).toHaveBeenCalledTimes(4);
    expect(pool.stats).toMatchObject({ created: 4 });
  });

  it('releases the creation reservation when newContext fails', async () => {
    const browser = makeBrowser();
    browser.newContext.mockRejectedValueOnce(new Error('boom'));
    const pool = new PagePool({ size: 1, acquireTimeoutMs: 50 });
    pool.attach(browser);

    await expect(pool.acquire()).rejects.toThrow('boom');
    // The failed attempt must not permanently consume the single slot.
    const slot = await pool.acquire();
    expect(slot).toBeTruthy();
  });
});
