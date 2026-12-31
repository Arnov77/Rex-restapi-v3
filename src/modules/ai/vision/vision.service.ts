/**
 * Vision through the project's own OpenAI-compatible router.
 *
 * routergo already fronts every provider we need, and HERMES_API_KEYS is the
 * key it accepts. Using it here keeps vision on the same rail as the chat
 * personas instead of adding a second vendor.
 *
 * The model is asked plainly with no system prompt: the router returns the
 * underlying model (deepseek-v4-1-flash-1017) and nothing of any persona,
 * which was verified before wiring this up.
 */

import { AppError, Internal } from '@shared/errors.js';
import { assertPublicUrl } from '@shared/utils/ssrfGuard.js';
import { LruCache } from '@shared/utils/lruCache.js';
import type { VisionQuery } from './vision.schemas.js';

const BASE = 'https://routergo.rexapi.my.id/v1';

/** Descriptions of the same image are stable enough to reuse. */
const cache = new LruCache<string, VisionResult>({ max: 300, ttlMs: 60 * 60 * 1000 });

export interface VisionResult {
  model: string;
  mode: string;
  text: string;
  usage: { promptTokens: number | null; completionTokens: number | null } | null;
}

/** Rotates across HERMES_API_KEYS, mirroring the Groq rotator's behaviour. */
function keys(): string[] {
  return (process.env.HERMES_API_KEYS ?? '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);
}

function buildInstruction(q: VisionQuery): string {
  if (q.prompt) return q.prompt;

  const id = q.lang === 'id';
  switch (q.mode) {
    case 'ocr':
      return id
        ? 'Bacakan semua teks yang terlihat di gambar ini, apa adanya, tanpa komentar tambahan.'
        : 'Transcribe all visible text in this image exactly, with no extra commentary.';
    case 'both':
      return id
        ? 'Jelaskan isi gambar ini secara singkat, lalu bacakan semua teks yang terlihat.'
        : 'Describe this image briefly, then transcribe all visible text.';
    default:
      return id
        ? 'Jelaskan isi gambar ini secara singkat dan jelas dalam bahasa Indonesia.'
        : 'Describe this image briefly and clearly.';
  }
}

/** Accepts a public URL, a data URI, or bare base64. */
async function toImageUrl(input: string): Promise<string> {
  const value = input.trim();

  if (/^data:image\//i.test(value)) return value;

  if (/^https?:\/\//i.test(value)) {
    // Validate before fetching: this server would otherwise be a proxy for
    // internal addresses.
    await assertPublicUrl(value);

    // The upstream model does not fetch URLs ("This model does not fetch image
    // URLs: send the image as a data: URL"), so download it here and inline it.
    let res: Response;
    try {
      res = await fetch(value, {
        headers: { 'user-agent': 'Mozilla/5.0', accept: 'image/*' },
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new AppError(
        400,
        'VISION_FETCH_FAILED',
        `Could not fetch image: ${(err as Error).message}`,
        undefined,
        'Gambar di URL itu tidak bisa diambil. Coba unggah filenya langsung.',
      );
    }

    if (!res.ok) {
      throw new AppError(
        400,
        'VISION_FETCH_FAILED',
        `Image URL returned ${res.status}`,
        undefined,
        'Gambar di URL itu tidak bisa diambil. Coba unggah filenya langsung.',
      );
    }

    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim();
    if (!type.startsWith('image/')) {
      throw new AppError(
        400,
        'VISION_NOT_IMAGE',
        `URL returned ${type || 'no content-type'}, not an image`,
        undefined,
        'URL itu bukan gambar. Pastikan tautannya langsung ke file gambar.',
      );
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) {
      throw new AppError(400, 'VISION_EMPTY_IMAGE', 'Image URL returned no bytes');
    }
    return `data:${type};base64,${buf.toString('base64')}`;
  }

  // Bare base64: normalise into a data URI so the upstream can decode it.
  const cleaned = value.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    throw new AppError(
      400,
      'VISION_BAD_IMAGE',
      'image must be a public URL, a data URI, or base64',
      undefined,
      'Format gambar tidak dikenali. Kirim URL gambar, data URI, atau base64.',
    );
  }
  return `data:image/jpeg;base64,${cleaned}`;
}

interface ChatResponse {
  model?: string;
  choices?: Array<{
    message?: { content?: string | null; reasoning?: string | null };
    finish_reason?: string;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string };
}

export async function analyse(q: VisionQuery, imageInput: string): Promise<VisionResult> {
  const imageUrl = await toImageUrl(imageInput);
  const instruction = buildInstruction(q);

  const key = `${q.model}|${instruction}|${imageUrl.slice(0, 200)}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const pool = keys();
  if (!pool.length) {
    throw new AppError(
      503,
      'VISION_NOT_CONFIGURED',
      'HERMES_API_KEYS is not set',
      undefined,
      'Fitur vision belum dikonfigurasi di server.',
    );
  }

  const body: {
    model: string;
    max_tokens: number;
    messages: Array<{ role: string; content: unknown }>;
  } = {
    model: q.model,
    max_tokens: q.maxTokens,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: instruction },
          { type: 'image_url', image_url: { url: imageUrl } },
        ],
      },
    ],
  };

  let lastError = '';

  for (const key of pool) {
    let res: Response;
    try {
      res = await fetch(`${BASE}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(90_000),
      });
    } catch (err) {
      throw Internal(`vision: ${(err as Error).message}`);
    }

    if (res.status === 401 || res.status === 429) {
      lastError = `${res.status}`;
      continue; // try the next key
    }

    const payload = (await res.json().catch(() => null)) as ChatResponse | null;

    if (!res.ok) {
      const detail = payload?.error?.message ?? `HTTP ${res.status}`;

      // The upstream complains about the image itself — surface that verbatim,
      // it is the most useful thing to tell the caller.
      if (res.status === 400) {
        throw new AppError(
          400,
          'VISION_BAD_IMAGE',
          detail.slice(0, 300),
          undefined,
          'Gambar tidak bisa dibaca. Pastikan formatnya benar (JPG/PNG/WebP).',
        );
      }
      throw new AppError(502, 'VISION_FAILED', detail.slice(0, 300));
    }

    const choice = payload?.choices?.[0];
    const text = choice?.message?.content?.trim();

    if (!text) {
      // DeepSeek spends tokens on reasoning before emitting content; on a long
      // answer the budget can run out first (finish_reason 'length'). Retry
      // once with a wider budget — the SAME call, not the next key.
      if (choice?.finish_reason === 'length' && body.max_tokens < 2000) {
        body.max_tokens = Math.min(2000, body.max_tokens * 3);
        const retry = await fetch(`${BASE}/chat/completions`, {
          method: 'POST',
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(90_000),
        });
        const retryPayload = (await retry.json().catch(() => null)) as ChatResponse | null;
        const retryText = retryPayload?.choices?.[0]?.message?.content?.trim();
        if (retryText) {
          const result: VisionResult = {
            model: retryPayload?.model ?? q.model,
            mode: q.prompt ? 'custom' : q.mode,
            text: retryText,
            usage: retryPayload?.usage
              ? {
                  promptTokens: retryPayload.usage.prompt_tokens ?? null,
                  completionTokens: retryPayload.usage.completion_tokens ?? null,
                }
              : null,
          };
          cache.set(key, result);
          return result;
        }
      }
      throw new AppError(
        502,
        'VISION_EMPTY',
        `Model returned no text (finish_reason: ${choice?.finish_reason ?? 'unknown'})`,
        undefined,
        'Model tidak menghasilkan jawaban. Coba lagi atau persempit pertanyaannya.',
      );
    }

    const result: VisionResult = {
      model: payload?.model ?? q.model,
      mode: q.prompt ? 'custom' : q.mode,
      text,
      usage: payload?.usage
        ? {
            promptTokens: payload.usage.prompt_tokens ?? null,
            completionTokens: payload.usage.completion_tokens ?? null,
          }
        : null,
    };

    cache.set(key, result);
    return result;
  }

  throw new AppError(
    429,
    'VISION_ALL_KEYS_EXHAUSTED',
    `Every router key failed (${lastError})`,
    undefined,
    'Kuota vision sedang habis. Coba lagi sebentar lagi.',
  );
}

export const visionService = { analyse };
