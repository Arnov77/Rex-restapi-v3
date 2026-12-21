import { z } from 'zod';

export const FakeFFSquadQuery = z.object({
  name1: z.string().trim().min(1).max(24),
  name2: z.string().trim().min(1).max(24),
  name3: z.string().trim().min(1).max(24),
  name4: z.string().trim().min(1).max(24),
  format: z.enum(['png', 'jpeg', 'webp']).default('png'),
  quality: z.coerce.number().int().min(1).max(100).default(92),
});

export type FakeFFSquadQuery = z.infer<typeof FakeFFSquadQuery>;
