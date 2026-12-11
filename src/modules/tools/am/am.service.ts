import { randomBytes, randomInt } from 'node:crypto';
import { AM } from './am.constants.js';

/**
 * Small amount of code from the reverse-engineered tool, adapted to fetch:
 *  - magic link request (getOobConfirmationCode)
 *  - email link sign-in (emailLinkSignin)
 *  - Play purchase replay (verifyPurchase)
 *
 * The request headers impersonate the Android client because both the
 * Firebase key and verifyPurchase are restricted to that app.
 */

type Json = Record<string, unknown>;

const androidHeaders = (): Record<string, string> => ({
  'content-type': 'application/json',
  'x-android-package': AM.androidPackage,
  'x-android-cert': AM.androidCert,
  'user-agent': AM.userAgent,
});

/** Random client IP for the spoof headers the original tool sets. */
function randomIp(): string {
  return [randomInt(1, 255), randomInt(0, 255), randomInt(0, 255), randomInt(1, 255)].join('.');
}

/**
 * Add the rotating IP headers. The upstream endpoints (and any proxy in
 * front of them) see a different address per request, which softens
 * per-IP rate limiting.
 */
function spoofed(headers: Record<string, string>): Record<string, string> {
  const ip = randomIp();
  return {
    ...headers,
    'x-forwarded-for': ip,
    'x-real-ip': ip,
    'client-ip': ip,
    'x-client-ip': ip,
    'x-originating-ip': ip,
    'x-cluster-client-ip': ip,
  };
}

/** Firebase error bodies are nested; return the message when possible. */
export function firebaseMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

async function postJson(url: string, body: Json, headers: Record<string, string>) {
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  if (!res.ok) {
    throw new Error(typeof data === 'object' ? JSON.stringify(data) : String(data));
  }
  return data as Json;
}

/** Build the order id that verifyPurchase reports back. */
export function makeOrderId(custom?: string | null): string {
  if (custom && custom.trim()) {
    const clean = custom.trim();
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(clean)) {
      throw new Error('orderId hanya boleh huruf, angka, titik, titik dua, garis bawah, strip (maks 128).');
    }
    return clean;
  }
  return 'neo-' + randomBytes(6).toString('hex');
}

/**
 * Pending order ids, keyed by email. send-link stores the value the caller
 * wants; verify consumes it. TTL prevents unbounded growth if a link is
 * never used.
 */
const pendingOrders = new Map<string, { orderId: string; at: number }>();
const PENDING_TTL_MS = 30 * 60 * 1000;

export function rememberOrderId(email: string, orderId: string): void {
  pendingOrders.set(email.toLowerCase(), { orderId, at: Date.now() });
}

export function takeOrderId(email: string): string | null {
  const key = email.toLowerCase();
  const row = pendingOrders.get(key);
  if (!row) return null;
  pendingOrders.delete(key);
  if (Date.now() - row.at > PENDING_TTL_MS) return null;
  return row.orderId;
}

/** POST getOobConfirmationCode — sends the magic link email. */
export async function sendLink(email: string): Promise<void> {
  await postJson(
    `${AM.identityBase}/createAuthUri?key=${AM.apiKey}`,
    { identifier: email, continueUri: 'http://localhost' },
    spoofed(androidHeaders()),
  );

  await postJson(
    `${AM.identityBase}/getOobConfirmationCode?key=${AM.apiKey}`,
    {
      requestType: 6,
      email,
      androidInstallApp: true,
      canHandleCodeInApp: true,
      continueUrl: 'https://alightcreative.com?ui_sid=0366624874&ui_sd=0',
      iosBundleId: AM.androidPackage,
      androidPackageName: AM.androidPackage,
      androidMinimumVersion: '585',
      clientType: 'CLIENT_TYPE_ANDROID',
    },
    spoofed(androidHeaders()),
  );
}

/** Pull oobCode out of a pasted magic link, nested link, or raw code. */
export function extractOobCode(raw: string): string | null {
  if (!raw) return null;
  let s = raw.replace(/&amp;/g, '&');
  try {
    s = decodeURIComponent(s);
  } catch {
    // keep the original string
  }

  try {
    const url = new URL(s);
    const direct = url.searchParams.get('oobCode');
    if (direct) return direct.replace(/[^a-zA-Z0-9_-]/g, '');
    for (const key of ['link', 'q', 'url']) {
      const nested = url.searchParams.get(key);
      if (!nested) continue;
      try {
        const inner = new URL(nested).searchParams.get('oobCode');
        if (inner) return inner.replace(/[^a-zA-Z0-9_-]/g, '');
      } catch {
        // nested value is not a URL
      }
    }
  } catch {
    // not a URL — fall through to regex
  }

  const match = /oobCode=([a-zA-Z0-9_-]+)/i.exec(s);
  if (match?.[1]) return match[1];

  const trimmed = raw.trim();
  if (/^[a-zA-Z0-9_-]{10,}$/.test(trimmed) && !trimmed.includes('://')) return trimmed;
  return null;
}

export interface AuthResult {
  idToken: string;
  refreshToken: string | null;
  uid: string;
}

/** POST emailLinkSignin — exchanges the oobCode for Firebase tokens. */
export async function authenticate(email: string, rawLink: string): Promise<AuthResult> {
  const code = extractOobCode(rawLink);
  if (!code) throw new Error('oobCode tidak ditemukan di link.');

  const data = await postJson(
    `${AM.identityBase}/emailLinkSignin?key=${AM.apiKey}`,
    { email, oobCode: code, clientType: 'CLIENT_TYPE_ANDROID' },
    spoofed(androidHeaders()),
  );

  const idToken = data.idToken;
  if (typeof idToken !== 'string') throw new Error('Firebase tidak mengembalikan idToken.');
  return {
    idToken,
    refreshToken: typeof data.refreshToken === 'string' ? data.refreshToken : null,
    uid: typeof data.localId === 'string' ? data.localId : '',
  };
}

/** POST verifyPurchase with the static receipt and the chosen order id. */
export async function verifyPurchase(idToken: string, orderId: string): Promise<Json> {
  const headers = spoofed({
    'content-type': 'application/json; charset=utf-8',
    'user-agent': 'okhttp/3.12.1',
    'accept-encoding': 'gzip',
    authorization: `Bearer ${idToken}`,
    'firebase-instance-id-token': AM.instanceIdToken,
  });

  return postJson(
    AM.verifyUrl,
    {
      data: {
        productId: AM.productId,
        token: AM.purchaseToken,
        skuType: 'subs',
        orderId,
      },
    },
    headers,
  );
}
