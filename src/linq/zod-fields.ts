import type { ZodObject, ZodRawShape } from "zod";

const cache = new WeakMap<object, ReadonlySet<string>>();

/**
 * Cached column-name set for a Zod table. Reused by the row proxy so repeated
 * where calls do not rebuild field maps.
 */
export function zodColumnNames(schema: ZodObject<ZodRawShape>): ReadonlySet<string> {
  const cached = cache.get(schema);
  if (cached) return cached;

  const names = new Set(Object.keys(schema.shape));
  cache.set(schema, names);
  return names;
}
