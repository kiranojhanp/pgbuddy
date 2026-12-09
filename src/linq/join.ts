import type { Row, Sql } from "postgres";
import type { ColumnMap, SqlFragment } from "../types";
import { markTrackedConsumed, registerTracked } from "./predicate-scope";

const JOIN_EXPR = Symbol("pgbuddy.joinExpr");
const JOIN_COLUMN = Symbol("pgbuddy.joinColumn");
const JOIN_SORT = Symbol("pgbuddy.joinSort");

export interface JoinExpr {
  readonly [JOIN_EXPR]: true;
  and(other: JoinExpr): JoinExpr;
  or(other: JoinExpr): JoinExpr;
  not(): JoinExpr;
}

export interface JoinSortTerm {
  readonly [JOIN_SORT]: true;
  readonly alias: string;
  readonly column: string;
  readonly direction?: "ASC" | "DESC";
  readonly nulls?: "first" | "last";
  asc(): JoinSortTerm;
  desc(): JoinSortTerm;
  nullsFirst(): JoinSortTerm;
  nullsLast(): JoinSortTerm;
}

export interface JoinColumn<V> {
  readonly [JOIN_COLUMN]: true;
  readonly alias: string;
  readonly column: string;
  eq(value: V | JoinColumn<V>): JoinExpr;
  ne(value: V | JoinColumn<V>): JoinExpr;
  gt(value: V | JoinColumn<V>): JoinExpr;
  gte(value: V | JoinColumn<V>): JoinExpr;
  lt(value: V | JoinColumn<V>): JoinExpr;
  lte(value: V | JoinColumn<V>): JoinExpr;
  in(values: readonly V[]): JoinExpr;
  isNull(): JoinExpr;
  isNotNull(): JoinExpr;
  isTrue(): JoinExpr;
  isFalse(): JoinExpr;
  asc(): JoinSortTerm;
  desc(): JoinSortTerm;
  nullsFirst(): JoinSortTerm;
  nullsLast(): JoinSortTerm;
}

export type JoinRow<T extends Row> = {
  [K in keyof T]-?: JoinColumn<T[K]>;
};

export type JoinColumnValue<C> = C extends JoinColumn<infer V> ? V : never;

export type JoinTargetLike<S> = {
  getTableName(): string;
  getFieldNames(): readonly string[];
  getSchema(): S;
  getNameOptions(): { columnMap?: ColumnMap };
};

export type JoinTarget<S, A extends string = string> = {
  readonly __pgbuddyJoinTarget: true;
  readonly table: JoinTargetLike<S>;
  readonly alias: A;
  readonly fields: readonly string[];
};

const makeExpr = (compile: (sql: Sql<Record<string, unknown>>) => SqlFragment): JoinExpr => {
  const expr = {
    [JOIN_EXPR]: true as const,
    and(other: JoinExpr) {
      markTrackedConsumed(other);
      return makeExpr((sql) => sql`(${compile(sql)}) AND (${compileJoinExpr(other, sql)})`);
    },
    or(other: JoinExpr) {
      markTrackedConsumed(other);
      return makeExpr((sql) => sql`(${compile(sql)}) OR (${compileJoinExpr(other, sql)})`);
    },
    not() {
      return makeExpr((sql) => sql`NOT (${compile(sql)})`);
    },
  } as JoinExpr;
  (expr as { compile?: unknown }).compile = compile;
  return expr;
};

export const isJoinExpr = (value: unknown): value is JoinExpr =>
  typeof value === "object" &&
  value !== null &&
  (value as { [JOIN_EXPR]?: unknown })[JOIN_EXPR] === true;

export const isJoinColumn = (value: unknown): value is JoinColumn<unknown> =>
  typeof value === "object" &&
  value !== null &&
  (value as { [JOIN_COLUMN]?: unknown })[JOIN_COLUMN] === true;

export const isJoinSortTerm = (value: unknown): value is JoinSortTerm =>
  typeof value === "object" &&
  value !== null &&
  (value as { [JOIN_SORT]?: unknown })[JOIN_SORT] === true;

const columnRef = (sql: Sql<Record<string, unknown>>, column: JoinColumn<unknown>): SqlFragment =>
  sql`${sql(column.alias)}.${sql(column.column)}`;

const compare = (left: JoinColumn<unknown>, operator: string, value: unknown): JoinExpr => {
  markTrackedConsumed(left);
  if (isJoinColumn(value)) markTrackedConsumed(value);
  return makeExpr((sql) => {
    const right = isJoinColumn(value) ? columnRef(sql, value) : sql`${value}`;
    return sql`${columnRef(sql, left)} ${sql.unsafe(operator)} ${right}`;
  });
};

const makeJoinSort = (
  alias: string,
  column: string,
  direction?: "ASC" | "DESC",
  nulls?: "first" | "last"
): JoinSortTerm => ({
  [JOIN_SORT]: true as const,
  alias,
  column,
  direction,
  nulls,
  asc: () => makeJoinSort(alias, column, "ASC", nulls),
  desc: () => makeJoinSort(alias, column, "DESC", nulls),
  nullsFirst: () => makeJoinSort(alias, column, direction, "first"),
  nullsLast: () => makeJoinSort(alias, column, direction, "last"),
});

const makeColumn = (alias: string, column: string): JoinColumn<unknown> => {
  const handle = {
    [JOIN_COLUMN]: true as const,
    alias,
    column,
    eq: (value: unknown) => {
      markTrackedConsumed(handle);
      return compare(handle, "=", value);
    },
    ne: (value: unknown) => {
      markTrackedConsumed(handle);
      return compare(handle, "<>", value);
    },
    gt: (value: unknown) => {
      markTrackedConsumed(handle);
      return compare(handle, ">", value);
    },
    gte: (value: unknown) => {
      markTrackedConsumed(handle);
      return compare(handle, ">=", value);
    },
    lt: (value: unknown) => {
      markTrackedConsumed(handle);
      return compare(handle, "<", value);
    },
    lte: (value: unknown) => {
      markTrackedConsumed(handle);
      return compare(handle, "<=", value);
    },
    in: (values: readonly unknown[]) => {
      markTrackedConsumed(handle);
      return makeExpr((sql) => sql`${columnRef(sql, handle)} = ANY(${values as never})`);
    },
    isNull: () => {
      markTrackedConsumed(handle);
      return makeExpr((sql) => sql`${columnRef(sql, handle)} IS NULL`);
    },
    isNotNull: () => {
      markTrackedConsumed(handle);
      return makeExpr((sql) => sql`${columnRef(sql, handle)} IS NOT NULL`);
    },
    isTrue: () => {
      markTrackedConsumed(handle);
      return makeExpr((sql) => sql`${columnRef(sql, handle)} IS TRUE`);
    },
    isFalse: () => {
      markTrackedConsumed(handle);
      return makeExpr((sql) => sql`${columnRef(sql, handle)} IS FALSE`);
    },
    asc: () => makeJoinSort(alias, column, "ASC"),
    desc: () => makeJoinSort(alias, column, "DESC"),
    nullsFirst: () => makeJoinSort(alias, column, undefined, "first"),
    nullsLast: () => makeJoinSort(alias, column, undefined, "last"),
  } as JoinColumn<unknown>;
  registerTracked(handle);
  return handle;
};

export function createJoinRow<T extends Row>(
  fields: readonly string[],
  alias: string,
  columnMap?: ColumnMap
): JoinRow<T> {
  const available = new Set(fields);
  return new Proxy({} as JoinRow<T>, {
    get(_target, key) {
      if (typeof key !== "string" || !available.has(key)) {
        throw new Error(`Unknown join column "${String(key)}"`);
      }
      return makeColumn(alias, columnMap?.[key] ?? key);
    },
  });
}

export function compileJoinColumn(
  column: JoinColumn<unknown>,
  sql: Sql<Record<string, unknown>>
): SqlFragment {
  return columnRef(sql, column);
}

export const isJoinTarget = (value: unknown): value is JoinTarget<unknown> =>
  typeof value === "object" &&
  value !== null &&
  (value as { __pgbuddyJoinTarget?: unknown }).__pgbuddyJoinTarget === true;

export function compileJoinExpr(expr: JoinExpr, sql: Sql<Record<string, unknown>>): SqlFragment {
  if (!isJoinExpr(expr)) {
    throw new Error("Invalid join expression");
  }
  const compile = (expr as { compile?: (sql: Sql<Record<string, unknown>>) => SqlFragment })
    .compile;
  if (!compile) throw new Error("Invalid join expression");
  return compile(sql);
}

export function joinSql(strings: TemplateStringsArray, ...values: unknown[]): JoinExpr {
  for (const value of values) {
    if (isJoinColumn(value)) markTrackedConsumed(value);
  }
  return makeExpr((sql) => {
    const mapped = values.map((value) => (isJoinColumn(value) ? columnRef(sql, value) : value));
    return sql(strings, ...(mapped as never[]));
  });
}

/** @deprecated Use and(...) from the main entry point. */
export function andJoin(...expressions: JoinExpr[]): JoinExpr {
  if (expressions.length === 0) return makeExpr((sql) => sql`TRUE`);
  return expressions.reduce((left, right) => left.and(right));
}

/** @deprecated Use or(...) from the main entry point. */
export function orJoin(...expressions: JoinExpr[]): JoinExpr {
  if (expressions.length === 0) return makeExpr((sql) => sql`FALSE`);
  return expressions.reduce((left, right) => left.or(right));
}

export const joinColumn = makeColumn;
