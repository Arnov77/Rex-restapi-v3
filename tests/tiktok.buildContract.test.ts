import './setupEnv.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';

// Deploying f9ff8c0 still ran old code: the image compiled the file 34 lines
// after the one being edited, so any grepped line number drifts. This guards
// the real contract instead of a position.

const SRC = new URL('../src/modules/downloaders/tiktok/tiktok.service.ts', import.meta.url);
const DIST = new URL('../dist/modules/downloaders/tiktok/tiktok.service.js', import.meta.url);

process.env.COBALT_API_URL = 'http://cobalt.test/';
process.env.APIFY_API_TOKEN = 'test-token';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// Two video URLs whose lookups cannot share the cache, so both requests run.
const NEW = 'https://www.tiktok.com/@zig/video/901';
const RETRY = 'https://www.tiktok.com/@zig/video/902';

async function runBoth() {
  return Promise.allSettled([
    (await import('../src/modules/downloaders/tiktok/tiktok.service.js')).downloadTiktok(NEW),
    (await import('../src/modules/downloaders/tiktok/tiktok.service.js')).downloadTiktok(RETRY),
  ]);
}

describe('tiktok build contract', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('the compiled file requests the video download from Apify', () => {
    if (!existsSync(DIST)) return; // typecheck/test-only checkout
    const src = readFileSync(SRC, 'utf8');
    const dist = readFileSync(DIST, 'utf8');
    const expected = src.includes('shouldDownloadVideos: true');
    expect(expected).toBe(true);
    // A stale dist is what shipped an old build to production.
    expect(dist).toContain('shouldDownloadVideos: true');
  });

  it('serves the Apify media URL when cobalt and tikwm both fail', async () => {
    const apifyBodies: any[] = [];
    vi.stubGlobal('fetch', async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.startsWith('https://api.apify.com/')) {
        const body = JSON.parse(String(init?.body));
        apifyBodies.push(body);
        return json([
          {
            text: 'Fallback caption',
            authorMeta: { name: 'zig', nickName: 'Zig' },
            videoMeta: { duration: 12, downloadAddr: `https://v19-webapp.tiktok.com/${body.postURLs[0].slice(-3)}.mp4` },
          },
        ]);
      }
      if (url.startsWith('http://cobalt.test/')) {
        return json({ status: 'error', error: { code: 'error.api.fetch.fail' } }, 400);
      }
      return json({ code: -1, msg: 'tikwm returned 403' });
    });

    const results = await runBoth();

    expect(apifyBodies).toHaveLength(2);
    for (const body of apifyBodies) expect(body.shouldDownloadVideos).toBe(true);
    for (const result of results) expect(result.status).toBe('fulfilled');
    expect((results[0] as PromiseFulfilledResult<any>).value.media[0].url).toBe(
      'https://v19-webapp.tiktok.com/901.mp4',
    );
  });
});
