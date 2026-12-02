import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// env.ts re-runs `import 'dotenv/config'` whenever modules are reset; stub it
// so a real .env cannot refill the variables these tests clear.
vi.mock('dotenv/config', () => ({}));

const baseEnv: Record<string, string> = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
  JWT_SECRET: 'test-secret-test-secret-test-secret-1234',
  JWT_EXPIRES_IN: '1h',
  API_KEY_ENC_KEY: '0'.repeat(64),
  SUPABASE_URL: 'http://localhost',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role',
};

const MAIL_KEYS = [
  'MAIL_PROVIDER',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASS',
  'SMTP_FROM',
  'CLOUDMAIL_BASE_URL',
  'CLOUDMAIL_EMAIL',
  'CLOUDMAIL_PASSWORD',
  'CLOUDMAIL_FROM',
  'CLOUDMAIL_FROM_NAME',
  'CLOUDMAIL_ACCOUNT_ID',
  'CLOUDMAIL_TIMEOUT_MS',
];

async function loadWith(overrides: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(baseEnv)) process.env[k] = v;
  for (const k of MAIL_KEYS) delete process.env[k];
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return import('../src/shared/mailer.js');
}

type Call = { url: string; init: RequestInit };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function stubFetch(responses: Array<() => Response>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      const next = responses.shift();
      if (!next) throw new Error(`unexpected fetch: ${String(input)}`);
      return next();
    })
  );
  return calls;
}

const cloudMailEnv = {
  MAIL_PROVIDER: 'cloudmail',
  CLOUDMAIL_BASE_URL: 'https://mail.example.com/api',
  CLOUDMAIL_EMAIL: 'bot@example.com',
  CLOUDMAIL_PASSWORD: 'secret-password',
  CLOUDMAIL_FROM: 'Rex API <no-reply@example.com>',
};

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('mail driver selection', () => {
  it('uses Cloud Mail when CLOUDMAIL_BASE_URL is set without MAIL_PROVIDER', async () => {
    const { mailDriver, mailerConfigured } = await loadWith({
      CLOUDMAIL_BASE_URL: 'https://mail.example.com',
      CLOUDMAIL_EMAIL: 'bot@example.com',
      CLOUDMAIL_PASSWORD: 'secret-password',
      SMTP_HOST: 'smtp.example.com',
      SMTP_USER: 'smtp@example.com',
      SMTP_PASS: 'smtp-pass',
    });

    expect(mailDriver()).toBe('cloudmail');
    expect(mailerConfigured()).toBe(true);
  });

  it('keeps SMTP as the default when no Cloud Mail endpoint is configured', async () => {
    const { mailDriver } = await loadWith({});

    expect(mailDriver()).toBe('smtp');
  });

  it('reports an unconfigured Cloud Mail driver instead of claiming to be ready', async () => {
    const { mailerConfigured } = await loadWith({
      CLOUDMAIL_BASE_URL: 'https://mail.example.com',
      CLOUDMAIL_EMAIL: 'bot@example.com',
    });

    expect(mailerConfigured()).toBe(false);
  });

  it('rejects MAIL_PROVIDER=cloudmail with missing credentials at boot', async () => {
    vi.resetModules();
    for (const [k, v] of Object.entries(baseEnv)) process.env[k] = v;
    for (const k of MAIL_KEYS) delete process.env[k];
    process.env.MAIL_PROVIDER = 'cloudmail';
    process.env.CLOUDMAIL_BASE_URL = 'https://mail.example.com';

    const { loadEnv } = await import('../src/config/env.js');
    expect(() => loadEnv()).toThrow(/CLOUDMAIL_EMAIL/);
    expect(() => loadEnv()).toThrow(/CLOUDMAIL_PASSWORD/);
  });
});

describe('Cloud Mail send', () => {
  it('logs in, resolves the sender account, and posts the message payload', async () => {
    const calls = stubFetch([
      () => jsonResponse({ code: 200, data: { token: 'tok-1' } }),
      () =>
        jsonResponse({
          code: 200,
          data: [{ accountId: 7, email: 'no-reply@example.com', name: 'Rex API' }],
        }),
      () => jsonResponse({ code: 200, data: [{ emailId: 42 }] }),
    ]);

    const { sendMail } = await loadWith(cloudMailEnv);
    await sendMail({
      to: 'user@example.net',
      subject: 'Reset password',
      text: 'Hello\nworld',
      html: '<p>Hello</p>',
    });

    expect(calls).toHaveLength(3);
    expect(calls[0]!.url).toBe('https://mail.example.com/api/login');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      email: 'bot@example.com',
      password: 'secret-password',
    });

    expect(calls[1]!.url).toContain('https://mail.example.com/api/account/list');
    expect((calls[1]!.init.headers as Record<string, string>).authorization).toBe('tok-1');

    expect(calls[2]!.url).toBe('https://mail.example.com/api/email/send');
    const headers = calls[2]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe('tok-1');
    expect(JSON.parse(String(calls[2]!.init.body))).toMatchObject({
      accountId: 7,
      name: 'Rex API',
      receiveEmail: ['user@example.net'],
      subject: 'Reset password',
      content: '<p>Hello</p>',
      text: 'Hello\nworld',
      ccEmail: [],
      bccEmail: [],
    });
  });

  it('reuses the token and skips account lookup when CLOUDMAIL_ACCOUNT_ID is set', async () => {
    const calls = stubFetch([
      () => jsonResponse({ code: 200, data: { token: 'tok-1' } }),
      () => jsonResponse({ code: 200, data: [{ emailId: 1 }] }),
      () => jsonResponse({ code: 200, data: [{ emailId: 2 }] }),
    ]);

    const { sendMail } = await loadWith({ ...cloudMailEnv, CLOUDMAIL_ACCOUNT_ID: '7' });
    await sendMail({ to: 'a@example.net', subject: 'One', text: 'first' });
    await sendMail({ to: 'b@example.net', subject: 'Two', text: 'second' });

    expect(calls).toHaveLength(3);
    expect(calls.filter((c) => c.url.endsWith('/login'))).toHaveLength(1);
    expect(calls.some((c) => c.url.includes('/account/list'))).toBe(false);
    expect(JSON.parse(String(calls[1]!.init.body))).toMatchObject({
      accountId: 7,
      content: '<p>first</p>',
    });
  });

  it('re-logs in and retries once when the token is rejected', async () => {
    const calls = stubFetch([
      () => jsonResponse({ code: 200, data: { token: 'stale' } }),
      () => jsonResponse({ code: 401, message: 'unauthorized' }),
      () => jsonResponse({ code: 200, data: { token: 'fresh' } }),
      () => jsonResponse({ code: 200, data: [{ emailId: 1 }] }),
    ]);

    const { sendMail } = await loadWith({ ...cloudMailEnv, CLOUDMAIL_ACCOUNT_ID: '7' });
    await sendMail({ to: 'user@example.net', subject: 'Hi', text: 'body' });

    expect(calls).toHaveLength(4);
    expect((calls[1]!.init.headers as Record<string, string>).authorization).toBe('stale');
    expect((calls[3]!.init.headers as Record<string, string>).authorization).toBe('fresh');
  });

  it('surfaces the API error message when Cloud Mail refuses the send', async () => {
    stubFetch([
      () => jsonResponse({ code: 200, data: { token: 'tok-1' } }),
      () => jsonResponse({ code: 403, message: '发送功能已关闭' }),
    ]);

    const { sendMail } = await loadWith({ ...cloudMailEnv, CLOUDMAIL_ACCOUNT_ID: '7' });

    await expect(sendMail({ to: 'user@example.net', subject: 'Hi', text: 'body' })).rejects.toThrow(
      /发送功能已关闭/
    );
  });
});
