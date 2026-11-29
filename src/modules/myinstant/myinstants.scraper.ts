/**
 * Low-level scraping helpers for myinstants.com
 * Dependency: npm install cheerio
 */

import { load } from 'cheerio';
import type { CheerioAPI } from 'cheerio';
import { AppError } from '@shared/errors.js';
import type { SoundItem, SoundDetail } from './myinstants.schemas.js';

const BASE = 'https://www.myinstants.com';
const DEFAULT_TIMEOUT_MS = 15_000;

// ── HTTP fetch helper ─────────────────────────────────────────────────────────

async function fetchHtml(path: string): Promise<CheerioAPI> {
  const url = path.startsWith('http') ? path : `${BASE}${path}`;

  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; RexAPI/3.0; +https://rexapi.dev)',
        'Accept-Language': 'en-US,en;q=0.9',
        Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
  } catch (err: unknown) {
    const e = err as { name?: string; message?: string };
    if (e?.name === 'TimeoutError') {
      throw new AppError(504, 'MYINSTANTS_TIMEOUT', 'MyInstants request timed out');
    }
    throw new AppError(502, 'MYINSTANTS_FETCH_ERROR', `Failed to fetch MyInstants: ${e?.message ?? err}`);
  }

  if (!res.ok) {
    if (res.status === 404) throw new AppError(404, 'MYINSTANTS_NOT_FOUND', 'Sound not found on MyInstants');
    throw new AppError(502, 'MYINSTANTS_UPSTREAM_ERROR', `MyInstants returned HTTP ${res.status}`);
  }

  const html = await res.text();
  return load(html);
}

// ── Shared card parser ────────────────────────────────────────────────────────

function parseCards($: CheerioAPI): SoundItem[] {
  const results: SoundItem[] = [];

  $('.instant').each((_: number, el: unknown) => {
    const $el = $(el as Parameters<typeof $>[0]);

    const title =
      $el.find('.instant-link').text().trim() ||
      $el.find('b').first().text().trim();

    const href =
      $el.find('a.instant-link').attr('href') ??
      $el.find('a').first().attr('href') ??
      '';
    const pageUrl = href.startsWith('http') ? href : `${BASE}${href}`;

    const idMatch = href.match(/\/instant\/([^/]+)\//);
    const id = idMatch?.[1] ?? '';

    const btn = $el.find('.instant-button, button[onclick]').first();
    const onclick = btn.attr('onclick') ?? '';
    const mp3Match =
      onclick.match(/play\(['"]([^'"]+)['"]\)/) ??
      onclick.match(/\/media\/sounds\/[^\s'"]+/);
    const mp3Path = mp3Match?.[1] ?? mp3Match?.[0] ?? '';
    const mp3 = mp3Path
      ? mp3Path.startsWith('http')
        ? mp3Path
        : `${BASE}${mp3Path}`
      : '';

    if (id && mp3) {
      results.push({ id, title, url: pageUrl, mp3 });
    }
  });

  return results;
}

// ── Page scrapers ─────────────────────────────────────────────────────────────

export async function scrapeSearch(q: string, page = 1): Promise<SoundItem[]> {
  const params = new URLSearchParams({ q, page: String(page) });
  const $ = await fetchHtml(`/en/search/?${params}`);
  return parseCards($);
}

export async function scrapeTrending(region = 'us', page = 1): Promise<SoundItem[]> {
  const $ = await fetchHtml(`/en/trending/?q=${encodeURIComponent(region)}&page=${page}`);
  return parseCards($);
}

export async function scrapeBest(region = 'us', page = 1): Promise<SoundItem[]> {
  const $ = await fetchHtml(`/en/best/?q=${encodeURIComponent(region)}&page=${page}`);
  return parseCards($);
}

export async function scrapeRecent(page = 1): Promise<SoundItem[]> {
  const $ = await fetchHtml(`/en/instant/?page=${page}`);
  return parseCards($);
}

export async function scrapeDetail(id: string): Promise<SoundDetail> {
  const $ = await fetchHtml(`/en/instant/${encodeURIComponent(id)}/`);

  const title = $('h1.instant-name, h1').first().text().trim();
  if (!title) throw new AppError(404, 'MYINSTANTS_NOT_FOUND', `Sound "${id}" not found`);

  const onclick = $('button.instant-button, #instant-page-button').attr('onclick') ?? '';
  const mp3Match =
    onclick.match(/play\(['"]([^'"]+)['"]\)/) ??
    onclick.match(/\/media\/sounds\/[^\s'"]+/);
  const mp3Path = mp3Match?.[1] ?? mp3Match?.[0] ?? '';
  const mp3 = mp3Path
    ? mp3Path.startsWith('http')
      ? mp3Path
      : `${BASE}${mp3Path}`
    : '';

  const pageUrl = `${BASE}/en/instant/${id}/`;

  const description =
    $('#instant-page-description, .instant-description').text().trim() || undefined;

  const tags: string[] = [];
  $('.instant-tag, a[href*="/tag/"]').each((_: number, el: unknown) => {
    const tag = $(el as Parameters<typeof $>[0]).text().trim();
    if (tag) tags.push(tag);
  });

  const parseCount = (text: string): number => {
    const n = parseInt(text.replace(/[^0-9]/g, ''), 10);
    return isNaN(n) ? 0 : n;
  };

  const favorites = parseCount(
    $('.instant-page-info .fa-heart').parent().text().trim(),
  );
  const views = parseCount(
    $('.instant-page-info .fa-eye, .instant-page-info .fa-play').parent().text().trim(),
  );

  const uploader = $('a[href*="/profile/"]').first().text().trim() || undefined;

  return { id, title, url: pageUrl, mp3, description, tags, favorites, views, uploader };
}

export async function scrapeUploaded(username: string, page = 1): Promise<SoundItem[]> {
  const $ = await fetchHtml(`/en/profile/${encodeURIComponent(username)}/?page=${page}`);
  return parseCards($);
}

export async function scrapeFavorites(username: string, page = 1): Promise<SoundItem[]> {
  const $ = await fetchHtml(`/en/profile/${encodeURIComponent(username)}/favorites/?page=${page}`);
  return parseCards($);
}