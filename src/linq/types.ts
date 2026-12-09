import type { Row } from "postgres";
import type { AndPredicate, AnyPredicate, OrPredicate, Predicate } from "../predicates";

export interface NullableColumn<T extends Row> {
  isNull(): Predicate<T>;
  isNotNull(): Predicate<T>;
}

/** A sort term produced by `.asc()`, `.desc()`, `.nullsFirst()`, or `.nullsLast()`. */
export interface SortColumn<T extends Row> {
  asc(): SortColumn<T>;
  desc(): SortColumn<T>;
  nullsFirst(): SortColumn<T>;
  nullsLast(): SortColumn<T>;
}

export interface Column<V, T extends Row, N extends boolean = false> extends SortColumn<T> {
  eq(value: N extends true ? V | null : V): Predicate<T>;
  ne(value: N extends true ? V | null : V): Predicate<T>;
  in(values: readonly V[]): Predicate<T>;
  notIn(values: readonly V[]): Predicate<T>;
}

export interface OrderedColumn<V, T extends Row, N extends boolean = false>
  extends Column<V, T, N> {
  gt(value: V): Predicate<T>;
  gte(value: V): Predicate<T>;
  lt(value: V): Predicate<T>;
  lte(value: V): Predicate<T>;
  between(low: V, high: V): Predicate<T>;
  notBetween(low: V, high: V): Predicate<T>;
}

export interface TextColumn<T extends Row, N extends boolean = false>
  extends OrderedColumn<string, T, N> {
  like(pattern: string): Predicate<T>;
  ilike(pattern: string): Predicate<T>;
  contains(value: string): Predicate<T>;
  icontains(value: string): Predicate<T>;
  startsWith(value: string): Predicate<T>;
  endsWith(value: string): Predicate<T>;
}

export interface ArrayColumn<E, T extends Row> {
  arrayContains(values: readonly E[]): Predicate<T>;
  arrayContainedBy(values: readonly E[]): Predicate<T>;
  arrayOverlaps(values: readonly E[]): Predicate<T>;
}

export interface JsonColumn<T extends Row> {
  jsonContains(value: unknown): Predicate<T>;
  jsonHasKey(key: string): Predicate<T>;
  jsonHasAnyKey(keys: readonly string[]): Predicate<T>;
  jsonHasAllKeys(keys: readonly string[]): Predicate<T>;
}

export type BoolColumn<T extends Row> = Column<boolean, T> & {
  isTrue(): Predicate<T>;
  isFalse(): Predicate<T>;
  and(other: AnyPredicate<T>): AndPredicate<T>;
  or(other: AnyPredicate<T>): OrPredicate<T>;
  not(): Predicate<T>;
};

type WithNullable<C, N extends boolean, T extends Row> = N extends true ? C & NullableColumn<T> : C;

export type ColumnFor<V, N extends boolean, T extends Row> = WithNullable<
  V extends Date
    ? OrderedColumn<Date, T, N>
    : V extends string
      ? TextColumn<T, N>
      : V extends number | bigint
        ? OrderedColumn<V, T, N>
        : [V] extends [boolean]
          ? BoolColumn<T>
          : V extends readonly (infer E)[]
            ? Column<V, T, N> & ArrayColumn<E, T>
            : V extends Record<string, unknown>
              ? Column<V, T, N> & JsonColumn<T>
              : Column<V, T, N>,
  N,
  T
>;

export type RowProxy<T extends Row> = {
  [K in keyof T]-?: ColumnFor<NonNullable<T[K]>, null extends T[K] ? true : false, T>;
};

export type RowColumn<T extends Row> = RowProxy<T>[keyof T];

export type ColumnValue<C> = C extends {
  eq(value: infer V, ...args: never[]): unknown;
}
  ? V
  : unknown;
