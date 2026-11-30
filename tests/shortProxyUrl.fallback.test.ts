import './setupEnv.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// If the short-link store cannot be written, the download must still work:
// shortProxyUrl falls back to the stateless /api/downloader/proxy?t=<token>
// URL and warns, rather than failing the whole request on a side-table outage.

const warn = vi.fn();

/** A client whose every call fails, as a broken/unmigrated DB would. */
const failingClient = () => ({
  from: () => ({
    insert: async () => ({ error: { code: 'XX000', message: 'db down' } }),
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'db down' } }) }) }),
    delete: () => ({ lt: async () => ({ error: { message: 'db down' } }) }),
  }),
}) as any;

beforeEach(async () => {
  warn.mockClear();
  vi.resetModules();
  const store = await import('../src/modules/downloaders/_proxy/short-store.js');
  store.resetShortStore();
  store.initShortStore(failingClient(), { warn });
});

describe('shortProxyUrl fallback', () => {
  it('returns the long stateless URL when the store write fails', async () => {
    const { shortProxyUrl, verifyProxyToken } = await import(
      '../src/modules/downloaders/_proxy/proxy.token.js'
    );

    const url = await shortProxyUrl('https://api.example.com', 'https://cdn.example.org/a.mp3', {
      filename: 'a.mp3',
      contentType: 'audio/mpeg',
    });

    // Never a /p/ link — that would 404 because nothing was stored.
    expect(url.startsWith('https://api.example.com/p/')).toBe(false);

    const parsed = new URL(url);
    // Must point at the route that is actually mounted in app.ts.
    expect(parsed.pathname).toBe('/api/downloader/proxy');

    // And the token must still verify, so the fallback URL really streams.
    const token = parsed.searchParams.get('t');
    expect(token).toBeTruthy();
    expect(verifyProxyToken(token!)).toMatchObject({
      url: 'https://cdn.example.org/a.mp3',
      filename: 'a.mp3',
      contentType: 'audio/mpeg',
    });

    // The failure is logged, not swallowed silently.
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![1]).toMatch(/falling back/i);
  });

  it('still returns a /p/ link when the store works', async () => {
    const rows = new Map<string, any>();
    const okClient = () =>
      ({
        from: () => ({
          insert: async (row: any) => {
            rows.set(row.id, row);
            return { error: null };
          },
        }),
      }) as any;

    vi.resetModules();
    const store = await import('../src/modules/downloaders/_proxy/short-store.js');
    store.initShortStore(okClient(), { warn });
    const { shortProxyUrl } = await import('../src/modules/downloaders/_proxy/proxy.token.js');

    const url = await shortProxyUrl('https://api.example.com', 'https://cdn.example.org/a.mp3');
    expect(url.startsWith('https://api.example.com/p/')).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });
});
