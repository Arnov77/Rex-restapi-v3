import './setupEnv.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// /p/<id> links were kept in an in-process Map, so a restart or deploy turned
// every link shared in the last DOWNLOAD_PROXY_TTL_SEC (1 hour) into a 404, and
// a second instance could not resolve links the first created.
//
// The store is now backed by `rexapi.short_proxy_links`. "Restart" here means
// a fresh module instance against the same database — evicting every cached
// module is precisely what a redeploy does.

const rows = new Map<string, { id: string; token: string; expires_at: string }>();

/** Minimal stand-in for the Supabase query builder the store uses. */
const fakeClient = () => ({
  from: () => ({
    insert: (row: { id: string; token: string; expires_at: string }) => {
      if (rows.has(row.id)) return Promise.resolve({ error: { code: '23505', message: 'duplicate' } });
      rows.set(row.id, row);
      return Promise.resolve({ error: null });
    },
    select: () => ({
      eq: (_col: string, id: string) => ({
        maybeSingle: async () => ({ data: rows.get(id) ?? null, error: null }),
      }),
    }),
    delete: () => ({
      lt: async (_col: string, iso: string) => {
        for (const [id, row] of rows) if (new Date(row.expires_at).getTime() < new Date(iso).getTime()) rows.delete(id);
        return { error: null };
      },
    }),
  }),
}) as any;

beforeEach(() => {
  rows.clear();
  vi.resetModules();
});

describe('short link store survives a restart', () => {
  it('resolves a link created by a previous process instance', async () => {
    // Instance A: create a link.
    const a = await import('../src/modules/downloaders/_proxy/short-store.js');
    a.initShortStore(fakeClient());
    const id = await a.put('payload.signature', 3_600_000);

    // "Deploy": the module is reloaded, so all process memory is gone.
    vi.resetModules();
    const b = await import('../src/modules/downloaders/_proxy/short-store.js');
    b.initShortStore(fakeClient());

    expect(await b.get(id)).toBe('payload.signature');
  });

  it('still returns null for expired links', async () => {
    const s = await import('../src/modules/downloaders/_proxy/short-store.js');
    s.initShortStore(fakeClient());
    const id = await s.put('payload.signature', -1);

    expect(await s.get(id)).toBeNull();
  });
});
