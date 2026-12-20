/**
 * MLBBDex public API client — resolves a hero name/slug to an artwork URL.
 *
 * The API needs no key. Hero art is served as WebP:
 *   - `images.portrait`                  -> ~1:1, always fits the card's hero slot
 *   - `illustrations["<Skin Name>"]`     -> 1280x720 landscape artwork
 * The card renderer scales-and-crops (cover) so landscape art works as-is.
 *
 * Results are cached for a day: hero data changes weekly, and this keeps us from
 * hammering a free public API.
 */
import { LruCache } from '@shared/utils/lruCache.js';

const BASE = 'https://mlbbdex.com/api/v1';

export interface HeroArtwork {
  /** Absolute URL of the chosen artwork. */
  url: string;
  /** What we matched, for echoing back to the caller. */
  hero: string;
  skin?: string;
  kind: 'portrait' | 'illustration';
}

interface HeroSummary {
  slug: string;
  name: string;
}

interface HeroDetail extends HeroSummary {
  images?: {
    portrait?: string;
    icon?: string;
    skins?: Record<string, string>;
  };
  illustrations?: Record<string, string>;
  skins?: Array<{
    id: string;
    name: string;
    /** Event/series label: Collector, Epic, Elite, StarLight, … */
    label?: string | null;
    /** Common | Exceptional | Deluxe | Exquisite | Grand | Supreme */
    rarity?: string | null;
  }>;
}

const listCache = new LruCache<string, HeroSummary[]>({ max: 1, ttlMs: 24 * 60 * 60 * 1000 });
const detailCache = new LruCache<string, HeroDetail>({ max: 200, ttlMs: 24 * 60 * 60 * 1000 });

function absolute(path: string): string {
  return path.startsWith('http') ? path : `https://mlbbdex.com${path.startsWith('/') ? '' : '/'}${path}`;
}

function normalise(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal, headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`MLBBDex ${res.status} for ${url}`);
  return (await res.json()) as T;
}

async function heroList(signal?: AbortSignal): Promise<HeroSummary[]> {
  const cached = listCache.get('all');
  if (cached) return cached;
  const payload = await fetchJson<{ data: HeroSummary[] }>(`${BASE}/heroes`, signal);
  const list = (payload.data ?? []).map((h) => ({ slug: h.slug, name: h.name }));
  listCache.set('all', list);
  return list;
}

/** Accepts "Khufra", "khufra", "khufra mlbb", "Khufra (Tank)". */
async function findHeroSlug(input: string, signal?: AbortSignal): Promise<string | null> {
  const wanted = normalise(input);
  if (!wanted) return null;

  const list = await heroList(signal);

  const exactSlug = list.find((h) => normalise(h.slug) === wanted);
  if (exactSlug) return exactSlug.slug;

  const exactName = list.find((h) => normalise(h.name) === wanted);
  if (exactName) return exactName.slug;

  // e.g. "khufra tank" / "khufra mlbb" — take the first listed hero that prefixes it.
  const prefix = list.find((h) => wanted.startsWith(normalise(h.name)));
  if (prefix) return prefix.slug;

  // Last resort: unique substring match, so typos like "khufraa" still fail loudly.
  const partial = list.filter((h) => normalise(h.name).includes(wanted));
  return partial.length === 1 ? partial[0]!.slug : null;
}

async function heroDetail(slug: string, signal?: AbortSignal): Promise<HeroDetail> {
  const cached = detailCache.get(slug);
  if (cached) return cached;
  const payload = await fetchJson<{ data: HeroDetail }>(`${BASE}/heroes/${slug}`, signal);
  const detail = payload.data;
  detailCache.set(slug, detail);
  return detail;
}

function pickSkin(detail: HeroDetail, skin: string): string | null {
  const illustrations = detail.illustrations ?? {};
  const names = Object.keys(illustrations);
  const wanted = normalise(skin);

  // Exact display name ("Desert Tyrant").
  const byName = names.find((n) => normalise(n) === wanted);
  if (byName) return illustrations[byName] ?? null;

  // Skin id ("783") — map through the skins list to the name.
  const skinEntry = detail.skins?.find((s) => String(s.id) === skin.trim());
  if (skinEntry) {
    const byId = names.find((n) => normalise(n) === normalise(skinEntry.name));
    if (byId) return illustrations[byId] ?? null;
  }

  // Partial match ("apophis" -> "Apophis", "desert owl" -> "Desert Owl").
  const partial = names.filter((n) => normalise(n).includes(wanted));
  if (partial.length === 1) return illustrations[partial[0]!] ?? null;

  return null;
}

/**
 * @param input  hero name, slug, or an existing image URL (returned untouched)
 * @param skin   optional skin name or id; falls back to the portrait when missing
 */
export async function resolveHeroArtwork(
  input: string,
  skin?: string,
  signal?: AbortSignal,
): Promise<HeroArtwork | null> {
  const trimmed = input.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return { url: trimmed, hero: trimmed, kind: 'portrait', ...(skin ? { skin } : {}) };
  }

  const slug = await findHeroSlug(trimmed, signal);
  if (!slug) return null;

  const detail = await heroDetail(slug, signal);

  if (skin) {
    const art = pickSkin(detail, skin);
    if (art) {
      const name = detail.skins?.find((s) => String(s.id) === skin.trim())?.name ?? skin;
      return { url: absolute(art), hero: detail.name, skin: name, kind: 'illustration' };
    }
    // Requested skin not found: keep going with the portrait rather than failing,
    // and leave `skin` unset so the caller can see it was not applied.
  }

  const portrait = detail.images?.portrait;
  if (!portrait) return null;
  return { url: absolute(portrait), hero: detail.name, kind: 'portrait' };
}

/**
 * Skin labels the catalogue actually uses for a hero, so the card endpoint can
 * offer them as an enum without hard-coding a list that goes stale.
 */
export async function listSkinCategories(input: string, signal?: AbortSignal): Promise<string[]> {
  const slug = await findHeroSlug(input, signal);
  if (!slug) return [];
  const detail = await heroDetail(slug, signal);
  const labels = new Set<string>();
  for (const skin of detail.skins ?? []) {
    if (skin.label) labels.add(skin.label);
  }
  return [...labels].sort();
}

/**
 * Picks a skin belonging to `category` for this hero.
 *
 * A hero usually has several Collector skins (Khufra has one, Kagura has more),
 * so the choice is random among them. Only skins with artwork are eligible —
 * a skin listed without an illustration would render the hero portrait and
 * silently ignore the request.
 */
export async function resolveSkinByCategory(
  input: string,
  category: string,
  signal?: AbortSignal,
  random: () => number = Math.random,
): Promise<HeroArtwork | null> {
  const slug = await findHeroSlug(input, signal);
  if (!slug) return null;

  const detail = await heroDetail(slug, signal);
  const wanted = normalise(category);
  const illustrations = detail.illustrations ?? {};

  // 'The Aspirants' and 'Aspirants' must both work: matching is on the
  // normalised label, so a leading article would otherwise make the shorter
  // spelling silently miss. Also accept the plural/singular flip.
  const matches = (detail.skins ?? []).filter((skin) => {
    if (!skin.label || !(skin.name in illustrations)) return false;
    const label = normalise(skin.label);
    return label === wanted || label === `the${wanted}` || `the${label}` === wanted;
  });

  if (!matches.length) return null;

  const pick = matches[Math.min(matches.length - 1, Math.floor(random() * matches.length))]!;
  return {
    url: absolute(illustrations[pick.name]!),
    hero: detail.name,
    skin: pick.name,
    kind: 'illustration',
  };
}

/** Names available for a hero — handy for building a skin dropdown later. */
export async function listSkins(input: string, signal?: AbortSignal): Promise<string[]> {
  const slug = await findHeroSlug(input, signal);
  if (!slug) return [];
  const detail = await heroDetail(slug, signal);
  return Object.keys(detail.illustrations ?? {});
}

export interface ItemSummary {
  slug: string;
  name: string;
  category?: string | null;
}

const itemCache = new LruCache<string, ItemSummary[]>({ max: 1, ttlMs: 24 * 60 * 60 * 1000 });

/** Every shop item, for building dropdowns (`removed` items are filtered out). */
export async function listItems(signal?: AbortSignal): Promise<ItemSummary[]> {
  const cached = itemCache.get('all');
  if (cached) return cached;

  const payload = await fetchJson<{ data: Array<ItemSummary & { removed?: boolean }> }>(
    `${BASE}/items`,
    signal,
  );
  const items = (payload.data ?? [])
    .filter((i) => !i.removed)
    .map((i) => ({ slug: i.slug, name: i.name, category: i.category ?? null }));
  itemCache.set('all', items);
  return items;
}

/**
 * Item art lives outside the API surface but follows a stable path:
 *   /visuels/objets/<slug>.webp  (100x100 RGBA)
 */
export function itemIconUrl(slug: string): string {
  return `https://mlbbdex.com/visuels/objets/${slug}.webp`;
}

/** Accepts "Antique Cuirass", "antique-cuirass", or a partial name. */
export async function resolveItemIcon(
  input: string,
  signal?: AbortSignal,
): Promise<{ url: string; name: string } | null> {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return { url: trimmed, name: trimmed };

  const items = await listItems(signal);
  const wanted = normalise(trimmed);

  const hit =
    items.find((i) => normalise(i.slug) === wanted) ??
    items.find((i) => normalise(i.name) === wanted) ??
    (() => {
      const partial = items.filter((i) => normalise(i.name).includes(wanted));
      return partial.length === 1 ? partial[0] : undefined;
    })();

  return hit ? { url: itemIconUrl(hit.slug), name: hit.name } : null;
}

export const mlbbDex = {
  resolveHeroArtwork,
  resolveSkinByCategory,
  listSkins,
  listSkinCategories,
  listItems,
  resolveItemIcon,
  itemIconUrl,
};
