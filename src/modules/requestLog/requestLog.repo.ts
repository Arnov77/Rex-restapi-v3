import type { SupabaseClient } from '@supabase/supabase-js';
import { Internal } from '@shared/errors.js';

/**
 * Server-side request log.
 *
 * One row per API call. This is the only way a request made outside the
 * dashboard (a bot, curl, another device) can show up in "Recent requests".
 *
 * Cost rules, in order of importance:
 *  - never block the response: writes are fire-and-forget and batched
 *  - never log the query string (it can carry tokens) or the body
 *  - drop rows on a schedule; a request log left to grow is a bill, not a feature
 */

const TABLE = 'request_log';
const RETENTION_DAYS = 7;

export interface RequestLogEntry {
  keyId: string | null;
  userId: string | null;
  method: string;
  path: string;
  status: number;
  durationMs: number;
}

export interface RequestLogRow extends RequestLogEntry {
  id: number;
  createdAt: string;
}

/** Paths that must never be logged: noise, or actively sensitive. */
const IGNORED_PREFIXES = [
  '/api/health',
  // Self-service traffic the dashboard makes on its own behalf — polling
  // /api/me/usage, /api/me, the request list itself. Logging those fills the
  // panel with the act of reading the panel and pushes real calls out.
  '/api/me',   // matches /api/me and /api/me/* — the bare route was slipping through
  '/internal/',
  '/docs',
  '/assets/',
  '/css/',
  '/js/',
  '/fonts/',
  '/s/',
];

export function shouldLog(path: string): boolean {
  const clean = path.split('?')[0] ?? path;
  return !IGNORED_PREFIXES.some((p) => clean.startsWith(p));
}

/** Strip the query string: it may carry api keys or tokens. */
export function cleanPath(url: string): string {
  return url.split('?')[0] ?? url;
}

export function requestLogRepo(db: SupabaseClient) {
  return {
    async insert(entry: RequestLogEntry): Promise<void> {
      const { error } = await db.from(TABLE).insert({
        key_id: entry.keyId,
        user_id: entry.userId,
        method: entry.method,
        path: entry.path,
        status: entry.status,
        duration_ms: Math.max(0, Math.round(entry.durationMs)),
      });
      if (error) throw Internal(`requestLog.insert: ${error.message}`);
    },

    /** Newest first, optionally scoped to one key. */
    async list(opts: {
      keyId?: string;
      limit?: number;
      before?: string;
    } = {}): Promise<RequestLogRow[]> {
      const limit = Math.min(Math.max(opts.limit ?? 25, 1), 100);

      let q = db
        .from(TABLE)
        .select('id,key_id,user_id,method,path,status,duration_ms,created_at')
        .order('created_at', { ascending: false })
        .limit(limit);

      if (opts.keyId) q = q.eq('key_id', opts.keyId);
      if (opts.before) q = q.lt('created_at', opts.before);

      const { data, error } = await q;
      if (error) {
        // Before the migration runs, behave like an empty log rather than
        // breaking the dashboard's Recent panel.
        if (/could not find the table|does not exist/i.test(error.message)) return [];
        throw Internal(`requestLog.list: ${error.message}`);
      }

      return (data ?? []).map((r) => ({
        id: Number(r.id),
        keyId: r.key_id,
        userId: r.user_id,
        method: r.method,
        path: r.path,
        status: r.status,
        durationMs: r.duration_ms,
        createdAt: r.created_at,
      }));
    },

    /**
     * How many requests this key made today (UTC).
     *
     * `usage_daily` only counts keys with a numeric daily_limit — a key with
     * dailyLimit: null skips the quota plugin entirely, so its "Requests
     * today" card read 0 forever. request_log records every keyed request, so
     * count from there instead.
     */
    async countToday(keyId: string): Promise<number> {
      const start = new Date();
      start.setUTCHours(0, 0, 0, 0);

      const { count, error } = await db
        .from(TABLE)
        .select('id', { count: 'exact', head: true })
        .eq('key_id', keyId)
        .gte('created_at', start.toISOString());

      if (error) {
        if (/could not find the table|does not exist/i.test(error.message)) return 0;
        throw Internal(`requestLog.countToday: ${error.message}`);
      }
      return count ?? 0;
    },

    /** Delete rows older than the retention window. Called on a timer. */
    async prune(days = RETENTION_DAYS): Promise<number> {
      const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
      const { error, count } = await db
        .from(TABLE)
        .delete({ count: 'estimated' })
        .lt('created_at', cutoff);
      if (error) throw Internal(`requestLog.prune: ${error.message}`);
      return count ?? 0;
    },
  };
}
