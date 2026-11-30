import './setupEnv.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The browser-level SSRF guard must cover BOTH transports:
//   - page.route   → http(s) requests, redirects, subresources
//   - routeWebSocket → ws/wss handshakes, which page.route never sees
// Handlers are captured from the mocked page and driven directly with fake
// requests, so no real browser or network is involved.

type Handler = (arg: any) => Promise<void>;

const captured: { route?: Handler; ws?: Handler } = {};

function makePage() {
  return {
    setViewportSize: vi.fn(async () => {}),
    route: vi.fn(async (_pattern: any, handler: Handler) => {
      captured.route = handler;
    }),
    routeWebSocket: vi.fn(async (_pattern: any, handler: Handler) => {
      captured.ws = handler;
    }),
    // withPage listens for requests/navigations to record visited origins.
    on: vi.fn(),
    close: vi.fn(async () => {}),
  };
}

function makeBrowser() {
  return {
    newContext: vi.fn(async () => ({
      newPage: vi.fn(async () => makePage()),
      clearCookies: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      // The CDP guard installed by withPage needs a session object.
      newCDPSession: vi.fn(async () => ({ send: vi.fn(async () => {}), on: vi.fn() })),
    })),
    close: vi.fn(async () => {}),
    on: vi.fn(),
  };
}

const { launchMock } = vi.hoisted(() => ({ launchMock: vi.fn() }));
vi.mock('playwright-core', () => ({ chromium: { launch: (...args: any[]) => launchMock(...args) } }));

const { withPage } = await import('../src/shared/browser/browserManager.js');

// Every hostname in these tests resolves to a public IP, so only the literal
// private addresses under test can be blocked.
vi.mock('node:dns/promises', () => ({
  default: { lookup: async () => [{ address: '93.184.216.34' }] },
}));

function makeRequestRoute(url: string) {
  return {
    request: () => ({ url: () => url }),
    continue: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
  };
}

function makeWsRoute(url: string) {
  const server = { send: vi.fn(), onMessage: vi.fn() };
  return {
    url: () => url,
    close: vi.fn(async () => {}),
    connectToServer: vi.fn(() => server),
    onMessage: vi.fn(),
    send: vi.fn(),
    _server: server,
  };
}

/** Run withPage once so the page-level guards get installed. */
async function installGuards() {
  launchMock.mockResolvedValue(makeBrowser());
  captured.route = undefined;
  captured.ws = undefined;
  await withPage(async () => 'ok');
  expect(captured.route).toBeTypeOf('function');
  expect(captured.ws).toBeTypeOf('function');
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('browser guard — http', () => {
  it('blocks a request to the cloud metadata address', async () => {
    await installGuards();
    const route = makeRequestRoute('http://169.254.169.254/latest/meta-data/');
    await captured.route!(route);

    expect(route.abort).toHaveBeenCalled();
    expect(route.continue).not.toHaveBeenCalled();
  });

  it('allows a public request', async () => {
    await installGuards();
    const route = makeRequestRoute('https://example.com/img.png');
    await captured.route!(route);

    expect(route.continue).toHaveBeenCalled();
    expect(route.abort).not.toHaveBeenCalled();
  });
});

describe('browser guard — websocket', () => {
  it('never connects to a private ws:// host', async () => {
    await installGuards();
    const ws = makeWsRoute('ws://169.254.169.254/ws');
    await captured.ws!(ws);

    expect(ws.connectToServer).not.toHaveBeenCalled();
    expect(ws.close).toHaveBeenCalled();
  });

  it('never connects to a private wss:// host', async () => {
    await installGuards();
    const ws = makeWsRoute('wss://10.0.0.5/socket');
    await captured.ws!(ws);

    expect(ws.connectToServer).not.toHaveBeenCalled();
    expect(ws.close).toHaveBeenCalled();
  });

  it('connects to a public wss:// host', async () => {
    await installGuards();
    const ws = makeWsRoute('wss://example.com/socket');
    await captured.ws!(ws);

    expect(ws.connectToServer).toHaveBeenCalled();
    expect(ws.close).not.toHaveBeenCalled();
  });
});
