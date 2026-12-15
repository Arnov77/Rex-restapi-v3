import type { SupabaseClient } from '@supabase/supabase-js';
import { AppError, Internal } from '@shared/errors.js';
import { LruCache } from '@shared/utils/lruCache.js';
import type { ChangelogItem, UpdateChangelogBody } from './changelog.schemas.js';

/**
 * Changelog storage. Rows live in `rexapi.changelog` (see the migration in
 * supabase/migrations). Reads are cached for a minute — the dashboard polls
 * nothing, but the public list is hit on every page load, so a short TTL keeps
 * Supabase quiet without making a new post feel stale.
 */

const TABLE = 'changelog';
const CACHE_TTL_MS = 60_000;

export interface ChangelogRow {
  id: string;
  title: string;
  body: string | null;
  date: string | null;
  published: boolean;
  created_at: string;
  updated_at: string;
}

const cache = new LruCache<string, ChangelogRow[]>({ max: 20, ttlMs: CACHE_TTL_MS });

function bust() {
  cache.clear();
}

export function changelogRepo(db: SupabaseClient) {
  return {
    /** Published entries, newest first — what the public endpoint returns. */
    async listPublic(limit: number): Promise<ChangelogRow[]> {
      const key = `public:${limit}`;
      const hit = cache.get(key);
      if (hit) return hit;

      const { data, error } = await db
        .from(TABLE)
        .select('id,title,body,date,published,created_at,updated_at')
        .eq('published', true)
        .order('created_at', { ascending: false })
        .limit(limit);

      if (error) {
        // Table missing (migration not applied yet) is a deploy state, not a
        // bug: return an empty list so the dashboard shows its bundled notes.
        if (/could not find the table|does not exist/i.test(error.message)) {
          return [];
        }
        throw Internal(`changelog.listPublic: ${error.message}`);
      }
      const rows = (data ?? []) as ChangelogRow[];
      cache.set(key, rows);
      return rows;
    },

    /** Everything, drafts included — admin list. */
    async listAll(limit: number): Promise<ChangelogRow[]> {
      const { data, error } = await db
        .from(TABLE)
        .select('id,title,body,date,published,created_at,updated_at')
        .order('created_at', { ascending: false })
        .limit(limit);

      if (error) {
        if (/could not find the table|does not exist/i.test(error.message)) return [];
        throw Internal(`changelog.listAll: ${error.message}`);
      }
      return (data ?? []) as ChangelogRow[];
    },

    async create(input: ChangelogItem): Promise<ChangelogRow> {
      const { data, error } = await db
        .from(TABLE)
        .insert({
          title: input.title,
          body: input.body ?? null,
          date: input.date ?? null,
          published: input.published,
        })
        .select('id,title,body,date,published,created_at,updated_at')
        .single();

      if (error) throw Internal(`changelog.create: ${error.message}`);
      bust();
      return data as ChangelogRow;
    },

    async update(id: string, input: UpdateChangelogBody): Promise<ChangelogRow> {
      const patch: Record<string, unknown> = {};
      if (input.title !== undefined) patch.title = input.title;
      if (input.body !== undefined) patch.body = input.body;
      if (input.date !== undefined) patch.date = input.date;
      if (input.published !== undefined) patch.published = input.published;

      if (!Object.keys(patch).length) {
        throw new AppError(400, 'CHANGELOG_EMPTY_UPDATE', 'Nothing to update');
      }
      patch.updated_at = new Date().toISOString();

      const { data, error } = await db
        .from(TABLE)
        .update(patch)
        .eq('id', id)
        .select('id,title,body,date,published,created_at,updated_at')
        .single();

      if (error) throw Internal(`changelog.update: ${error.message}`);
      if (!data) throw new AppError(404, 'CHANGELOG_NOT_FOUND', 'Entry not found');
      bust();
      return data as ChangelogRow;
    },

    async remove(id: string): Promise<void> {
      const { error } = await db.from(TABLE).delete().eq('id', id);
      if (error) throw Internal(`changelog.remove: ${error.message}`);
      bust();
    },

    bust,
  };
}
