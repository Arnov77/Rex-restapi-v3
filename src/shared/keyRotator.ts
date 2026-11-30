import { loadEnv } from '../config/env.js';
import { AppError } from './errors.js';
import { getLogger, upstreamErrorSummary } from './logger.js';

/**
 * Shared round-robin API key rotator.
 *
 * Every provider rotator (gemini, groq, serpapi, bandelbanget) used the same
 * shape: lazily load a comma-separated key list, hand out the next key in
 * rotation, retry on errors the provider says are retryable, and raise an
 * "all keys exhausted" AppError when none succeeded.
 *
 * Only that skeleton lives here. Retry rules stay per provider via
 * `isRetryable`, and so does the terminal error, so behaviour is identical to
 * the hand-written rotators this replaces.
 */

export interface RotatorOptions {
  /** Env var holding the comma-separated key list. */
  envVar: string;
  /** Extra env vars to fall back on, checked in order. */
  envFallbackVars?: string[];
  /** AppError code thrown when no key is configured. */
  notConfiguredCode: string;
  /** Per-provider retry predicate. Keep each provider's rules as they are. */
  isRetryable: (err: unknown) => boolean;
  /** Terminal error once every key has failed with a retryable error. */
  exhausted: (keyCount: number, lastError: unknown) => AppError;
  /** Log label for a failed key attempt. Omit to skip logging. */
  logMsg?: string;
}

export interface Rotator {
  /** Run `run` with the next key in rotation, retrying on retryable errors. */
  <T>(run: (key: string, attempt: number) => Promise<T>): Promise<T>;
}

/**
 * Build a rotator. Keys load lazily on first use (so importing a rotator in a
 * test that never calls it cannot throw for a missing env var) and are cached
 * for the process lifetime, matching the previous behaviour.
 */
export function createRotator(opts: RotatorOptions): Rotator {
  let keys: string[] = [];
  let currentIndex = 0;

  function loadKeys(): string[] {
    if (keys.length > 0) return keys;

    const env = loadEnv() as unknown as Record<string, string | undefined>;
    const names = [opts.envVar, ...(opts.envFallbackVars ?? [])];
    let raw = '';
    for (const name of names) {
      const value = env[name];
      if (value) {
        raw = value;
        break;
      }
    }

    keys = raw
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean);
    if (keys.length === 0) {
      throw new AppError(503, opts.notConfiguredCode, `${names[0]} belum di-set di environment`);
    }
    return keys;
  }

  function nextKey(): string {
    const k = loadKeys();
    const key = k[currentIndex % k.length]!;
    currentIndex = (currentIndex + 1) % k.length;
    return key;
  }

  return async function rotate(fn) {
    const allKeys = loadKeys();
    let lastError: unknown;

    for (let attempt = 0; attempt < allKeys.length; attempt++) {
      const key = nextKey();
      try {
        return await fn(key, attempt);
      } catch (err) {
        if (opts.logMsg) {
          // Only message/status: provider bodies can echo the request content.
          getLogger().warn(
            { ...upstreamErrorSummary(err), key: attempt + 1 },
            opts.logMsg,
          );
        }
        if (opts.isRetryable(err)) {
          lastError = err;
          continue;
        }
        throw err;
      }
    }

    throw opts.exhausted(allKeys.length, lastError);
  };
}
