import { AppError, Internal } from '@shared/errors.js';
import { LruCache } from '@shared/utils/lruCache.js';
import { assertPublicUrl } from '@shared/utils/ssrfGuard.js';
import { resolveShareUrl } from '@shared/utils/shareUrl.js';
import { mlbbDex } from '@shared/utils/mlbbdex.js';
import { formatLevel, type MlbbCardQuery } from './mlbbcard.schemas.js';

export interface MlbbCardResult {
  buffer: Buffer;
  mimeType: 'image/png';
}

const CACHE_MAX = 120;
const CACHE_TTL_MS = 30 * 60 * 1000;
const cache = new LruCache<string, MlbbCardResult>({ max: CACHE_MAX, ttlMs: CACHE_TTL_MS });
const inflight = new Map<string, Promise<MlbbCardResult>>();

/** Internal sidecar base URL (Python + Pillow renderer managed by PM2). */
function serviceUrl(path: string): string {
  const base = process.env.MLBB_CARD_URL ?? 'http://127.0.0.1:8002';
  return `${base.replace(/\/$/, '')}${path}`;
}

function cacheKey(q: MlbbCardQuery): string {
  return JSON.stringify(Object.entries(q).sort(([a], [b]) => a.localeCompare(b)));
}

const MAX_ITEMS = 6;

function splitItems(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length > MAX_ITEMS) {
    throw new AppError(400, 'MLBB_TOO_MANY_ITEMS', `At most ${MAX_ITEMS} items are allowed (got ${parts.length}).`);
  }
  return parts.length ? parts : undefined;
}

/** Share-page links (tmpfiles etc.) must become direct file URLs first. */
async function resolveAll(urls: (string | undefined)[], signal?: AbortSignal): Promise<(string | undefined)[]> {
  return Promise.all(urls.map((u) => (u ? resolveShareUrl(u, signal) : Promise.resolve(u))));
}


export async function generate(
  query: MlbbCardQuery,
  { signal }: { signal?: AbortSignal } = {},
): Promise<MlbbCardResult> {
  // The sidecar fetches remote images itself, so validate every URL here too —
  // otherwise the API becomes a proxy for internal hosts.
  const rawItems = splitItems(query.items);

  // `hero` accepts a name/slug (resolved via MLBBDex) or a direct image URL.
  let heroUrl = query.hero;
  if (query.hero && !/^https?:\/\//i.test(query.hero)) {
    // `skin` is deliberately one field: it takes a skin name, a skin id, or a
    // category. An exact name/id wins; otherwise we treat it as a category and
    // pick one at random, because a hero can own several Collector skins.
    let art = await mlbbDex
      .resolveHeroArtwork(query.hero, query.skin, signal)
      .catch(() => null);

    // resolveHeroArtwork falls back to the portrait when the skin is unknown —
    // exactly the case where the value may have been a category.
    if (query.skin && art && art.kind !== 'illustration') {
      const byCategory = await mlbbDex
        .resolveSkinByCategory(query.hero, query.skin, signal)
        .catch(() => null);
      if (byCategory) art = byCategory;
    }

    if (!art) {
      throw new AppError(
        404,
        'MLBB_HERO_NOT_FOUND',
        `Hero not found: ${query.hero}. Use a hero name/slug or a direct image URL.`,
      );
    }

    // Named a skin/category but neither matched: say so instead of shipping a
    // card with the portrait, which looks like it worked. Listing the hero's
    // own categories turns a dead end into something the caller can act on —
    // the catalogue spells them in English ('Zodiac', not 'Zodiak').
    if (query.skin && art.kind !== 'illustration') {
      const available = await mlbbDex
        .listSkinCategories(query.hero, signal)
        .catch(() => [] as string[]);
      const hint = available.length
        ? `Kategori yang tersedia: ${available.join(', ')}.`
        : 'Hero ini tidak punya skin berkategori.';

      throw new AppError(
        404,
        'MLBB_SKIN_NOT_FOUND',
        `No skin or skin category "${query.skin}" for ${query.hero}. Available: ${available.join(', ') || '-'}`,
        { availableCategories: available },
        `Skin "${query.skin}" tidak ada untuk hero itu. ${hint}`,
      );
    }

    heroUrl = art.url;
  }

  // Each item slot may be an item NAME/slug (resolved to its icon) or a URL.
  const resolvedItems = await Promise.all(
    (rawItems ?? []).map(async (entry) => {
      if (!entry) return undefined;
      if (/^https?:\/\//i.test(entry)) return entry;
      const icon = await mlbbDex.resolveItemIcon(entry, signal).catch(() => null);
      return icon?.url;
    }),
  );

  const [hero] = await resolveAll([heroUrl], signal);
  const items = rawItems ? resolvedItems : undefined;

  if (hero) await assertPublicUrl(hero);
  if (items) {
    for (const item of items) if (item) await assertPublicUrl(item);
  }

  const key = cacheKey(query);
  const cached = cache.get(key);
  if (cached) return cached;

  const existing = inflight.get(key);
  if (existing) return existing;

  const promise = renderOnce(query, hero, items, signal)
    .then((result) => {
      cache.set(key, result);
      return result;
    })
    .finally(() => inflight.delete(key));

  inflight.set(key, promise);
  return promise;
}

async function renderOnce(
  query: MlbbCardQuery,
  hero: string | undefined,
  items: (string | undefined)[] | undefined,
  signal?: AbortSignal,
): Promise<MlbbCardResult> {
  const body = {
    template: query.template,
    title: query.title,
    level: formatLevel(query.level),
    mode: query.mode,
    highlight: query.highlight,
    kills: query.kills,
    deaths: query.deaths,
    assists: query.assists,
    timestamp: query.timestamp,
    show_mvp: query.medal !== 'none',
    medal: query.medal,
    hero_image: hero,
    items: items?.filter((i): i is string => Boolean(i)),
    scale: query.scale,
    response_format: 'png',
  };

  const timeout = AbortSignal.timeout(45_000);
  const composed = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let res: Response;
  try {
    res = await fetch(serviceUrl('/api/render'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: composed,
    });
  } catch (err) {
    throw Internal(`MLBB renderer unreachable: ${(err as Error).message}`);
  }

  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    let detail = raw.slice(0, 300);
    try {
      detail = (JSON.parse(raw) as { detail?: string }).detail ?? detail;
    } catch {
      /* plain text error */
    }
    throw new AppError(502, 'MLBB_RENDER_FAILED', `MLBB render failed: ${detail || res.status}`);
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length === 0) throw Internal('MLBB renderer produced an empty image');

  return { buffer, mimeType: 'image/png' };
}

export const mlbbCardService = { generate, cache };
