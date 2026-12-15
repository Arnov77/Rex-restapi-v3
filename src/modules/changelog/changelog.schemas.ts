import { z } from 'zod';

/**
 * Changelog entries — the notices shown in the dashboard bell and the
 * "what's new" modal. Stored in the rexapi schema so they survive a deploy
 * (the static file was the only source before, which meant editing code to
 * announce a release).
 */

export const ChangelogItem = z.object({
  title: z.string().trim().min(3).max(160).describe('Judul singkat, mis. "Pemutar video di playground".'),
  body: z.string().trim().max(600).optional().describe('Ringkasan satu paragraf (opsional).'),
  date: z.string().trim().max(40).optional().describe('Tanggal tampilan bebas, mis. "15 Des 2026".'),
  published: z.coerce.boolean().default(true).describe('false = simpan sebagai draft, tidak tampil di dashboard.'),
});

export const CreateChangelogBody = ChangelogItem;
export const UpdateChangelogBody = ChangelogItem.partial();

export const ListChangelogQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  includeDrafts: z.coerce.boolean().default(false),
});

export type ChangelogItem = z.infer<typeof ChangelogItem>;
export type UpdateChangelogBody = z.infer<typeof UpdateChangelogBody>;
