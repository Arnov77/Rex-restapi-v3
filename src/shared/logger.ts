import type { FastifyBaseLogger } from 'fastify';

/**
 * Shared logger for modules that aren't handed a Fastify instance — key
 * rotators, stores, background helpers.
 *
 * These used to call `console.error`, which writes straight to pm2-out.log,
 * bypassing the structured pino logger and its redaction. The app logger is
 * injected once at startup; the fallback writes a single line to stderr so a
 * misconfigured script still reports something.
 */

let logger: FastifyBaseLogger | null = null;

export function initLogger(log: FastifyBaseLogger): void {
  logger = log;
}

/** Test hook: drop the injected logger. */
export function resetLogger(): void {
  logger = null;
}

export interface AppLogger {
  warn(obj: unknown, msg: string): void;
}

export function getLogger(): AppLogger {
  if (logger) return logger;
  return {
    warn(obj: unknown, msg: string) {
      // No app logger wired (script/test). Keep it structured-ish but short.
      process.stderr.write(`${msg} ${safeJson(obj)}\n`);
    },
  };
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '[unserializable]';
  }
}

/**
 * Short, non-sensitive summary of an upstream error for logs.
 *
 * Only the message and status are kept: provider error `body` values can echo
 * back the request, which for these endpoints means user media or prompts.
 */
export function upstreamErrorSummary(err: unknown): { message: string; status?: number } {
  const e = err as { message?: unknown; status?: unknown; statusCode?: unknown };
  const status = Number(e?.status ?? e?.statusCode ?? 0);
  return {
    message: String(e?.message ?? 'unknown error').slice(0, 200),
    ...(Number.isFinite(status) && status > 0 ? { status } : {}),
  };
}
