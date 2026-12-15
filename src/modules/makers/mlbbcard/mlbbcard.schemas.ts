import { z } from 'zod';

/**
 * Query for the MLBB card generator. The renderer service (see
 * src/modules/makers/mlbbcard/mlbbcard.service.ts) is the source of truth for
 * which keys exist per template; here we only validate shape and size.
 *
 * `level` and `mode` are enums on purpose: OpenAPI advertises them as enums, so
 * /docs and the dashboard render dropdowns instead of free-text boxes.
 */

export const MLBB_LEVELS = Array.from({ length: 15 }, (_, i) => i + 1);
export const MLBB_MODES = ['RANKED', 'CLASSIC'] as const;

/** Medal shown above the K/D/A row. `none` hides it entirely. */
export const MLBB_MEDALS = ['mvp', 'mvp_loss', 'gold', 'silver', 'bronze', 'none'] as const;

export const MlbbCardTemplate = z.enum(['t1_guinevere', 't2_kagura', 't3_wanwan']);

/** Display names kept in sync with /options (IDs are stable API contracts). */
export const MLBB_TEMPLATE_NAMES: Record<string, string> = {
  t1_guinevere: 'Template 1',
  t2_kagura: 'Template 2',
  t3_wanwan: 'Template 3',
};

/** Builder level 1–15. Sent to the renderer as "Lv. 7". */
export const MlbbCardLevel = z.enum(MLBB_LEVELS.map((n) => String(n)) as [string, ...string[]]);

export const MlbbCardMode = z.enum(MLBB_MODES);
export const MlbbCardMedal = z.enum(MLBB_MEDALS);

export const MlbbCardQuery = z.object({
  template: MlbbCardTemplate.default('t3_wanwan'),
  title: z.string().trim().max(60).optional(),
  level: MlbbCardLevel.optional().describe('Level 1–15'),
  mode: MlbbCardMode.optional(),
  highlight: z.string().trim().max(30).optional(),
  kills: z.string().trim().max(10).optional(),
  deaths: z.string().trim().max(10).optional(),
  assists: z.string().trim().max(10).optional(),
  timestamp: z
    .string()
    .trim()
    .max(30)
    .optional()
    .describe('Contoh: 12-14 18:20 (MM-DD JJ:MM), atau bebas, maks 30 karakter.'),
  medal: z
    .enum(MLBB_MEDALS)
    .default('mvp')
    .describe('Medal di atas K/D/A: mvp | mvp_loss | gold | silver | bronze | none.'),
  hero: z
    .string()
    .trim()
    .max(200)
    .optional()
    .describe('Nama hero (Khufra), slug (khufra), atau URL gambar langsung'),
  skin: z
    .string()
    .trim()
    .max(60)
    .optional()
    .describe('Nama skin atau ID (787). Tanpa ini dipakai portrait hero.'),
  items: z
    .string()
    .max(4096)
    .optional()
    .describe('Daftar nama/URL ikon item, pisahkan dengan koma (maksimal 6)'),
  scale: z.coerce.number().int().min(1).max(2).default(1),
});

export type MlbbCardQuery = z.infer<typeof MlbbCardQuery>;

/** Renders "Lv. 7" — the format the card's text boxes are laid out for. */
export function formatLevel(level: string | undefined): string | undefined {
  return level === undefined ? undefined : `Lv. ${level}`;
}
