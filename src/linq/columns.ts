import type { Row } from "postgres";
import {
  type AndPredicate,
  type AnyPredicate,
  andPredicates,
  arrayContainedBy,
  arrayContains,
  arrayOverlaps,
  between,
  contains,
  endsWith,
  eq,
  gt,
  gte,
  icontains,
  ilike,
  inArray,
  isFalse,
  isNotNull,
  isNull,
  isTrue,
  jsonContains,
  jsonHasAllKeys,
  jsonHasAnyKey,
  jsonHasKey,
  like,
  lt,
  lte,
  markPredicateTrusted,
  ne,
  notBetween,
  notInArray,
  notPredicates,
  type OrPredicate,
  orPredicates,
  type Predicate,
  startsWith,
} from "../predicates";
import { markTrackedConsumed, registerTracked } from "./predicate-scope";
import { COLUMN, SORT } from "./symbols";

export type SortDirection = "ASC" | "DESC";
export type SortNulls = "first" | "last";

export type RuntimeSortTerm = {
  readonly [SORT]: true;
  readonly field: string;
  readonly direction?: SortDirection;
  readonly nulls?: SortNulls;
  asc(): RuntimeSortTerm;
  desc(): RuntimeSortTerm;
  nullsFirst(): RuntimeSortTerm;
  nullsLast(): RuntimeSortTerm;
};

export function isSortTerm(value: unknown): value is RuntimeSortTerm {
  return (
    typeof value === "object" && value !== null && (value as { [SORT]?: unknown })[SORT] === true
  );
}

const makeSort = (
  field: string,
  direction?: SortDirection,
  nulls?: SortNulls
): RuntimeSortTerm => ({
  [SORT]: true as const,
  field,
  direction,
  nulls,
  asc: () => makeSort(field, "ASC", nulls),
  desc: () => makeSort(field, "DESC", nulls),
  nullsFirst: () => makeSort(field, direction, "first"),
  nullsLast: () => makeSort(field, direction, "last"),
});

export type ColumnHandle<T extends Row> = {
  readonly [COLUMN]: true;
  readonly field: string;
  toPredicate(): Predicate<T>;
  asc(): RuntimeSortTerm;
  desc(): RuntimeSortTerm;
  nullsFirst(): RuntimeSortTerm;
  nullsLast(): RuntimeSortTerm;
  eq(value: unknown): Predicate<T>;
  ne(value: unknown): Predicate<T>;
  in(values: readonly unknown[]): Predicate<T>;
  notIn(values: readonly unknown[]): Predicate<T>;
  isNull(): Predicate<T>;
  isNotNull(): Predicate<T>;
  isTrue(): Predicate<T>;
  isFalse(): Predicate<T>;
  gt(value: unknown): Predicate<T>;
  gte(value: unknown): Predicate<T>;
  lt(value: unknown): Predicate<T>;
  lte(value: unknown): Predicate<T>;
  between(low: unknown, high: unknown): Predicate<T>;
  notBetween(low: unknown, high: unknown): Predicate<T>;
  like(pattern: string): Predicate<T>;
  ilike(pattern: string): Predicate<T>;
  contains(value: string): Predicate<T>;
  icontains(value: string): Predicate<T>;
  startsWith(value: string): Predicate<T>;
  endsWith(value: string): Predicate<T>;
  arrayContains(values: readonly unknown[]): Predicate<T>;
  arrayContainedBy(values: readonly unknown[]): Predicate<T>;
  arrayOverlaps(values: readonly unknown[]): Predicate<T>;
  jsonContains(value: unknown): Predicate<T>;
  jsonHasKey(key: string): Predicate<T>;
  jsonHasAnyKey(keys: readonly string[]): Predicate<T>;
  jsonHasAllKeys(keys: readonly string[]): Predicate<T>;
  and(other: AnyPredicate<T>): AndPredicate<T>;
  or(other: AnyPredicate<T>): OrPredicate<T>;
  not(): Predicate<T>;
};

class ColumnHandleImpl<T extends Row> implements ColumnHandle<T> {
  readonly [COLUMN] = true as const;
  readonly field: string;

  constructor(field: string) {
    this.field = field;
  }

  private get key(): keyof T & string {
    return this.field as keyof T & string;
  }

  private consume(): void {
    markTrackedConsumed(this);
  }

  private trusted(predicate: Predicate<T>): Predicate<T> {
    return markPredicateTrusted(predicate);
  }

  private value(input: unknown): T[keyof T & string] {
    return input as T[keyof T & string];
  }

  toPredicate(): Predicate<T> {
    this.consume();
    return this.trusted(eq(this.key, true as T[keyof T & string]));
  }

  eq(input: unknown): Predicate<T> {
    this.consume();
    return this.trusted(eq(this.key, this.value(input)));
  }

  ne(input: unknown): Predicate<T> {
    this.consume();
    return this.trusted(ne(this.key, this.value(input)));
  }

  in(values: readonly unknown[]): Predicate<T> {
    this.consume();
    return this.trusted(
      inArray(
        this.key,
        values.map((value) => this.value(value))
      )
    );
  }

  notIn(values: readonly unknown[]): Predicate<T> {
    this.consume();
    return this.trusted(
      notInArray(
        this.key,
        values.map((value) => this.value(value))
      )
    );
  }

  isNull(): Predicate<T> {
    this.consume();
    return this.trusted(isNull(this.key));
  }

  isNotNull(): Predicate<T> {
    this.consume();
    return this.trusted(isNotNull(this.key));
  }

  isTrue(): Predicate<T> {
    this.consume();
    return this.trusted(isTrue(this.key));
  }

  isFalse(): Predicate<T> {
    this.consume();
    return this.trusted(isFalse(this.key));
  }

  asc(): RuntimeSortTerm {
    return makeSort(this.field, "ASC");
  }

  desc(): RuntimeSortTerm {
    return makeSort(this.field, "DESC");
  }

  nullsFirst(): RuntimeSortTerm {
    return makeSort(this.field, undefined, "first");
  }

  nullsLast(): RuntimeSortTerm {
    return makeSort(this.field, undefined, "last");
  }

  gt(input: unknown): Predicate<T> {
    this.consume();
    return this.trusted(gt(this.key, this.value(input)));
  }

  gte(input: unknown): Predicate<T> {
    this.consume();
    return this.trusted(gte(this.key, this.value(input)));
  }

  lt(input: unknown): Predicate<T> {
    this.consume();
    return this.trusted(lt(this.key, this.value(input)));
  }

  lte(input: unknown): Predicate<T> {
    this.consume();
    return this.trusted(lte(this.key, this.value(input)));
  }

  between(low: unknown, high: unknown): Predicate<T> {
    this.consume();
    return this.trusted(between(this.key, this.value(low), this.value(high)));
  }

  notBetween(low: unknown, high: unknown): Predicate<T> {
    this.consume();
    return this.trusted(notBetween(this.key, this.value(low), this.value(high)));
  }

  like(pattern: string): Predicate<T> {
    this.consume();
    return this.trusted(like(this.key, pattern));
  }

  ilike(pattern: string): Predicate<T> {
    this.consume();
    return this.trusted(ilike(this.key, pattern));
  }

  contains(input: string): Predicate<T> {
    this.consume();
    return this.trusted(contains(this.key, input));
  }

  icontains(input: string): Predicate<T> {
    this.consume();
    return this.trusted(icontains(this.key, input));
  }

  startsWith(input: string): Predicate<T> {
    this.consume();
    return this.trusted(startsWith(this.key, input));
  }

  endsWith(input: string): Predicate<T> {
    this.consume();
    return this.trusted(endsWith(this.key, input));
  }

  arrayContains(values: readonly unknown[]): Predicate<T> {
    this.consume();
    return this.trusted(arrayContains(this.key, values));
  }

  arrayContainedBy(values: readonly unknown[]): Predicate<T> {
    this.consume();
    return this.trusted(arrayContainedBy(this.key, values));
  }

  arrayOverlaps(values: readonly unknown[]): Predicate<T> {
    this.consume();
    return this.trusted(arrayOverlaps(this.key, values));
  }

  jsonContains(input: unknown): Predicate<T> {
    this.consume();
    return this.trusted(jsonContains(this.key, input));
  }

  jsonHasKey(input: string): Predicate<T> {
    this.consume();
    return this.trusted(jsonHasKey(this.key, input));
  }

  jsonHasAnyKey(keys: readonly string[]): Predicate<T> {
    this.consume();
    return this.trusted(jsonHasAnyKey(this.key, keys));
  }

  jsonHasAllKeys(keys: readonly string[]): Predicate<T> {
    this.consume();
    return this.trusted(jsonHasAllKeys(this.key, keys));
  }

  and(other: AnyPredicate<T>): AndPredicate<T> {
    this.consume();
    return andPredicates(this as unknown as Predicate<T>, other);
  }

  or(other: AnyPredicate<T>): OrPredicate<T> {
    this.consume();
    return orPredicates(this as unknown as Predicate<T>, other);
  }

  not(): Predicate<T> {
    this.consume();
    return notPredicates(this as unknown as Predicate<T>);
  }
}

/**
 * Build a fresh column handle for one property access. Handles are tracked by
 * the active where scope; selector lambdas create them without a scope.
 */
export function createColumn<T extends Row>(field: string, track = true): ColumnHandle<T> {
  const handle = new ColumnHandleImpl<T>(field);
  if (track) registerTracked(handle);
  return handle;
}
