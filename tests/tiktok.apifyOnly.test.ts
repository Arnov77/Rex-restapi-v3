import './setupEnv.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Apify is the only TikTok source: cobalt's TikTok extraction is blocked
// from this server's IP and tikwm 403s, so neither is called any more.
// A stale dist shipped old behaviour once, so the compiled file is checked
// for the same contract, not a line number.

const APIFY = 'https://api.apify.com/';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; body?: any }[] = [];
  vi.stubGlobal('fetch', async (input: any, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.url;
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return handler(url, init);
  });
  return calls;
}

/** Fresh module per token value: loadEnv memoises the parsed env. */
async function loadService(token: string) {
  vi.resetModules();
  process.env.APIFY_API_TOKEN = token;
  process.env.COBALT_API_URL = 'http://cobalt.test/';
  return import('../src/modules/downloaders/tiktok/tiktok.service.js');
}

const ITEM = {
  text: 'Caption\n#tag',
  authorMeta: { name: 'alice', nickName: 'Alice A' },
  videoMeta: { duration: 17, coverUrl: 'https://cdn.example/cover.jpg', downloadAddr: 'https://api.apify.com/v2/key-value-stores/kv/records/v.mp4' },
};

describe('tiktok downloader (Apify only)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('never calls cobalt or tikwm', async () => {
    const calls = stubFetch(() => json([ITEM]));
    const { downloadTiktok } = await loadService('tok');

    const result = await downloadTiktok('https://www.tiktok.com/@alice/video/1');

    expect(calls.map((c) => c.url)).toEqual([`${APIFY}v2/acts/clockworks~tiktok-video-scraper/run-sync-get-dataset-items?token=tok`]);
    expect(calls[0]?.body).toMatchObject({
      postURLs: ['https://www.tiktok.com/@alice/video/1'],
      shouldDownloadVideos: true,
    });
    expect(result).toMatchObject({
      title: 'Caption #tag',
      author: { name: 'Alice A', username: 'alice' },
      thumbnail: 'https://cdn.example/cover.jpg',
      duration: 17,
      media: [{ type: 'video', url: 'https://api.apify.com/v2/key-value-stores/kv/records/v.mp4', quality: 'hd' }],
    });
  });

  it('caches one run per URL, failures included', async () => {
    let runs = 0;
    stubFetch(() => {
      runs++;
      return json({ error: 'boom' }, 500);
    });
    const { downloadTiktok } = await loadService('tok');

    await expect(downloadTiktok('https://www.tiktok.com/@bob/video/2')).rejects.toMatchObject({
      code: 'TIKTOK_DOWNLOAD_FAILED',
    });
    await expect(downloadTiktok('https://www.tiktok.com/@bob/video/2')).rejects.toMatchObject({
      code: 'TIKTOK_DOWNLOAD_FAILED',
    });
    expect(runs).toBe(1);
  });

  it('reports missing configuration instead of calling the actor', async () => {
    const calls = stubFetch(() => json([ITEM]));
    const { downloadTiktok } = await loadService('');

    await expect(downloadTiktok('https://www.tiktok.com/@carol/video/3')).rejects.toMatchObject({
      code: 'TIKTOK_NOT_CONFIGURED',
    });
    expect(calls).toHaveLength(0);
  });

  it('refuses a download URL that is not the Apify store', async () => {
    stubFetch(() =>
      json([{ text: 'x', videoMeta: { downloadAddr: 'https://cdn.example/v.mp4' } }]),
    );
    const { downloadTiktok } = await loadService('tok');

    await expect(downloadTiktok('https://www.tiktok.com/@dave/video/4')).rejects.toMatchObject({
      code: 'TIKTOK_DOWNLOAD_FAILED',
    });
  });

  it('returns every image for a slideshow/photo post', async () => {
    const SLIDESHOW = {
      text: 'photo dump',
      authorMeta: { name: 'eve', nickName: 'Eve' },
      videoMeta: { duration: 0, coverUrl: 'https://cdn.example/cover.jpg' },
      isSlideshow: true,
      mediaUrls: [],
      slideshowImageLinks: [
        { tiktokLink: 'https://cdn.example/1.jpeg', downloadLink: 'https://cdn.example/1.jpeg' },
        { tiktokLink: 'https://cdn.example/2.jpeg', downloadLink: 'https://cdn.example/2.jpeg' },
      ],
    };
    const calls = stubFetch(() => json([SLIDESHOW]));
    const { downloadTiktok } = await loadService('tok');

    const result = await downloadTiktok('https://www.tiktok.com/@eve/photo/9');

    expect(calls[0]?.body).toMatchObject({ shouldDownloadSlideshowImages: false });
    expect(result.media).toEqual([
      { type: 'image', url: 'https://cdn.example/1.jpeg' },
      { type: 'image', url: 'https://cdn.example/2.jpeg' },
    ]);
  });
});
