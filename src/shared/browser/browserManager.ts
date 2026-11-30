import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright-core';
import { chromium } from 'playwright-core';
import { loadEnv } from '../../config/env.js';
import { Internal } from '../errors.js';
import { assertPublicUrl, isPrivateIP } from '../utils/ssrfGuard.js';
import net from 'node:net';
import { PagePool } from './pagePool.js';

/**
 * Shared singleton Chromium + page pool for all media/tools modules
 * (screenshot, brat, quote, …).
 *
 * Architecture:
 *   - One Chromium process (singleton, auto-reconnect on crash).
 *   - N pooled BrowserContexts (PAGE_POOL_SIZE) reused across requests.
 *     Each context is an incognito profile. On release it is cleared of
 *     cookies AND storage (localStorage, IndexedDB, Cache Storage) for every
 *     origin the page touched, so state is not shared across uses.
 *   - `withPage(fn, opts)` acquires a context from the pool, opens a
 *     fresh page inside it, runs `fn`, closes the page, and releases
 *     the context. The pool handles backpressure: if all slots are busy
 *     the caller queues with a timeout (PAGE_POOL_ACQUIRE_TIMEOUT_MS).
 *   - AbortSignal support: pass `opts.signal` (from `req.raw` in Fastify
 *     v5) and the render is abandoned early if the client disconnects
 *     while queued OR mid-render. Saves CPU on abandoned requests.
 *
 * Why pool instead of newContext-per-request:
 *   - newContext() costs ~80–150 ms on Linux (IPC to the browser process
 *     to create an incognito profile + allocate renderer). At 30 req/s
 *     that's 3–4.5 seconds of pure overhead per second of wall-clock.
 *   - Pooled contexts are already warm — the only per-request cost is
 *     newPage() (~5 ms) + clearing cookies/storage for the visited origins
 *     on release.
 *   - Bounded pool = bounded concurrency = predictable RAM. Without a
 *     pool, N concurrent requests open N contexts, each consuming
 *     ~50–100 MB. With a pool of 4, peak RSS is capped regardless of
 *     request concurrency.
 */

// ── Browser singleton ──────────────────────────────────────────────────

const DEFAULT_VIEWPORT = { width: 900, height: 600 } as const;

let instance: Browser | null = null;
let launching: Promise<Browser> | null = null;
let pool: PagePool | null = null;

function buildLaunchOptions(): Parameters<typeof chromium.launch>[0] {
  const env = loadEnv();
  const opts: Parameters<typeof chromium.launch>[0] = {
    headless: true,
    args: ['--no-sandbox', '--no-zygote', '--disable-dev-shm-usage'],
  };
  if (env.CHROME_BIN) opts.executablePath = env.CHROME_BIN;
  return opts;
}

async function launch(): Promise<Browser> {
  try {
    const browser = await chromium.launch(buildLaunchOptions());
    // Auto-recover from upstream crashes — drop the stale handle so the
    // next caller relaunches transparently instead of getting a dead browser.
    browser.on('disconnected', () => {
      if (instance === browser) {
        instance = null;
        // Drain the pool — all contexts are dead after a disconnect.
        pool?.drain().catch(() => {});
        pool = null;
      }
    });
    return browser;
  } catch (err) {
    throw Internal('Failed to launch Chromium', { message: (err as Error).message });
  }
}

export async function getBrowser(): Promise<Browser> {
  if (instance) return instance;
  if (!launching) {
    launching = launch()
      .then((b) => {
        instance = b;
        return b;
      })
      .finally(() => {
        launching = null;
      });
  }
  return launching;
}

function getPool(): PagePool {
  if (pool) return pool;
  const env = loadEnv();
  pool = new PagePool({
    size: env.PAGE_POOL_SIZE,
    acquireTimeoutMs: env.PAGE_POOL_ACQUIRE_TIMEOUT_MS,
  });
  if (instance) pool.attach(instance);
  return pool;
}

// ── Public API ─────────────────────────────────────────────────────────

export interface WithPageOptions extends BrowserContextOptions {
  /**
   * AbortSignal from the incoming HTTP request. When fired:
   *   - If the caller is queued waiting for a slot → reject immediately,
   *     no Chromium work is done.
   *   - If the caller is mid-render → page.close() is called, which
   *     interrupts any in-flight navigation/screenshot and makes the
   *     awaited Playwright call throw. The page is then released back
   *     to the pool normally.
   */
  signal?: AbortSignal;
}

/**
 * Minimal surface of a CDP session the redirect guard needs. Structural so
 * tests can pass a stub instead of a real Chromium session.
 */
export interface CdpRequestGuardSession {
  on(event: 'Fetch.requestPaused', listener: (event: FetchRequestPausedEvent) => void): void;
  send(method: 'Fetch.failRequest', params: { requestId: string; errorReason: 'BlockedByClient' }): Promise<unknown>;
  send(method: 'Fetch.continueRequest', params: { requestId: string }): Promise<unknown>;
}

export interface FetchRequestPausedEvent {
  requestId: string;
  request: { url: string };
}

/**
 * Refuse requests whose target is a private/reserved address.
 *
 * Why CDP: page.route does NOT see redirect hops — Chromium follows a 30x to
 * another host without telling Playwright. Pausing at the Fetch layer catches
 * every hop. Literal IPs are decided locally; hostnames are resolved so a
 * redirect to e.g. "metadata.internal" is caught too. Verdicts are cached per
 * page so a media-heavy render doesn't pay a DNS lookup per subresource.
 *
 * Caller enables the Fetch domain afterwards; see withPage.
 */
export function installCdpRedirectGuard(cdp: CdpRequestGuardSession): void {
  const hostVerdicts = new Map<string, boolean>();
  const isBlockedHost = async (host: string): Promise<boolean> => {
    if (net.isIP(host) !== 0) return isPrivateIP(host);
    const cached = hostVerdicts.get(host);
    if (cached !== undefined) return cached;
    let blocked: boolean;
    try {
      await assertPublicUrl(`http://${host}/`);
      blocked = false;
    } catch {
      // Covers both "resolves private" and "cannot resolve at all". Failing
      // closed here is right: an unresolvable host cannot be served anyway.
      blocked = true;
    }
    hostVerdicts.set(host, blocked);
    return blocked;
  };

  cdp.on('Fetch.requestPaused', async (event) => {
    const url = event.request.url;
    let blocked = false;
    if (/^https?:/i.test(url)) {
      try {
        const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
        blocked = await isBlockedHost(host);
      } catch {
        blocked = false;
      }
    }
    try {
      if (blocked) {
        await cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' });
      } else {
        await cdp.send('Fetch.continueRequest', { requestId: event.requestId });
      }
    } catch {
      /* page closed / request already resolved */
    }
  });
}

/**
 * Run `fn` inside a pooled page. Handles acquire → newPage → fn →
 * page.close → release in one call. This is the primary entry point
 * for screenshot/brat/quote services.
 */
export async function withPage<T>(
  fn: (page: Page, context: BrowserContext) => Promise<T>,
  opts: WithPageOptions = {},
): Promise<T> {
  const { signal, viewport } = opts;

  // Ensure browser is up and pool is attached.
  const browser = await getBrowser();
  const p = getPool();
  if (!p.stats.created && browser) p.attach(browser);

  // Acquire a slot (may queue with timeout + abort support).
  const slot = await p.acquire({ signal, viewport: viewport ?? undefined });

  // Set viewport if the caller needs something specific.
  const vp = viewport ?? DEFAULT_VIEWPORT;

  const page = await slot.context.newPage();

  // Every request the page makes (initial navigation, redirects, <img src>,
  // subresources) is checked against the same private-IP rules. Call sites
  // already assertPublicUrl on their input, but Chromium follows 30x and
  // loads embedded URLs itself, so the guard has to live at the network layer.
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    // Non-network schemes (data:, blob:) carry no host to resolve. Nothing
    // else gets a pass: page.route only sees http(s), so anything unexpected
    // here is safer blocked than forwarded.
    if (/^(data|blob):/i.test(url)) {
      await route.continue().catch(() => {});
      return;
    }
    try {
      await assertPublicUrl(url);
      await route.continue();
    } catch {
      await route.abort('blockedbyclient').catch(() => {});
    }
  });

  // page.route does NOT see redirect hops: a 30x to another host is followed
  // by Chromium without telling Playwright (verified against real Chromium —
  // a 302 to 169.254.169.254 reaches the network and never hits page.route).
  // Pause every request at the CDP layer instead and fail private targets.
  const cdp = await slot.context.newCDPSession(page);
  installCdpRedirectGuard(cdp);
  await cdp.send('Fetch.enable', {
    patterns: [{ urlPattern: '*', requestStage: 'Request' }],
  });

  // WebSockets are NOT part of page.route — without this they go straight
  // out with no host check at all. Check the handshake URL against the same
  // public-IP rules and close anything blocked instead of connecting.
  await page.routeWebSocket(/.*/, async (ws) => {
    let ok = false;
    try {
      await assertPublicUrl(ws.url(), { allowedSchemes: ['ws:', 'wss:'] });
      ok = true;
    } catch {
      ok = false;
    }
    if (!ok) {
      await ws.close({ code: 1008, reason: 'blocked' }).catch(() => {});
      return;
    }
    const server = ws.connectToServer();
    ws.onMessage((m) => server.send(m));
    server.onMessage((m) => ws.send(m));
  });

  // If the viewport doesn't match the slot's default, override it.
  // This is a lightweight IPC call (~1 ms) — acceptable per-request.
  await page.setViewportSize(vp);

  // Record every origin this page touches so release() can wipe storage for
  // exactly those — localStorage/IndexedDB/Cache survive clearCookies().
  const origins = new Set<string>();
  const noteOrigin = (url: string) => {
    try {
      const u = new URL(url);
      if (u.protocol === 'http:' || u.protocol === 'https:') origins.add(u.origin);
    } catch {
      /* not a URL we can attribute to an origin */
    }
  };
  page.on('request', (req) => noteOrigin(req.url()));
  page.on('framenavigated', (frame) => noteOrigin(frame.url()));

  // Wire abort → early page close so in-flight Playwright calls reject.
  let abortListener: (() => void) | null = null;
  if (signal && !signal.aborted) {
    abortListener = () => {
      page.close().catch(() => {});
    };
    signal.addEventListener('abort', abortListener, { once: true });
  }

  try {
    return await fn(page, slot.context);
  } finally {
    // Clean up abort listener.
    if (signal && abortListener) {
      signal.removeEventListener('abort', abortListener);
    }
    // Close page (idempotent — if abort already closed it, this is a no-op).
    await page.close().catch(() => {});
    // Release context back to pool, telling it which origins to wipe.
    await p.release(slot, origins).catch(() => {});
  }
}

/**
 * Legacy `withContext` — kept for any call site that needs raw context
 * access without the pool (e.g., multi-page workflows in brat animation).
 * Uses the pool under the hood.
 */
export async function withContext<T>(
  fn: (context: BrowserContext) => Promise<T>,
  contextOptions: BrowserContextOptions = {},
): Promise<T> {
  return withPage(async (_page, ctx) => fn(ctx), contextOptions);
}

/**
 * Graceful shutdown. Drains the pool (closes all contexts), then closes
 * the browser process.
 */
export async function shutdown(): Promise<void> {
  if (pool) {
    await pool.drain().catch(() => {});
    pool = null;
  }
  const current = instance;
  instance = null;
  if (!current) return;
  await current.close().catch(() => {});
}

/** Pool stats — useful for health endpoints or metrics. */
export function poolStats() {
  return pool?.stats ?? { size: 0, created: 0, busy: 0, idle: 0, queued: 0, acquireCount: 0, releaseCount: 0, timeoutCount: 0 };
}

/** Test-only: reset cached singleton. Not exported from a public barrel. */
export function __resetForTests(): void {
  instance = null;
  launching = null;
  pool = null;
}

export const browserManager = { getBrowser, withContext, withPage, shutdown, poolStats };
export default browserManager;
