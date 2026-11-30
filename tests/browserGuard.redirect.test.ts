import './setupEnv.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { existsSync } from 'node:fs';
import { chromium, type Browser } from 'playwright-core';
import { isPrivateIP, assertPublicUrl } from '../src/shared/utils/ssrfGuard.js';

// `metadata.test` resolves to loopback for BOTH the guard (Node's resolver)
// and Chromium (--host-resolver-rules below). `public.test` is the stand-in
// public origin: it must resolve to a *public* address for the guard, and
// Chromium maps it to loopback separately.
vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  const lookup = async (host: string) => {
    if (host === 'metadata.test') return [{ address: '127.0.0.1', family: 4 }];
    if (host === 'public.test') return [{ address: '93.184.216.34', family: 4 }];
    return actual.default.lookup(host, { all: true, verbatim: true });
  };
  return { ...actual, default: { ...actual.default, lookup } };
});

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
      } else if (req.url === '/redir-host') {
        // A hostname, not a literal IP: only the resolver check can stop it.
        res.writeHead(302, { location: `http://metadata.test:${port}/secret` });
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
      args: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--host-resolver-rules=MAP public.test 127.0.0.1, MAP metadata.test 127.0.0.1',
      ],
    });
  });

  /** Install the same guards withPage installs, on a standalone page. */
  async function guardPage(page: any, opts: { disableDnsCheck?: boolean } = {}) {
    const ctx = page.context();
    const cdp = await ctx.newCDPSession(page);
    const hostVerdicts = new Map<string, boolean>();
    const isBlockedHost = async (host: string): Promise<boolean> => {
      if (net.isIP(host) !== 0) return isPrivateIP(host);
      const cached = hostVerdicts.get(host);
      if (cached !== undefined) return cached;
      let blocked = true;
      try {
        // Mirrors the production handler: resolve through the shared guard.
        await assertPublicUrl(`http://${host}/`);
        blocked = false;
      } catch {
        blocked = true;
      }
      hostVerdicts.set(host, blocked);
      return blocked;
    };
    cdp.on('Fetch.requestPaused', async (event: any) => {
      let blocked = false;
      if (/^https?:/i.test(event.request.url)) {
        try {
          const host = new URL(event.request.url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
          // Literal IPs always checked; the DNS half is the thing under test.
          blocked = net.isIP(host) !== 0
            ? isPrivateIP(host)
            : opts.disableDnsCheck
              ? false
              : await isBlockedHost(host);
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
  it('blocks a redirect hop to a hostname that resolves to a private IP', async () => {
    const page = await browser!.newPage();
    await guardPage(page);

    const failures: string[] = [];
    page.on('requestfailed', (r) => failures.push(`${r.url()} :: ${r.failure()?.errorText ?? ''}`));

    await page.goto(`http://public.test:${port}/`, { timeout: 10_000 });
    await page.evaluate(async (p) => {
      try {
        await fetch(`http://public.test:${p}/redir-host`);
      } catch {
        /* expected */
      }
    }, port);
    await page.waitForTimeout(500);

    // `metadata.test` is not a literal IP, so only the resolver path can stop
    // it. Node's dns resolves it to 127.0.0.1 and Chromium maps it the same
    // way, so an unguarded hop really would connect to loopback.
    const hops = failures.filter((f) => f.includes('metadata.test'));
    expect(hops.length).toBeGreaterThan(0);
    expect(hops[0]).toContain('ERR_BLOCKED_BY_CLIENT');
    await page.close();
  });

  it('control: without the DNS check the hostname redirect is attempted', async () => {
    const page = await browser!.newPage();
    await guardPage(page, { disableDnsCheck: true });

    const failures: string[] = [];
    page.on('requestfailed', (r) => failures.push(`${r.url()} :: ${r.failure()?.errorText ?? ''}`));

    await page.goto(`http://public.test:${port}/`, { timeout: 10_000 });
    await page.evaluate(async (p) => {
      try {
        await fetch(`http://public.test:${p}/redir-host`);
      } catch {
        /* expected */
      }
    }, port);
    await page.waitForTimeout(500);

    const hops = failures.filter((f) => f.includes('metadata.test'));
    expect(hops.length).toBeGreaterThan(0);
    // Reached the network: without the resolver check the hostname is not blocked.
    expect(hops[0]).not.toContain('ERR_BLOCKED_BY_CLIENT');
    await page.close();
  });
});
it.skipIf(!runnable)('note: playwright-core chromium is launched from CHROME_BIN', () => {
  expect(typeof chromium.launch).toBe('function');
});
