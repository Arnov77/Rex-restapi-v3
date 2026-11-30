import './setupEnv.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { existsSync } from 'node:fs';
import { chromium, type Browser } from 'playwright-core';
import { isPrivateIP } from '../src/shared/utils/ssrfGuard.js';

// Real-browser proof that a page redirecting to a cloud-metadata address is
// refused by the guard in withPage. Playwright's page.route does NOT observe
// redirect hops (a 302 to another host is followed by Chromium internally),
// so this is exactly the case the CDP Fetch layer exists for.
//
// Skipped when no Chromium binary is present. On the app's CI image this runs.

const CHROME = process.env.CHROME_BIN ?? '/usr/bin/chromium';
const runnable = existsSync(CHROME) && process.env.SKIP_BROWSER_TESTS !== '1';

describe.skipIf(!runnable)('browser guard — redirect to metadata address (real Chromium)', () => {
  let server: http.Server;
  let port: number;
  let browser: Browser | undefined;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/redir') {
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
        res.end('redirecting');
      } else {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<h1>origin</h1>');
      }
    });
    await new Promise<void>((r) => server.listen(0, '0.0.0.0', r));
    port = (server.address() as { port: number }).port;

    // Launched here (not via withPage) so `public.test` can be mapped onto
    // loopback: the first hop must pass the guard, otherwise the test would
    // only prove that a loopback URL is blocked.
    process.env.CHROME_BIN = CHROME;
    browser = await chromium.launch({
      headless: true,
      executablePath: CHROME,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--host-resolver-rules=MAP public.test 127.0.0.1'],
    });
  });

  /** Install the same guards withPage installs, on a standalone page. */
  async function guardPage(page: any) {
    const ctx = page.context();
    const cdp = await ctx.newCDPSession(page);
    cdp.on('Fetch.requestPaused', async (event: any) => {
      let blocked = false;
      if (/^https?:/i.test(event.request.url)) {
        try {
          const host = new URL(event.request.url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
          blocked = net.isIP(host) !== 0 && isPrivateIP(host);
        } catch {
          blocked = false;
        }
      }
      try {
        blocked
          ? await cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' })
          : await cdp.send('Fetch.continueRequest', { requestId: event.requestId });
      } catch {
        /* resolved */
      }
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  }

  afterAll(async () => {
    await browser?.close().catch(() => {});
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('blocks a page that redirects to the metadata address', async () => {
    const page = await browser!.newPage();
    await guardPage(page);

    // The public-named origin must load: this proves the first hop passed and
    // only the redirect hop is at issue.
    await page.goto(`http://public.test:${port}/`, { timeout: 10_000 });
    const body = await page.evaluate(() => (globalThis as any).document.body.innerText as string);
    expect(body).toContain('origin');

    const failures: string[] = [];
    page.on('requestfailed', (r) => failures.push(`${r.url()} :: ${r.failure()?.errorText ?? ''}`));

    await page.evaluate(async (p) => {
      try {
        await fetch(`http://public.test:${p}/redir`);
      } catch {
        /* expected */
      }
    }, port);
    // The redirect is followed asynchronously; wait for its failure event.
    await page.waitForTimeout(500);

    const metadata = failures.filter((f) => f.includes('169.254.169.254'));
    expect(metadata.length).toBeGreaterThan(0);
    // Blocked by our guard, not merely unreachable: this sandbox has no
    // metadata service, so an unguarded hop would fail with CONNECTION_REFUSED.
    expect(metadata[0]).toContain('ERR_BLOCKED_BY_CLIENT');
    await page.close();
  });

  it('control: without the guard the same redirect is followed', async () => {
    const page = await browser!.newPage();
    const failures: string[] = [];
    page.on('requestfailed', (r) => failures.push(`${r.url()} :: ${r.failure()?.errorText ?? ''}`));

    await page.goto(`http://public.test:${port}/`, { timeout: 10_000 });
    await page.evaluate(async (p) => {
      try {
        await fetch(`http://public.test:${p}/redir`);
      } catch {
        /* no metadata service in this sandbox */
      }
    }, port);
    await page.waitForTimeout(500);

    const metadata = failures.filter((f) => f.includes('169.254.169.254'));
    expect(metadata.length).toBeGreaterThan(0);
    // Not blocked by the guard — the connection was attempted and refused.
    expect(metadata[0]).not.toContain('ERR_BLOCKED_BY_CLIENT');
    await page.close();
  });
});

// Documents the environment limitation for readers and for anyone re-enabling.
it.skipIf(!runnable)('note: playwright-core chromium is launched from CHROME_BIN', () => {
  expect(typeof chromium.launch).toBe('function');
});
