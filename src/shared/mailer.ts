import nodemailer, { type Transporter } from 'nodemailer';
import { loadEnv, type Env } from '../config/env.js';

export type MailDriver = 'smtp' | 'cloudmail';

export type MailOptions = {
  to: string;
  subject: string;
  text: string;
  html?: string;
};

let smtpTransport: Transporter | null = null;

// Cloud Mail tokens are JWTs valid for 30 days by default. Reuse one for a
// shorter window and fall back to a fresh login if the server rejects it.
const CLOUDMAIL_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

let cloudMailToken: { value: string; obtainedAt: number } | null = null;
let cloudMailAccountId: number | null = null;

/** Which transport sendMail() will use, based on env configuration. */
export function mailDriver(): MailDriver {
  const e = loadEnv();
  return e.MAIL_PROVIDER ?? (e.CLOUDMAIL_BASE_URL ? 'cloudmail' : 'smtp');
}

/** Mail delivery is optional; callers check this and degrade instead of crashing. */
export function mailerConfigured(): boolean {
  const e = loadEnv();
  if (mailDriver() === 'cloudmail') {
    return Boolean(e.CLOUDMAIL_BASE_URL && e.CLOUDMAIL_EMAIL && e.CLOUDMAIL_PASSWORD);
  }
  return Boolean(e.SMTP_HOST && e.SMTP_USER && e.SMTP_PASS);
}

export async function sendMail(opts: MailOptions): Promise<void> {
  if (mailDriver() === 'cloudmail') {
    await sendViaCloudMail(loadEnv(), opts);
    return;
  }
  const e = loadEnv();
  await getSmtpTransport(e).sendMail({ from: e.SMTP_FROM || e.SMTP_USER, ...opts });
}

function getSmtpTransport(e: Env): Transporter {
  if (smtpTransport) return smtpTransport;
  smtpTransport = nodemailer.createTransport({
    host: e.SMTP_HOST,
    port: e.SMTP_PORT,
    secure: e.SMTP_PORT === 465,
    auth: { user: e.SMTP_USER, pass: e.SMTP_PASS },
  });
  return smtpTransport;
}

// ── Cloud Mail ───────────────────────────────────────────────────────────
// Cloud Mail exposes a JSON API under /api:
//   POST /api/login          { email, password } -> { token }
//   GET  /api/account/list   -> sender accounts (accountId, email, name)
//   POST /api/email/send     -> queue mail through CF Email or Resend
// The token is sent verbatim in the Authorization header (no "Bearer").

type CloudMailEnvelope<T> = { code: number; message?: string; data?: T };

type CloudMailAccount = { accountId: number; email: string; name?: string };

class CloudMailError extends Error {
  readonly status: number;
  readonly code: number;

  constructor(message: string, status: number, code: number) {
    super(message);
    this.name = 'CloudMailError';
    this.status = status;
    this.code = code;
  }
}

async function sendViaCloudMail(e: Env, opts: MailOptions): Promise<void> {
  const sender = cloudMailSender(e);

  // A rejected token (e.g. revoked from the web UI) is retried once with a
  // fresh login before the failure is surfaced to the caller.
  for (let attempt = 0; ; attempt++) {
    const token = await cloudMailTokenValue(e, attempt > 0);
    try {
      await cloudMailSendOnce(e, token, sender, opts);
      return;
    } catch (err) {
      // Cloud Mail wraps auth failures in a 200 response with code 401.
      if (
        attempt === 0 &&
        err instanceof CloudMailError &&
        (err.status === 401 || err.code === 401)
      ) {
        continue;
      }
      throw err;
    }
  }
}

async function cloudMailSendOnce(
  e: Env,
  token: string,
  sender: { email: string; name: string },
  opts: MailOptions
): Promise<void> {
  const accountId = await cloudMailResolveAccountId(e, token, sender.email);

  // Cloud Mail validates `content` (HTML) and keeps `text` as the plain-text
  // alternative; the field names mirror the web composer's payload.
  await cloudMailRequest(e, '/email/send', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: token,
    },
    body: JSON.stringify({
      accountId,
      name: sender.name,
      sendType: '',
      receiveEmail: [opts.to],
      ccEmail: [],
      bccEmail: [],
      subject: opts.subject,
      content: opts.html ?? textToHtml(opts.text),
      text: opts.text,
      manyType: 'together',
      attachments: [],
    }),
  });
}

async function cloudMailResolveAccountId(
  e: Env,
  token: string,
  fromEmail: string
): Promise<number> {
  if (e.CLOUDMAIL_ACCOUNT_ID) return e.CLOUDMAIL_ACCOUNT_ID;
  if (cloudMailAccountId !== null) return cloudMailAccountId;

  const body = await cloudMailRequest<CloudMailAccount[]>(
    e,
    '/account/list?size=30&accountId=0&lastSort=9999999999',
    { headers: { authorization: token } }
  );

  const accounts = body.data ?? [];
  const match = accounts.find((a) => a.email?.toLowerCase() === fromEmail.toLowerCase());
  const chosen = match ?? (accounts.length === 1 ? accounts[0] : undefined);
  if (!chosen) {
    throw new Error(
      `Cloud Mail: no sender account matches ${fromEmail}. ` +
        'Create it in Cloud Mail or set CLOUDMAIL_ACCOUNT_ID.'
    );
  }

  if (match) cloudMailAccountId = chosen.accountId;
  return chosen.accountId;
}

async function cloudMailTokenValue(e: Env, forceRefresh: boolean): Promise<string> {
  if (
    !forceRefresh &&
    cloudMailToken &&
    Date.now() - cloudMailToken.obtainedAt < CLOUDMAIL_TOKEN_TTL_MS
  ) {
    return cloudMailToken.value;
  }

  const body = await cloudMailRequest<{ token: string }>(e, '/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: e.CLOUDMAIL_EMAIL, password: e.CLOUDMAIL_PASSWORD }),
  });

  const token = body.data?.token;
  if (!token) throw new Error('Cloud Mail login did not return a token');

  cloudMailToken = { value: token, obtainedAt: Date.now() };
  return token;
}

async function cloudMailRequest<T>(
  e: Env,
  path: string,
  init: RequestInit
): Promise<CloudMailEnvelope<T>> {
  const res = await fetch(`${cloudMailApiBase(e)}${path}`, {
    ...init,
    signal: AbortSignal.timeout(e.CLOUDMAIL_TIMEOUT_MS),
  });

  const raw = await res.text();
  let body: CloudMailEnvelope<T>;
  try {
    body = raw ? (JSON.parse(raw) as CloudMailEnvelope<T>) : { code: res.status };
  } catch {
    throw new CloudMailError(
      `Cloud Mail returned a non-JSON response (HTTP ${res.status})`,
      res.status,
      0
    );
  }

  if (!res.ok || body.code !== 200) {
    throw new CloudMailError(
      `Cloud Mail request failed (HTTP ${res.status}, code ${body.code}): ${
        body.message ?? 'unknown error'
      }`,
      res.status,
      body.code
    );
  }

  return body;
}

/** Accepts `https://mail.example.com` and `https://mail.example.com/api`. */
function cloudMailApiBase(e: Env): string {
  const base = (e.CLOUDMAIL_BASE_URL ?? '').replace(/\/+$/, '');
  return base.endsWith('/api') ? base : `${base}/api`;
}

/** Parses `Name <addr@domain>` the same way SMTP_FROM is commonly written. */
function cloudMailSender(e: Env): { email: string; name: string } {
  const raw = (e.CLOUDMAIL_FROM || e.CLOUDMAIL_EMAIL || '').trim();
  const bracketed = raw.match(/^(.*?)\s*<([^<>]+)>$/);
  const email = (bracketed?.[2] ?? raw).trim();
  const name = (e.CLOUDMAIL_FROM_NAME || bracketed?.[1] || email.split('@')[0] || email).trim();
  return { email, name };
}

function textToHtml(text: string): string {
  const escaped = text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
  );
  return `<p>${escaped.replace(/\r?\n/g, '<br>')}</p>`;
}
