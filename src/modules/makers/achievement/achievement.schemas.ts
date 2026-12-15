import { z } from 'zod';

/**
 * Icon ids come from skinmc.net's achievement generator. Names are the labels
 * its own dropdown uses, so users can send either the name ("Diamond") or the
 * numeric id ("2").
 */
export const MINECRAFT_ICONS: Record<string, number> = {
  stone: 20,
  grass: 1,
  'wooden plank': 21,
  'crafting table': 13,
  furnace: 18,
  chest: 17,
  bed: 9,
  coal: 31,
  iron: 22,
  gold: 23,
  diamond: 2,
  sign: 11,
  book: 19,
  'wooden door': 24,
  'iron door': 25,
  redstone: 14,
  rail: 12,
  bow: 33,
  arrow: 34,
  'iron sword': 32,
  'diamond sword': 3,
  'iron chestplate': 35,
  'diamond chestplate': 26,
  tnt: 6,
  'flint and steel': 27,
  fire: 15,
  bucket: 36,
  'water bucket': 37,
  'lava bucket': 38,
  cookie: 7,
  cake: 10,
  'milk bucket': 39,
  creeper: 4,
  pig: 5,
  'spawn egg': 30,
  heart: 8,
  cobweb: 16,
  potion: 28,
  'splash potion': 29,
};

/** Reverse map for anything that only has an id. */
export const MINECRAFT_ICON_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(MINECRAFT_ICONS).map(([name, id]) => [id, name]),
);

export const MINECRAFT_ICON_IDS = Object.values(MINECRAFT_ICONS);

/**
 * `icon` accepts a name ("Diamond"), a numeric id ("2"), or a legacy alias the
 * previous renderer used (e.g. "netherite_sword"). Resolution happens in the
 * service; here we only validate the shape so the docs stay readable.
 */
export const AchievementQuery = z.object({
  title: z.string().trim().min(1).max(40).default('Achievement Get!'),
  text: z.string().trim().min(1).max(90).default('You made an API request'),
  icon: z.string().trim().min(1).max(64).default('diamond'),
  scale: z.coerce.number().int().min(1).max(4).default(3).describe('Faktor perbesaran (nearest-neighbour), 1–4.'),
  format: z.enum(['png', 'jpeg', 'webp']).default('png'),
  quality: z.coerce.number().int().min(1).max(100).default(92),
});

export type AchievementQuery = z.infer<typeof AchievementQuery>;

/** Resolve a user-supplied icon (name or id) to skinmc's numeric id. */
export function resolveIconId(input: string): number | null {
  const raw = input.trim().toLowerCase();

  // Numeric id straight through, if it is one we know.
  if (/^\d+$/.test(raw)) {
    const id = Number(raw);
    return MINECRAFT_ICON_IDS.includes(id) ? id : null;
  }

  // Exact name, then a loose match ("diamond_sword" -> "diamond sword").
  const spaced = raw.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (spaced in MINECRAFT_ICONS) return MINECRAFT_ICONS[spaced]!;

  const partial = Object.keys(MINECRAFT_ICONS).find((k) => k.includes(spaced) || spaced.includes(k));
  return partial ? MINECRAFT_ICONS[partial]! : null;
}
