import { GoogleGenAI } from '@google/genai';
import { AppError } from '@shared/errors.js';
import { createRotator } from './keyRotator.js';

/**
 * Gemini retries on rate limit, transient server errors and access-denied.
 * - 429: rate limit / quota habis
 * - 503: model overloaded / unavailable sementara
 * - 500: internal server error Gemini (kadang transient)
 */
function isRetryableError(err: unknown): boolean {
  const msg = String((err as any)?.message ?? '').toLowerCase();
  const status = Number((err as any)?.status ?? (err as any)?.statusCode ?? 0);

  if ([429, 500, 503].includes(status)) return true;
  if (msg.includes('429') || msg.includes('quota') || msg.includes('rate limit')) return true;
  if (msg.includes('503') || msg.includes('unavailable') || msg.includes('overloaded')) return true;
  if (msg.includes('500') || msg.includes('internal server error')) return true;
  if (msg.includes('denied') || msg.includes('403')) return true;

  return false;
}

const rotate = createRotator({
  envVar: 'GEMINI_API_KEYS',
  notConfiguredCode: 'GEMINI_NOT_CONFIGURED',
  isRetryable: isRetryableError,
  logMsg: 'gemini key error',
  // Gemini is the only provider here whose "all keys failed" answer depends on
  // WHY the last key failed: an overloaded model is a 503, not a 429.
  exhausted: (count, lastError) => {
    const lastStatus = (lastError as any)?.status ?? (lastError as any)?.statusCode ?? 429;
    const lastMsg = String((lastError as any)?.message ?? '').toLowerCase();
    const isOverloaded =
      lastStatus === 503 || lastMsg.includes('unavailable') || lastMsg.includes('overloaded');

    return new AppError(
      isOverloaded ? 503 : 429,
      isOverloaded ? 'GEMINI_OVERLOADED' : 'GEMINI_ALL_KEYS_EXHAUSTED',
      isOverloaded
        ? 'Model Gemini sedang overload, coba lagi dalam beberapa saat'
        : `Semua Gemini API key kena rate limit (${count} key)`,
    );
  },
});

/**
 * Jalankan callback dengan Gemini client.
 * Otomatis retry dengan key berikutnya kalau kena error yang bisa di-retry (429, 500, 503).
 */
export async function withGemini<T>(fn: (ai: GoogleGenAI) => Promise<T>): Promise<T> {
  return rotate(async (key) => fn(new GoogleGenAI({ apiKey: key })));
}
