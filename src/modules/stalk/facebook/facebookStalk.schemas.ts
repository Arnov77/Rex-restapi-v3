import { z } from 'zod';

/** Facebook page/profile lookup (Apify `apify/facebook-pages-scraper`). */
export const FacebookStalkQuery = z.object({
  username: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe(
      'Username Facebook (mis. nasa, zuck), ID numerik, atau URL halaman/profil lengkap.',
    ),
});
export type FacebookStalkQuery = z.infer<typeof FacebookStalkQuery>;

export const FacebookStalkResponse = z.object({
  pageId: z.string(),
  username: z.string(),
  title: z.string(),
  /** "Page", "Profile", "Public figure", … as Facebook labels them. */
  kind: z.string(),
  categories: z.array(z.string()),
  intro: z.string(),
  website: z.array(z.string()),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  address: z.string().nullable(),
  followers: z.number().int().nullable(),
  likes: z.number().int().nullable(),
  talkingAbout: z.number().int().nullable(),
  isVerified: z.boolean(),
  isRunningAds: z.boolean(),
  creationDate: z.string().nullable(),
  profileUrl: z.string(),
  coverUrl: z.string().nullable(),
  avatarUrl: z.string().nullable(),
});
export type FacebookStalkResponse = z.infer<typeof FacebookStalkResponse>;
