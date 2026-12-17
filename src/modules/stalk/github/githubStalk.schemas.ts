import { z } from 'zod';

/** GitHub account lookup — public REST API, no key needed. */
export const GithubStalkQuery = z.object({
  username: z
    .string()
    .trim()
    .min(1)
    .max(39)
    .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/, 'Username GitHub hanya boleh huruf, angka, dan tanda hubung')
    .describe('Username GitHub (tanpa @)'),
});
export type GithubStalkQuery = z.infer<typeof GithubStalkQuery>;

export const GithubStalkResponse = z.object({
  login: z.string(),
  id: z.number().int(),
  name: z.string().nullable(),
  bio: z.string().nullable(),
  company: z.string().nullable(),
  location: z.string().nullable(),
  blog: z.string().nullable(),
  email: z.string().nullable(),
  twitterUsername: z.string().nullable(),
  profileUrl: z.string(),
  avatarUrl: z.string(),
  type: z.string(),
  isSiteAdmin: z.boolean(),
  isHireable: z.boolean(),
  publicRepos: z.number().int(),
  publicGists: z.number().int(),
  followers: z.number().int(),
  following: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type GithubStalkResponse = z.infer<typeof GithubStalkResponse>;
