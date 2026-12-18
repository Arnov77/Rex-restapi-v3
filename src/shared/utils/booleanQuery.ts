/**
 * Query-string boolean.
 *
 * `z.coerce.boolean()` is a trap: `Boolean("false")` is `true`, so every
 * non-empty query value becomes true and `?fullPage=false` silently turns
 * full-page capture on. Only "" and "0" are falsy there.
 *
 * This parses the way a caller expects: true/1/yes/on → true,
 * false/0/no/off → false, and anything else is rejected so a typo does not
 * quietly pick a default.
 */
import { z } from 'zod';

const TRUTHY = ['true', '1', 'yes', 'on'] as const;
const FALSY = ['false', '0', 'no', 'off'] as const;

export function booleanQuery<const D extends boolean>(fallback?: D) {
  const base = z
    .enum([...TRUTHY, ...FALSY] as [string, ...string[]])
    .transform((v) => (TRUTHY as readonly string[]).includes(v.toLowerCase()));

  return fallback === undefined ? base.optional() : base.default(fallback ? 'true' : 'false');
}
