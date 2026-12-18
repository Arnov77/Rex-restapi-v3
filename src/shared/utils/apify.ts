/**
 * Apify token rotation.
 *
 * Every Apify-backed feature (Instagram, TikTok, Facebook, Spotify, TikTok
 * downloader, music recognition) used to read APIFY_API_TOKEN directly and
 * build its own request. That meant one shared rate limit and one shared
 * credit pool: the day that account ran dry, every endpoint died together.
 *
 * `apifyRunSync` centralises the call and rotates across APIFY_API_TOKENS
 * (comma-separated). A token that answers 401/403/429 is put on cooldown and
 * the next one is tried, so a drained account degrades to the remaining
 * tokens instead of taking the whole API down.
 *
 * APIFY_API_TOKEN still works on its own — it is just the single-token case.
 */

import { AppError, Internal } from '@shared/errors.js';

/** How long a token that refused us is skipped. */
const COOLDOWN_MS = 5 * 60 * 1000;

interface TokenState {
  token: string;
  /** Short label for logs: never print the whole secret. */
  label: string;
  cooldownUntil: number;
  /** Sticky: a token that ran out of monthly credit will not recover quickly. */
  exhausted: boolean;
}

let states: TokenState[] | null = null;
let cursor = 0;

function labelFor(token: string): string {
  return token.length > 8 ? `${token.slice(0, 4)}…${token.slice(-4)}` : 'token';
}

/** Reads the token list once; falls back to the single-token variable. */
function tokens(): TokenState[] {
  if (states) return states;

  const raw = process.env.APIFY_API_TOKENS?.trim();
  const list = raw
    ? raw.split(',').map((t) => t.trim()).filter(Boolean)
    : [process.env.APIFY_API_TOKEN?.trim()].filter((t): t is string => !!t);

  states = list.map((token) => ({
    token,
    label: labelFor(token),
    cooldownUntil: 0,
    exhausted: false,
  }));
  return states;
}

/** True when at least one token could serve a request right now. */
export function hasApifyToken(): boolean {
  return tokens().length > 0;
}

export interface ApifyRunOptions {
  /** Abort signal for the whole attempt sequence. */
  signal?: AbortSignal;
  /** Per-token timeout. Defaults to 90s. */
  timeoutMs?: number;
}

export class ApifyError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body = '',
  ) {
    super(message);
    this.name = 'ApifyError';
  }
}

/**
 * Runs an Apify actor synchronously and returns its dataset items.
 *
 * Throws `ApifyError` with the *last* failure so callers keep their existing
 * status-code handling (401/403 → misconfigured, 429 → out of credit, …).
 */
export async function apifyRunSync<T = unknown>(
  actorId: string,
  input: unknown,
  options: ApifyRunOptions = {},
): Promise<T[]> {
  const pool = tokens();
  if (!pool.length) {
    throw new AppError(
      503,
      'APIFY_NOT_CONFIGURED',
      'No Apify token configured (set APIFY_API_TOKEN or APIFY_API_TOKENS).',
    );
  }

  const now = Date.now();
  const usable = pool.filter((s) => !s.exhausted && s.cooldownUntil <= now);

  if (!usable.length) {
    // Everything is cooling down or drained — recover the soonest one so the
    // caller gets a real answer from Apify rather than our guess.
    const soonest = [...pool].sort((a, b) => a.cooldownUntil - b.cooldownUntil)[0]!;
    soonest.cooldownUntil = 0;
    soonest.exhausted = false;
    usable.push(soonest);
  }

  let lastError: ApifyError | null = null;

  for (let i = 0; i < usable.length; i += 1) {
    const state = usable[(cursor + i) % usable.length]!;

    try {
      const res = await fetch(
        `https://api.apify.com/v2/acts/${actorId}/run-sync-get-dataset-items?token=${encodeURIComponent(state.token)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(input ?? {}),
          signal: options.signal ?? AbortSignal.timeout(options.timeoutMs ?? 90_000),
        },
      );

      if (res.ok) {
        // Advance the cursor so load spreads over the pool.
        cursor = (cursor + i + 1) % usable.length;
        const json = await res.json().catch(() => []);
        return Array.isArray(json) ? (json as T[]) : [];
      }

      const body = (await res.text().catch(() => '')).slice(0, 300);

      if (res.status === 401 || res.status === 403) {
        state.exhausted = true;
        lastError = new ApifyError(res.status, `Apify rejected token ${state.label}`, body);
        continue;
      }
      if (res.status === 429) {
        // Monthly credit exhaustion surfaces as 429; a plain rate limit
        // recovers within the window. Cooldown covers both, capped at 12h.
        const retryAfter = Number(res.headers.get('retry-after'));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 12 * 60 * 60 * 1000)
          : COOLDOWN_MS;
        state.cooldownUntil = Date.now() + waitMs;
        lastError = new ApifyError(429, `Apify rate limited token ${state.label}`, body);
        continue;
      }

      // 4xx/5xx caused by the request itself — rotating will not help.
      throw new ApifyError(res.status, `Apify returned ${res.status}`, body);
    } catch (err) {
      if (err instanceof ApifyError) {
        if (err.status >= 500) {
          lastError = err;
          continue;
        }
        throw err;
      }
      throw Internal(`apify: ${(err as Error).message}`);
    }
  }

  throw lastError ?? new ApifyError(502, 'All Apify tokens failed');
}

/** Test hook: forget cached tokens so env changes take effect. */
export function resetApifyTokens(): void {
  states = null;
  cursor = 0;
}


/**
 * Maps an Apify failure to the project's error shape.
 *
 * Each module names its own codes, so the caller passes the prefix:
 * translateApifyError(err, 'INSTAGRAM') → INSTAGRAM_RATE_LIMITED.
 */
export function translateApifyError(err: unknown, prefix: string): AppError & { statusCode: number } {
  const up = prefix.toUpperCase();
  if (err instanceof ApifyError) {
    if (err.status === 401 || err.status === 403) {
      return new AppError(
        500,
        'APIFY_NOT_CONFIGURED',
        `Apify rejected every configured token (${err.message}).`,
      ) as AppError & { statusCode: number };
    }
    if (err.status === 429) {
      return new AppError(
        429,
        `${up}_RATE_LIMITED`,
        'Apify tokens are out of credit or rate limited',
        undefined,
        'Kuota Apify sedang habis. Coba lagi nanti.',
      ) as AppError & { statusCode: number };
    }
    return new AppError(
      502,
      `${up}_STALK_FAILED`,
      err.body ? `${err.message}: ${err.body}` : err.message,
    ) as AppError & { statusCode: number };
  }
  if (err instanceof AppError) return err as AppError & { statusCode: number };
  return Internal(`${up.toLowerCase()}: ${(err as Error).message}`) as AppError & {
    statusCode: number;
  };
}
