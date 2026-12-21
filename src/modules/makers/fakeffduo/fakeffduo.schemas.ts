import { z } from 'zod';

export const FakeFFDuoQuery = z.object({
  name1: z.string().trim().min(1).max(24),
  name2: z.string().trim().min(1).max(24),
  format: z.enum(['png', 'jpeg', 'webp']).default('png'),
  quality: z.coerce.number().int().min(1).max(100).default(92),
});

export type FakeFFDuoQuery = z.infer<typeof FakeFFDuoQuery>;
