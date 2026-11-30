import Groq from 'groq-sdk';
import { AppError } from '@shared/errors.js';
import { createRotator } from './keyRotator.js';

/** Groq retries only on rate-limit errors (429). */
function isRateLimitError(err: unknown): boolean {
  const msg = String((err as any)?.message ?? '').toLowerCase();
  const status = (err as any)?.status ?? (err as any)?.statusCode ?? 0;
  return status === 429 || msg.includes('429') || msg.includes('rate limit') || msg.includes('quota');
}

const rotate = createRotator({
  envVar: 'GROQ_API_KEYS',
  notConfiguredCode: 'GROQ_NOT_CONFIGURED',
  isRetryable: isRateLimitError,
  exhausted: (count) =>
    new AppError(429, 'GROQ_ALL_KEYS_EXHAUSTED', `Semua Groq API key kena rate limit (${count} key)`),
});

export async function withGroq<T>(fn: (client: Groq) => Promise<T>): Promise<T> {
  return rotate(async (key) => fn(new Groq({ apiKey: key })));
}
