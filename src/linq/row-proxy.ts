import type { Row } from "postgres";
import { Errors, QueryError } from "../errors";
import { type AnyPredicate, isColumnLike, isPredicate } from "../predicates";
import { createColumn, isSortTerm } from "./columns";
import { assertScopeComplete, PredicateScope, runInScope } from "./predicate-scope";
import type { RowProxy } from "./types";

type ProxyCache = {
  tracked?: RowProxy<Row>;
  selector?: RowProxy<Row>;
};

export type RelationQuantifier = "any" | "none" | "all";
export type RelationAccessor = (
  kind: RelationQuantifier,
  refine?: (row: unknown) => unknown
) => unknown;

const proxyCache = new WeakMap<object, ProxyCache>();

/**
 * Create the row proxy passed to where callbacks. In predicate mode each
 * property access registers a pending handle with the active scope.
 */
export function createRowProxy<T extends Row>(
  fields: ReadonlySet<string>,
  track: boolean,
  relations?: ReadonlyMap<string, RelationAccessor>
): RowProxy<T> {
  let proxy: RowProxy<T>;

  if (relations && relations.size > 0) {
    proxy = new Proxy({} as RowProxy<T>, {
      get(_target, key) {
        if (typeof key !== "string") return undefined;
        if (key === "then" || key === "toJSON") return undefined;

        const relation = relations.get(key);
        if (relation) {
          return {
            any: (refine?: (row: unknown) => unknown) => relation("any", refine),
            /** @deprecated Use any(). */
            some: (refine?: (row: unknown) => unknown) => relation("any", refine),
            none: (refine?: (row: unknown) => unknown) => relation("none", refine),
            all: (refine?: (row: unknown) => unknown) => relation("all", refine),
            /** @deprecated Use all(). */
            every: (refine?: (row: unknown) => unknown) => relation("all", refine),
          };
        }

        if (!fields.has(key)) {
          throw new QueryError(Errors.WHERE.INVALID_FIELD(key), { code: "INVALID_WHERE" });
        }
        return createColumn<T>(key, track);
      },
    });
    return proxy;
  }

  const cacheKey = fields as object;
  let cache = proxyCache.get(cacheKey);
  if (!cache) {
    cache = {};
    proxyCache.set(cacheKey, cache);
  }

  const cached = track ? cache.tracked : cache.selector;
  if (cached) return cached as unknown as RowProxy<T>;

  proxy = new Proxy({} as RowProxy<T>, {
    get(_target, key) {
      if (typeof key !== "string") return undefined;
      if (key === "then" || key === "toJSON") return undefined;
      if (!fields.has(key)) {
        throw new QueryError(Errors.WHERE.INVALID_FIELD(key), { code: "INVALID_WHERE" });
      }
      return createColumn<T>(key, track);
    },
  });

  if (track) cache.tracked = proxy as unknown as RowProxy<Row>;
  else cache.selector = proxy as unknown as RowProxy<Row>;

  return proxy;
}

/** Evaluate a selector (orderBy/select/groupBy) and return the touched column. */
export function evaluateColumnSelector<T extends Row>(
  fn: (row: RowProxy<T>) => unknown,
  fields: ReadonlySet<string>
): string {
  const value = fn(createRowProxy<T>(fields, false));
  if (isColumnLike(value)) return value.field;
  throw new QueryError(Errors.WHERE.INVALID_CALLBACK, { code: "INVALID_WHERE" });
}

export type EvaluatedSort = {
  column: string;
  direction: "ASC" | "DESC";
  nulls?: "first" | "last";
};

/**
 * Evaluate an order selector. A bare column sorts ascending; `.desc()` and
 * friends return sort terms. Arrays preserve the given key order.
 */
export function evaluateOrderSelector<T extends Row>(
  fn: (row: RowProxy<T>) => unknown,
  fields: ReadonlySet<string>
): EvaluatedSort[] {
  const value = fn(createRowProxy<T>(fields, false));
  const entries = Array.isArray(value) ? value : [value];
  if (entries.length === 0) {
    throw new QueryError(Errors.WHERE.INVALID_SORT, { code: "INVALID_SORT" });
  }

  return entries.map((entry) => {
    if (isColumnLike(entry)) {
      return { column: entry.field, direction: "ASC" as const };
    }
    if (isSortTerm(entry)) {
      return {
        column: entry.field,
        direction: entry.direction ?? "ASC",
        ...(entry.nulls ? { nulls: entry.nulls } : {}),
      };
    }
    throw new QueryError(Errors.WHERE.INVALID_SORT, { code: "INVALID_SORT" });
  });
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function normalizeResult<T extends Row>(value: unknown): AnyPredicate<T> {
  if (isColumnLike(value)) {
    throw new QueryError(Errors.WHERE.INVALID_COLUMN_USE, { code: "INVALID_WHERE" });
  }

  if (isPredicate(value)) return value as AnyPredicate<T>;

  throw new QueryError(Errors.WHERE.INVALID_CALLBACK, { code: "INVALID_WHERE" });
}

/**
 * Run a where callback inside a fresh scope and enforce the misuse guard.
 */
export function evaluateProjectionSelector<T extends Row>(
  fn: (row: RowProxy<T>) => unknown,
  fields: ReadonlySet<string>
): Array<{ alias: string; field: string }> {
  const value = fn(createRowProxy<T>(fields, false));
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new QueryError(Errors.WHERE.INVALID_CALLBACK, { code: "INVALID_WHERE" });
  }

  const aliases: Array<{ alias: string; field: string }> = [];
  for (const [alias, column] of Object.entries(value)) {
    if (!isColumnLike(column)) {
      throw new QueryError(Errors.WHERE.INVALID_CALLBACK, { code: "INVALID_WHERE" });
    }
    aliases.push({ alias, field: column.field });
  }

  if (aliases.length === 0) {
    throw new QueryError(Errors.WHERE.INVALID_CALLBACK, { code: "INVALID_WHERE" });
  }
  return aliases;
}

export function evaluateWhere<T extends Row, P = RowProxy<T>>(
  fn: (row: P) => AnyPredicate<T>,
  fields: ReadonlySet<string>,
  relations?: ReadonlyMap<string, RelationAccessor>
): AnyPredicate<T> {
  const scope = new PredicateScope();

  return runInScope(scope, () => {
    const returned = fn(createRowProxy<T>(fields, true, relations) as unknown as P);

    if (isPromiseLike(returned)) {
      throw new QueryError(Errors.WHERE.ASYNC_CALLBACK, { code: "INVALID_WHERE" });
    }

    const predicate = normalizeResult<T>(returned);
    assertScopeComplete(scope, predicate);
    return predicate;
  });
}
