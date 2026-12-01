import './setupEnv.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The actor stores the video in an Apify key-value store, and that URL only
// answers with APIFY_API_TOKEN. Returning the link gave users a URL they could
// never open, so the file is fetched with our token and streamed to them.

const APIFY = 'https://api.apify.com/';
const STORE = 'https://api.apify.com/v2/key-value-stores/kv/records/video.mp4';
const VIDEO = 'https://www.tiktok.com/@alice/video/1';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; auth?: string }[] = [];
  vi.stubGlobal('fetch', async (input: any, init?: RequestInit) => {
    // assertPublicUrl hands fetch a URL object, so read .toString().
    const url = typeof input === 'string' ? input : input.toString();
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, auth: headers.Authorization });
    return handler(url, init);
  });
  return calls;
}

async function loadService(token = 'tok') {
  vi.resetModules();
  process.env.APIFY_API_TOKEN = token;
  return import('../src/modules/downloaders/tiktok/tiktok.service.js');
}

describe('tiktok media download', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opens the stored video with our token', async () => {
    const calls = stubFetch((url) =>
      url.startsWith(`${APIFY}v2/acts/`)
        ? json([{ text: 'cap', videoMeta: { downloadAddr: STORE } }])
        : new Response('video-bytes', { status: 200, headers: { 'content-type': 'video/mp4' } }),
    );
    const { openTiktokMedia } = await loadService();

    const res = await openTiktokMedia(VIDEO);

    expect(await res.text()).toBe('video-bytes');
    const storeCall = calls.find((c) => c.url === STORE);
    expect(storeCall?.auth).toBe('Bearer tok');
    // The actor call must never carry the token through a query-only header.
    expect(calls[0]?.url).toContain("token=tok");
  });

  it('reuses the lookup so downloading does not pay for a second run', async () => {
    let runs = 0;
    stubFetch((url) => {
      if (url.startsWith(`${APIFY}v2/acts/`)) {
        runs++;
        return json([{ text: 'cap', videoMeta: { downloadAddr: STORE } }]);
      }
      return new Response('bytes', { status: 200 });
    });
    const { downloadTiktok, openTiktokMedia } = await loadService();

    await downloadTiktok(VIDEO);
    await openTiktokMedia(VIDEO);

    expect(runs).toBe(1);
  });

  it('fails when the store refuses the request', async () => {
    stubFetch((url) =>
      url.startsWith(`${APIFY}v2/acts/`)
        ? json([{ text: 'cap', videoMeta: { downloadAddr: STORE } }])
        : new Response('nope', { status: 401 }),
    );
    const { openTiktokMedia } = await loadService();

    await expect(openTiktokMedia(VIDEO)).rejects.toMatchObject({ code: 'TIKTOK_DOWNLOAD_FAILED' });
  });

  it('refuses a download URL outside the Apify store', async () => {
    stubFetch((url) =>
      url.startsWith(`${APIFY}v2/acts/`)
        ? json([{ text: 'cap', videoMeta: { downloadAddr: 'https://evil.example/v.mp4' } }])
        : new Response('bytes', { status: 200 }),
    );
    const { downloadTiktok, openTiktokMedia } = await loadService();

    await expect(downloadTiktok(VIDEO)).rejects.toMatchObject({ code: 'TIKTOK_DOWNLOAD_FAILED' });
    await expect(openTiktokMedia(VIDEO)).rejects.toMatchObject({ code: 'TIKTOK_DOWNLOAD_FAILED' });
  });
});
