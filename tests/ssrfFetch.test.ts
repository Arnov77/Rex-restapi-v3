import './setupEnv.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

// ssrfSafeFetch must validate every redirect hop, not just the first URL:
// a public host that 30x-redirects to an internal address is the whole
// reason the guard follows redirects manually.

const publicHost = async () => [{ address: '93.184.216.34' }];

describe('ssrfSafeFetch', () => {
  afterEach(() => vi.restoreAllMocks());

  it('re-validates the redirect target and blocks a private hop', async () => {
    vi.doMock('node:dns/promises', () => ({ default: { lookup: publicHost } }));
    vi.resetModules();
    const { ssrfSafeFetch } = await import('../src/shared/utils/ssrfFetch.js');

    // First hop is public and answers 302 → metadata endpoint.
    vi.stubGlobal('fetch', async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      }),
    );

    await expect(ssrfSafeFetch('https://example.com/a')).rejects.toThrow(
      /private or reserved IP address/,
    );
    vi.unstubAllGlobals();
  });

  it('follows a redirect to another public host', async () => {
    vi.doMock('node:dns/promises', () => ({ default: { lookup: publicHost } }));
    vi.resetModules();
    const { ssrfSafeFetch } = await import('../src/shared/utils/ssrfFetch.js');

    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: URL) => {
      urls.push(url.toString());
      if (urls.length === 1) {
        return new Response(null, { status: 301, headers: { location: 'https://example.com/b' } });
      }
      return new Response('ok', { status: 200 });
    });

    const res = await ssrfSafeFetch('https://example.com/a');
    expect(res.status).toBe(200);
    expect(urls).toEqual(['https://example.com/a', 'https://example.com/b']);
    vi.unstubAllGlobals();
  });
});
