/**
 * Engagement counters, derived from the post so they never need input.
 *
 * Deterministic (same handle + text -> same numbers) because a card that
 * changes its like count on every reload looks broken, and because it keeps
 * the response cacheable. Ranges are shaped like a real post: plenty of views,
 * far fewer likes.
 */
export function engagementFor(
  handle: string,
  text: string,
): { replies: number; reposts: number; likes: number; views: number } {
  const seed = `${handle}|${text}`;
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const rand = (n: number) => Math.abs((h = Math.imul(h ^ (h >>> 15), 2246822507)) % n);

  const views = 300 + rand(48_000);
  // Likes are the raw count a viewer notices, so derive them first and keep
  // reposts/replies below it — otherwise a card shows more likes than views.
  const likes = Math.max(1, Math.round(views * (0.01 + rand(700) / 10_000)));
  return {
    replies: Math.max(0, Math.round(likes * (0.02 + rand(180) / 10_000))),
    reposts: Math.max(0, Math.round(likes * (0.05 + rand(400) / 10_000))),
    likes,
    views,
  };
}
