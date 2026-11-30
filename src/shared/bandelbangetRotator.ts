import OpenAI from 'openai';
import { AppError } from '@shared/errors.js';
import { createRotator } from './keyRotator.js';

/** Bandelbanget retries only on rate-limit errors (429). */
function isRateLimitError(err: unknown): boolean {
  const msg = String((err as any)?.message ?? '').toLowerCase();
  const status = (err as any)?.status ?? (err as any)?.statusCode ?? 0;
  return status === 429 || msg.includes('429') || msg.includes('rate limit') || msg.includes('quota');
}

const rotate = createRotator({
  envVar: 'BANDELBANGET_API_KEYS',
  notConfiguredCode: 'BANDELBANGET_NOT_CONFIGURED',
  isRetryable: isRateLimitError,
  exhausted: (count) =>
    new AppError(
      429,
      'BANDELBANGET_ALL_KEYS_EXHAUSTED',
      `Semua Bandelbanget API key kena rate limit (${count} key)`,
    ),
});

export async function withBandelbanget<T>(fn: (client: OpenAI) => Promise<T>): Promise<T> {
  return rotate(
    async (key) =>
      fn(
        new OpenAI({
          apiKey: key,
          baseURL: 'https://routergo.rexapi.my.id/v1',
        }),
      ),
  );
}
