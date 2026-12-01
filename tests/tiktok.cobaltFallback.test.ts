import './setupEnv.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

// tikwm started answering 403 from datacenter IPs, so cobalt must carry the
// route when it can and tikwm must still work when cobalt fails. These tests
// pin that order plus the picker (slideshow) mapping.

process.env.COBALT_API_URL = 'http://cobalt.test/';
process.env.APIFY_API_TOKEN = ''; // metadata lookup must stay off when unset

const VIDEO_URL = 'https://www.tiktok.com/@alice/video/1234567890';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function stubFetch(handler: (url: string) => Response | Promise<Response>) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (input: any) => {
    const url = typeof input === 'string' ? input : input.url;
    calls.push(url);
    return handler(url);
  });
  return calls;
}

describe('tiktok downloader: cobalt first', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns cobalt media without calling tikwm', async () => {
    const calls = stubFetch((url) =>
      url.startsWith('http://cobalt.test/')
        ? json({
            status: 'tunnel',
            url: 'http://cobalt.test/tunnel?id=abc',
            filename: 'tiktok_alice_1234567890.mp4',
          })
        : json({ code: -1, msg: 'tikwm should not be called' }),
    );

    const { downloadTiktok } = await import('../src/modules/downloaders/tiktok/tiktok.service.js');
    const result = await downloadTiktok(VIDEO_URL);

    expect(calls).toEqual(['http://cobalt.test/']);
    expect(result.media).toEqual([
      { type: 'video', url: 'http://cobalt.test/tunnel?id=abc', quality: 'hd' },
    ]);
    expect(result.author.username).toBe('alice');
    expect(result.title).toBe('TikTok Video');
  });

  it('maps a picker (slideshow) to image media', async () => {
    stubFetch(() =>
      json({
        status: 'picker',
        picker: [
          { type: 'photo', url: 'https://cdn.example/1.jpg' },
          { type: 'video', url: 'https://cdn.example/2.mp4' },
        ],
      }),
    );

    const { downloadTiktok } = await import('../src/modules/downloaders/tiktok/tiktok.service.js');
    const result = await downloadTiktok(VIDEO_URL);

    expect(result.title).toBe('TikTok Slideshow');
    expect(result.media).toEqual([
      { type: 'image', url: 'https://cdn.example/1.jpg' },
      { type: 'video', url: 'https://cdn.example/2.mp4' },
    ]);
  });

  it('falls back to tikwm when cobalt returns an error', async () => {
    const calls = stubFetch((url) =>
      url.startsWith('http://cobalt.test/')
        ? json({ status: 'error', error: { code: 'error.api.fetch.empty' } }, 400)
        : json({
            code: 0,
            data: {
              title: 'From tikwm',
              play: 'https://www.tikwm.com/video/x.mp4',
              author: { unique_id: 'bob', nickname: 'Bob' },
            },
          }),
    );

    const { downloadTiktok } = await import('../src/modules/downloaders/tiktok/tiktok.service.js');
    const result = await downloadTiktok(VIDEO_URL);

    expect(calls).toEqual(['http://cobalt.test/', 'https://www.tikwm.com/api/']);
    expect(result.title).toBe('From tikwm');
    expect(result.author).toEqual({ name: 'Bob', username: 'bob' });
    expect(result.media[0]).toMatchObject({ type: 'video', url: 'https://www.tikwm.com/video/x.mp4' });
  });

  it('reports both upstream failures', async () => {
    stubFetch((url) =>
      url.startsWith('http://cobalt.test/')
        ? json({ status: 'error', error: { code: 'error.api.fetch.empty' } }, 400)
        : json({ code: -1, msg: 'tikwm returned 403' }),
    );

    const { downloadTiktok } = await import('../src/modules/downloaders/tiktok/tiktok.service.js');
    await expect(downloadTiktok(VIDEO_URL)).rejects.toThrow(
      'TikTok download failed (cobalt: cobalt 400: error.api.fetch.empty; tikwm: tikwm returned 403)',
    );
  });
});
