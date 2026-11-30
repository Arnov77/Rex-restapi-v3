import type { SupabaseClient } from '@supabase/supabase-js';
import { randomBytes } from 'node:crypto';

/**
 * Short URL store — maps a short ID (8-char base64url) to a signed proxy
 * token string.
 *
 * Backed by `rexapi.short_proxy_links` rather than an in-process Map: links
 * are shared with users for up to DOWNLOAD_PROXY_TTL_SEC, so they must
 * survive a restart or a deploy and resolve on any instance.
 *
 * The client is injected once at startup (see app.ts). Until it is, the
 * in-memory fallback below keeps unit tests and scripts working.
 */

const TABLE = 'short_proxy_links';

interface Entry {
  token: string;
  expiresAt: number; // Date.now() millis
}

/** Minimal logger surface, so callers don't need Fastify's full type here. */
export interface ShortStoreLogger {
  warn(obj: unknown, msg: string): void;
}

let db: SupabaseClient<any, any, any> | null = null;
let log: ShortStoreLogger | null = null;
const memory = new Map<string, Entry>();

/** Wire the shared Supabase client (and logger) once at app startup. */
export function initShortStore(
  client: SupabaseClient<any, any, any>,
  logger?: ShortStoreLogger,
): void {
  db = client;
  log = logger ?? null;
}

/** Reset to the in-memory store (tests). */
export function resetShortStore(): void {
  db = null;
  log = null;
  memory.clear();
}

/**
 * Record a persistence failure. Callers degrade to the stateless long URL
 * rather than failing the download, so this is a warning, not an error.
 */
export function warnShortStoreFailure(err: unknown): void {
  log?.warn({ err }, 'short link store unavailable — falling back to long proxy URL');
}

function generateId(): string {
  return randomBytes(6).toString('base64url'); // 6 bytes = 8 base64url chars
}

/**
 * Store a proxy token and return its short ID.
 * @param token - The full signed proxy token (payload.sig)
 * @param ttlMs - Time to live in milliseconds
 */
export async function put(token: string, ttlMs: number): Promise<string> {
  const expiresAt = Date.now() + ttlMs;

  if (!db) {
    let id = generateId();
    while (memory.has(id)) id = generateId();
    memory.set(id, { token, expiresAt });
    return id;
  }

  // Retry on the (extremely unlikely) primary-key collision.
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = generateId();
    const { error } = await db
      .from(TABLE)
      .insert({ id, token, expires_at: new Date(expiresAt).toISOString() });
    if (!error) return id;
    // 23505 = unique violation → try another id; anything else is real.
    if (error.code !== '23505') throw new Error(`short-store.put: ${error.message}`);
    lastError = error;
  }
  throw new Error(`short-store.put: could not allocate an id (${String(lastError)})`);
}

/**
 * Retrieve a token by short ID. Returns null if not found or expired.
 */
export async function get(id: string): Promise<string | null> {
  if (!db) {
    const entry = memory.get(id);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      memory.delete(id);
      return null;
    }
    return entry.token;
  }

  const { data, error } = await db
    .from(TABLE)
    .select('token, expires_at')
    .eq('id', id)
    .maybeSingle<{ token: string; expires_at: string }>();
  if (error) throw new Error(`short-store.get: ${error.message}`);
  if (!data) return null;
  if (new Date(data.expires_at).getTime() <= Date.now()) return null;
  return data.token;
}

/**
 * Delete expired rows. Cheap to call periodically; the index on expires_at
 * keeps it off a full scan.
 */
export async function sweep(): Promise<void> {
  if (!db) {
    const now = Date.now();
    for (const [id, entry] of memory) {
      if (entry.expiresAt <= now) memory.delete(id);
    }
    return;
  }
  const { error } = await db.from(TABLE).delete().lt('expires_at', new Date().toISOString());
  if (error) throw new Error(`short-store.sweep: ${error.message}`);
}

/** Current store size (for observability). Memory mode only; DB mode is unknown. */
export function size(): number {
  return memory.size;
}
