import { AppError, Internal } from '@shared/errors.js';
import { LruCache } from '@shared/utils/lruCache.js';
import { loadEnv } from '../../../config/env.js';
import type { FacebookStalkResponse } from './facebookStalk.schemas.js';

const ACTOR_ID = 'apify~facebook-pages-scraper';
const cache = new LruCache<string, FacebookStalkResponse>({ max: 300, ttlMs: 15 * 60 * 1000 });

/** Accepts "nasa", "100044561550831", "facebook.com/nasa", or a full URL. */
function toUrl(input: string): string {
  const raw = input.trim();
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^\d+$/.test(raw)) return `https://www.facebook.com/profile.php?id=${raw}`;
  return `https://www.facebook.com/${raw.replace(/^@/, '')}`;
}

/** "28,735,935 followers" / "93,595 talking about this" → numbers. */
function countFrom(text: string | undefined, unit: RegExp): number | null {
  if (!text || !unit.test(text)) return null;
  // Strip thousands separators first, or "28,735,935" ends at 28.
  const cleaned = text.replace(/\b\d{1,3}(?:[.,]\d{3})+\b/g, (m) => m.replace(/[.,]/g, ''));
  const match = cleaned.match(/([\d.,]+)\s*(?:rb|ribu|jt|juta|k|m)?/i);
  if (!match) return null;
  const n = Number.parseFloat(match[1]!.replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n) : null;
}

interface RawPage {
  pageId?: string;
  pageName?: string;
  title?: string;
  pageUrl?: string;
  facebookUrl?: string;
  categories?: string[];
  category?: string;
  intro?: string;
  websites?: string[];
  website?: string;
  email?: string;
  phone?: string;
  address?: string;
  followers?: number;
  likes?: number;
  info?: string[];
  showVerifiedBadge?: boolean;
  ad_status?: string;
  creation_date?: string;
  coverPhotoUrl?: string;
  profilePictureUrl?: string;
}

export async function stalkFacebook(input: string, signal?: AbortSignal): Promise<FacebookStalkResponse> {
  const key = input.trim().toLowerCase();
  const cached = cache.get(key);
  if (cached) return cached;

  const token = loadEnv().APIFY_API_TOKEN;
  if (!token) {
    throw new AppError(500, 'APIFY_NOT_CONFIGURED', 'APIFY_API_TOKEN is not set on the server.');
  }

  const res = await fetch(
    `https://api.apify.com/v2/acts/${ACTOR_ID}/run-sync-get-dataset-items?token=${encodeURIComponent(token)}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ startUrls: [{ url: toUrl(input) }], resultsLimit: 1 }),
      signal: signal ?? AbortSignal.timeout(90_000),
    },
  ).catch((err: Error) => {
    throw Internal(`facebook: ${err.message}`);
  });

  if (res.status === 401 || res.status === 403) {
    throw new AppError(500, 'APIFY_NOT_CONFIGURED', 'Apify rejected the API token.');
  }
  if (res.status === 429) {
    throw new AppError(
      429,
      'FACEBOOK_RATE_LIMITED',
      'Apify account is out of credit or rate limited',
      undefined,
      'Kuota Apify sedang habis. Coba lagi nanti.',
    );
  }
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 200);
    throw new AppError(502, 'FACEBOOK_STALK_FAILED', `Apify returned ${res.status}: ${body}`);
  }

  const items = (await res.json().catch(() => null)) as RawPage[] | null;
  const page = Array.isArray(items) ? items[0] : undefined;

  if (!page || (!page.pageId && !page.title)) {
    throw new AppError(
      404,
      'FACEBOOK_NOT_FOUND',
      `Facebook page/profile "${input}" not found`,
      undefined,
      `Halaman atau profil Facebook "${input}" tidak ditemukan atau tidak publik.`,
    );
  }

  const info = page.info ?? [];
  const followersLine = info.find((line) => /follower/i.test(line));
  const talkingLine = info.find((line) => /talking about this/i.test(line));
  const categories = page.categories?.length
    ? page.categories
    : page.category
      ? [page.category]
      : [];

  const result: FacebookStalkResponse = {
    pageId: page.pageId ?? '',
    username: page.pageName ?? '',
    title: page.title ?? page.pageName ?? '',
    // First entry is always "Page" or "Profile".
    kind: categories[0] ?? 'Page',
    categories,
    intro: page.intro ?? '',
    website: page.websites?.length ? page.websites : page.website ? [page.website] : [],
    email: page.email ?? null,
    phone: page.phone ?? null,
    address: page.address ?? null,
    followers: typeof page.followers === 'number' && page.followers > 0
      ? page.followers
      : countFrom(followersLine, /follower/i),
    likes: typeof page.likes === 'number' && page.likes > 0 ? page.likes : null,
    talkingAbout: countFrom(talkingLine, /talking about this/i),
    isVerified: !!page.showVerifiedBadge,
    isRunningAds: page.ad_status === 'active' || page.ad_status === 'ACTIVE',
    creationDate: page.creation_date ?? null,
    profileUrl: page.pageUrl ?? page.facebookUrl ?? toUrl(input),
    coverUrl: page.coverPhotoUrl ?? null,
    avatarUrl: page.profilePictureUrl ?? null,
  };

  cache.set(key, result);
  return result;
}
