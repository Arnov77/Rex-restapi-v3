import './setupEnv.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { chromium, type Browser } from 'playwright-core';
import { PagePool } from '../src/shared/browser/pagePool.js';

// Contexts are pooled and reused across requests. release() used to call
// clearCookies() only, which does NOT clear localStorage, IndexedDB or Cache
// Storage — so a site keeping its session in localStorage stayed logged in
// for whoever got that context next.
//
// Drives PagePool with real Chromium rather than withPage, because withPage's
// SSRF guard correctly refuses a loopback test origin, and mapping a public
// name to it would need a launch-arg hook the app doesn't have.

const CHROME = process.env.CHROME_BIN ?? '/usr/bin/chromium';
const runnable = existsSync(CHROME) && process.env.SKIP_BROWSER_TESTS !== '1';

// Runs in the page. Browser globals are reached through globalThis because
// this test is compiled with the Node lib, not DOM.
const stash = () => {
  const g = globalThis as any;
  g.localStorage.setItem('session', 'SECRET-A');
  g.document.cookie = 'sid=SECRET-A';
};

describe.skipIf(!runnable)('pooled context does not leak storage between requests', () => {
  let server: http.Server;
  let origin: string;
  let browser: Browser;
  let pool: PagePool;

  beforeAll(async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<h1>dashboard</h1>');
    });
    await new Promise<void>((r) => server.listen(0, '0.0.0.0', r));
    const port = (server.address() as { port: number }).port;

    browser = await chromium.launch({
      headless: true,
      executablePath: CHROME,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--host-resolver-rules=MAP public.test 127.0.0.1'],
    });
    origin = `http://public.test:${port}`;
    pool = new PagePool({ size: 1, acquireTimeoutMs: 10_000 });
    pool.attach(browser);
  }, 60_000);

  afterAll(async () => {
    await pool?.drain().catch(() => {});
    await browser?.close().catch(() => {});
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('a later request sees no localStorage or cookie from the previous one', async () => {
    // Request A: same context the pool hands out.
    const a = await pool.acquire();
    const pageA = await a.context.newPage();
    await pageA.goto(`${origin}/`);
    await pageA.evaluate(stash);
    await pageA.close();
    await pool.release(a, [origin]);

    // Request B: next acquire reuses the same slot (size 1, recycled or kept).
    const b = await pool.acquire();
    const pageB = await b.context.newPage();
    await pageB.goto(`${origin}/`);
    const seen = await pageB.evaluate(() => {
      const g = globalThis as any;
      return { localStorage: g.localStorage.getItem('session'), cookie: g.document.cookie };
    });
    await pageB.close();
    await pool.release(b, [origin]);

    expect(seen.localStorage).toBeNull();
    expect(seen.cookie).toBe('');
  }, 60_000);

  it('clears storage for the origins passed to release()', async () => {
    const a = await pool.acquire();
    const pageA = await a.context.newPage();
    await pageA.goto(`${origin}/`);
    await pageA.evaluate(async () => {
      (globalThis as any).localStorage.setItem('session', 'SECRET-A');
      await new Promise<void>((res) => {
        const req = (globalThis as any).indexedDB.open('auth', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('s');
        req.onsuccess = () => {
          const tx = req.result.transaction('s', 'readwrite');
          tx.objectStore('s').put('SECRET-A', 'k');
          tx.oncomplete = () => res();
        };
      });
    });
    await pageA.close();
    // The origin list is what withPage records from the page's requests.
    await pool.release(a, [origin]);

    const b = await pool.acquire();
    const pageB = await b.context.newPage();
    await pageB.goto(`${origin}/`);
    const seen = await pageB.evaluate(async () => {
      const idb = await new Promise<string | null>((res) => {
        const req = (globalThis as any).indexedDB.open('auth', 1);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('s')) return res(null);
          const get = db.transaction('s').objectStore('s').get('k');
          get.onsuccess = () => res((get.result as string) ?? null);
        };
        req.onerror = () => res(null);
      });
      return { localStorage: (globalThis as any).localStorage.getItem('session'), indexedDB: idb };
    });
    await pageB.close();
    await pool.release(b, [origin]);

    expect(seen).toEqual({ localStorage: null, indexedDB: null });
  }, 60_000);
});
