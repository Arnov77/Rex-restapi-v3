import './setupEnv.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Cobalt returns media only, so title/author/thumbnail/duration come from
// Apify's clockworks/tiktok-video-scraper. It is optional (APIFY_API_TOKEN)
// and must never turn a working download into a failure.

process.env.COBALT_API_URL = 'http://cobalt.test/';
process.env.APIFY_API_TOKEN = 'test-token';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (input: any, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.url;
    calls.push(url);
    return handler(url, init);
  });
  return calls;
}

const APIFY_ITEM = {
  text: 'Caption here\n#tag',
  authorMeta: { name: 'alice', nickName: 'Alice A' },
  videoMeta: { duration: 17, coverUrl: 'https://cdn.example/cover.jpg' },
};

describe('tiktok metadata via Apify', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('merges actor metadata into the cobalt result', async () => {
    const calls = stubFetch((url, init) => {
      if (url.startsWith('https://api.apify.com/')) {
        const body = JSON.parse(String(init?.body));
        expect(body.postURLs).toEqual(['https://www.tiktok.com/@alice/video/111']);
        expect(body.shouldDownloadVideos).toBe(false);
        return json([APIFY_ITEM]);
      }
      return json({
        status: 'tunnel',
        url: 'http://cobalt.test/tunnel?id=abc',
        filename: 'tiktok_alice_111.mp4',
      });
    });

    const { downloadTiktok } = await import('../src/modules/downloaders/tiktok/tiktok.service.js');
    const result = await downloadTiktok('https://www.tiktok.com/@alice/video/111');

    expect(calls).toHaveLength(2);
    expect(result.title).toBe('Caption here #tag');
    expect(result.author).toEqual({ name: 'Alice A', username: 'alice' });
    expect(result.thumbnail).toBe('https://cdn.example/cover.jpg');
    expect(result.duration).toBe(17);
    expect(result.media).toEqual([
      { type: 'video', url: 'http://cobalt.test/tunnel?id=abc', quality: 'hd' },
    ]);
  });

  it('keeps the download when the actor fails', async () => {
    stubFetch((url) =>
      url.startsWith('https://api.apify.com/')
        ? json({ error: 'boom' }, 500)
        : json({ status: 'tunnel', url: 'http://cobalt.test/tunnel?id=def', filename: 'tiktok_bob_222.mp4' }),
    );

    const { downloadTiktok } = await import('../src/modules/downloaders/tiktok/tiktok.service.js');
    const result = await downloadTiktok('https://www.tiktok.com/@bob/video/222');

    expect(result.title).toBe('TikTok Video');
    expect(result.author).toEqual({ name: '', username: 'bob' });
    expect(result.thumbnail).toBeNull();
    expect(result.media[0]).toMatchObject({ type: 'video' });
  });

  it('caches metadata per URL so a retry does not pay for another run', async () => {
    let apifyCalls = 0;
    stubFetch((url) => {
      if (url.startsWith('https://api.apify.com/')) {
        apifyCalls++;
        return json([{ ...APIFY_ITEM, text: 'Cached caption' }]);
      }
      return json({
        status: 'tunnel',
        url: 'http://cobalt.test/tunnel?id=ghi',
        filename: 'tiktok_carol_333.mp4',
      });
    });

    const { downloadTiktok } = await import('../src/modules/downloaders/tiktok/tiktok.service.js');
    const first = await downloadTiktok('https://www.tiktok.com/@carol/video/333');
    const second = await downloadTiktok('https://www.tiktok.com/@carol/video/333');

    expect(apifyCalls).toBe(1);
    expect(second.title).toBe(first.title);
  });

  it('serves the actor download URL when cobalt and tikwm are both blocked', async () => {
    stubFetch((url) => {
      if (url.startsWith('https://api.apify.com/')) {
        return json([
          {
            text: 'Blocked catch',
            authorMeta: { name: 'dave', nickName: 'Dave' },
            videoMeta: {
              duration: 9,
              coverUrl: 'https://cdn.example/dave.jpg',
              downloadAddr: 'https://v19-webapp.tiktok.com/video.mp4',
            },
          },
        ]);
      }
      if (url.startsWith('http://cobalt.test/')) {
        return json({ status: 'error', error: { code: 'error.api.fetch.fail' } }, 400);
      }
      return json({ code: -1, msg: 'tikwm returned 403' });
    });

    const { downloadTiktok } = await import('../src/modules/downloaders/tiktok/tiktok.service.js');
    const result = await downloadTiktok('https://www.tiktok.com/@dave/video/444');

    expect(result.media).toEqual([
      { type: 'video', url: 'https://v19-webapp.tiktok.com/video.mp4', quality: 'hd' },
    ]);
    expect(result.title).toBe('Blocked catch');
    expect(result.author).toEqual({ name: 'Dave', username: 'dave' });
    expect(result.duration).toBe(9);
  });

  it('ignores an actor-hosted URL the proxy cannot authenticate', async () => {
    stubFetch((url) => {
      if (url.startsWith('https://api.apify.com/')) {
        return json([
          {
            text: 'x',
            videoMeta: {
              downloadAddr: 'https://api.apify.com/v2/key-value-stores/kv/records/video.mp4',
            },
          },
        ]);
      }
      if (url.startsWith('http://cobalt.test/')) {
        return json({ status: 'error', error: { code: 'error.api.fetch.fail' } }, 400);
      }
      return json({ code: -1, msg: 'tikwm returned 403' });
    });

    const { downloadTiktok } = await import('../src/modules/downloaders/tiktok/tiktok.service.js');
    await expect(downloadTiktok('https://www.tiktok.com/@erin/video/555')).rejects.toThrow(
      'TikTok download failed (cobalt: cobalt 400: error.api.fetch.fail; tikwm: tikwm returned 403)',
    );
  });

  it('caches a failed lookup too, so a retry does not pay for another run', async () => {
    let apifyCalls = 0;
    stubFetch((url) => {
      if (url.startsWith('https://api.apify.com/')) {
        apifyCalls++;
        return json({ error: { type: 'actor-run-failed' } }, 500);
      }
      if (url.startsWith('http://cobalt.test/')) {
        return json({ status: 'error', error: { code: 'error.api.fetch.fail' } }, 400);
      }
      return json({ code: -1, msg: 'tikwm returned 403' });
    });

    const { downloadTiktok } = await import('../src/modules/downloaders/tiktok/tiktok.service.js');
    await expect(downloadTiktok('https://www.tiktok.com/@frank/video/666')).rejects.toThrow(
      'TikTok download failed',
    );
    await expect(downloadTiktok('https://www.tiktok.com/@frank/video/666')).rejects.toThrow(
      'TikTok download failed',
    );

    expect(apifyCalls).toBe(1);
  });
});
