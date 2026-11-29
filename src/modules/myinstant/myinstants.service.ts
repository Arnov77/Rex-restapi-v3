import {
  scrapeSearch,
  scrapeTrending,
  scrapeBest,
  scrapeRecent,
  scrapeDetail,
  scrapeUploaded,
  scrapeFavorites,
} from './myinstants.scraper.js';
import { AppError } from '@shared/errors.js';
import type { SoundItem, SoundDetail } from './myinstants.schemas.js';

function requireResults(items: SoundItem[], context: string): SoundItem[] {
  if (items.length === 0) {
    throw new AppError(404, 'MYINSTANTS_NO_RESULTS', `No results found for ${context}`);
  }
  return items;
}

export async function searchSounds(q: string, page: number): Promise<SoundItem[]> {
  const items = await scrapeSearch(q, page);
  return requireResults(items, `query "${q}"`);
}

export async function getTrending(region: string, page: number): Promise<SoundItem[]> {
  const items = await scrapeTrending(region, page);
  return requireResults(items, `region "${region}"`);
}

export async function getBest(region: string, page: number): Promise<SoundItem[]> {
  const items = await scrapeBest(region, page);
  return requireResults(items, `region "${region}"`);
}

export async function getRecent(page: number): Promise<SoundItem[]> {
  const items = await scrapeRecent(page);
  return requireResults(items, 'recent sounds');
}

export async function getSoundDetail(id: string): Promise<SoundDetail> {
  return scrapeDetail(id);
}

export async function getUserUploads(username: string, page: number): Promise<SoundItem[]> {
  const items = await scrapeUploaded(username, page);
  return requireResults(items, `user "${username}"`);
}

export async function getUserFavorites(username: string, page: number): Promise<SoundItem[]> {
  const items = await scrapeFavorites(username, page);
  return requireResults(items, `user "${username}" favorites`);
}
