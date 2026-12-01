import OpenAI from 'openai';
import { AppError } from '@shared/errors.js';
import { createRotator } from './keyRotator.js';

// Hermes uses the OpenAI client shape, but it is its own provider; this module
// exists so changing it never touches the services backed by other providers.
/** Hermes retries only on rate-limit errors (429). */
function isRateLimitError(err: unknown): boolean {
  const msg = String((err as any)?.message ?? '').toLowerCase();
  const status = (err as any)?.status ?? (err as any)?.statusCode ?? 0;
  return status === 429 || msg.includes('429') || msg.includes('rate limit') || msg.includes('quota');
}

const rotate = createRotator({
  envVar: 'HERMES_API_KEYS',
  notConfiguredCode: 'HERMES_NOT_CONFIGURED',
  isRetryable: isRateLimitError,
  exhausted: (count) =>
    new AppError(
      429,
      'HERMES_ALL_KEYS_EXHAUSTED',
      `Semua Hermes API key kena rate limit (${count} key)`,
    ),
});

export async function withHermes<T>(fn: (client: OpenAI) => Promise<T>): Promise<T> {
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
