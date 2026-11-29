import { z } from 'zod';

// ── Region code used by MyInstants for trending/best ─────────────────────────
export const RegionParam = z
  .string()
  .min(2)
  .max(5)
  .toLowerCase()
  .default('us')
  .describe('Region/language code, e.g. "us", "id", "br", "en"');

// ── Shared sound shape (list items) ──────────────────────────────────────────
export const SoundItem = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string().url(),
  mp3: z.string().url(),
});
export type SoundItem = z.infer<typeof SoundItem>;

// ── Detail shape (single sound) ───────────────────────────────────────────────
export const SoundDetail = SoundItem.extend({
  description: z.string().optional(),
  tags: z.array(z.string()),
  favorites: z.number().int().nonnegative(),
  views: z.number().int().nonnegative(),
  uploader: z.string().optional(),
});
export type SoundDetail = z.infer<typeof SoundDetail>;

// ── Route query schemas ───────────────────────────────────────────────────────
export const SearchQuery = z.object({
  q: z.string().trim().min(1).max(200).describe('Search keyword'),
  page: z.coerce.number().int().min(1).max(100).default(1),
});
export type SearchQuery = z.infer<typeof SearchQuery>;

export const RegionQuery = z.object({
  q: RegionParam,
  page: z.coerce.number().int().min(1).max(100).default(1),
});
export type RegionQuery = z.infer<typeof RegionQuery>;

export const DetailQuery = z.object({
  id: z.string().trim().min(1).max(200).describe('Sound ID, e.g. "vine-boom-sound-70972"'),
});
export type DetailQuery = z.infer<typeof DetailQuery>;

export const UserQuery = z.object({
  username: z.string().trim().min(1).max(100),
  page: z.coerce.number().int().min(1).max(100).default(1),
});
export type UserQuery = z.infer<typeof UserQuery>;

export const PageQuery = z.object({
  page: z.coerce.number().int().min(1).max(100).default(1),
});
export type PageQuery = z.infer<typeof PageQuery>;

// ── Response wrappers ─────────────────────────────────────────────────────────
export const SoundListResponse = z.object({
  ok: z.literal(true),
  data: z.array(SoundItem),
});

export const SoundDetailResponse = z.object({
  ok: z.literal(true),
  data: SoundDetail,
});
