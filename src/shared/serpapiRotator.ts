import { AppError } from '@shared/errors.js';
import { createRotator } from './keyRotator.js';

/**
 * SerpAPI retries on auth/forbidden/rate-limit/transient-server errors:
 * a bad key is just as useless to us as an exhausted one.
 */
function isRetryableSerpApiError(err: unknown): boolean {
  const msg = String((err as any)?.message ?? '').toLowerCase();
  const status = (err as any)?.status ?? (err as any)?.statusCode ?? 0;

  return (
    status === 401 ||
    status === 403 ||
    status === 429 ||
    status >= 500 ||
    msg.includes('401') ||
    msg.includes('403') ||
    msg.includes('429') ||
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('exhausted')
  );
}

const rotate = createRotator({
  envVar: 'SERPAPI_KEYS',
  envFallbackVars: ['SERPAPI_KEY'],
  notConfiguredCode: 'SERPAPI_NOT_CONFIGURED',
  isRetryable: isRetryableSerpApiError,
  logMsg: 'serpapi key error',
  exhausted: (count) =>
    new AppError(429, 'SERPAPI_ALL_KEYS_EXHAUSTED', `Semua SerpAPI key gagal atau kena limit (${count} key)`),
});

/**
 * Jalankan callback dengan SerpAPI key.
 * Otomatis retry dengan key berikutnya kalau key sekarang limit/forbidden/error sementara.
 */
export async function withSerpApi<T>(fn: (apiKey: string) => Promise<T>): Promise<T> {
  return rotate(async (key) => fn(key));
}
