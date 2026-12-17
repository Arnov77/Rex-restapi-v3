import { AppError, Internal } from '@shared/errors.js';
import { LruCache } from '@shared/utils/lruCache.js';
import type { GithubStalkResponse } from './githubStalk.schemas.js';

const cache = new LruCache<string, GithubStalkResponse>({ max: 500, ttlMs: 10 * 60 * 1000 });

interface RawUser {
  login?: string;
  id?: number;
  name?: string | null;
  bio?: string | null;
  company?: string | null;
  location?: string | null;
  blog?: string | null;
  email?: string | null;
  twitter_username?: string | null;
  html_url?: string;
  avatar_url?: string;
  type?: string;
  site_admin?: boolean;
  hireable?: boolean | null;
  public_repos?: number;
  public_gists?: number;
  followers?: number;
  following?: number;
  created_at?: string;
  updated_at?: string;
}

/**
 * GitHub user lookup.
 *
 * Uses the public REST endpoint, which allows 60 requests/hour per IP
 * unauthenticated. A GITHUB_TOKEN in the environment raises that to 5000/hour
 * — set it if this endpoint gets real traffic.
 */
export async function stalkGithub(username: string, signal?: AbortSignal): Promise<GithubStalkResponse> {
  const key = username.trim().toLowerCase();
  const cached = cache.get(key);
  if (cached) return cached;

  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'user-agent': 'rex-api',
  };
  const token = process.env.GITHUB_TOKEN;
  if (token) headers.authorization = `Bearer ${token}`;

  const res = await fetch(`https://api.github.com/users/${encodeURIComponent(username)}`, {
    headers,
    signal: signal ?? AbortSignal.timeout(15_000),
  }).catch((err: Error) => {
    throw Internal(`github: ${err.message}`);
  });

  if (res.status === 404) {
    throw new AppError(
      404,
      'GITHUB_USER_NOT_FOUND',
      `GitHub user "${username}" not found`,
      undefined,
      `Akun GitHub "${username}" tidak ditemukan.`,
    );
  }
  if (res.status === 403 || res.status === 429) {
    const reset = res.headers.get('x-ratelimit-reset');
    const when = reset ? new Date(Number(reset) * 1000).toISOString() : null;
    throw new AppError(
      429,
      'GITHUB_RATE_LIMITED',
      `GitHub API rate limit hit${when ? `, resets at ${when}` : ''}`,
      undefined,
      'Kuota GitHub API sedang habis. Coba lagi beberapa menit lagi.',
    );
  }
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 200);
    throw new AppError(502, 'GITHUB_STALK_FAILED', `GitHub returned ${res.status}: ${body}`);
  }

  const u = (await res.json()) as RawUser;
  const result: GithubStalkResponse = {
    login: u.login ?? username,
    id: u.id ?? 0,
    name: u.name ?? null,
    bio: u.bio ?? null,
    company: u.company ?? null,
    location: u.location ?? null,
    blog: u.blog ?? null,
    email: u.email ?? null,
    twitterUsername: u.twitter_username ?? null,
    profileUrl: u.html_url ?? `https://github.com/${username}`,
    avatarUrl: u.avatar_url ?? '',
    type: u.type ?? 'User',
    isSiteAdmin: !!u.site_admin,
    isHireable: !!u.hireable,
    publicRepos: u.public_repos ?? 0,
    publicGists: u.public_gists ?? 0,
    followers: u.followers ?? 0,
    following: u.following ?? 0,
    createdAt: u.created_at ?? '',
    updatedAt: u.updated_at ?? '',
  };

  cache.set(key, result);
  return result;
}
