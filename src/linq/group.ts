import type { Row, Sql } from "postgres";
import type { Table } from "../table";
import type { SelectKeys, SqlExpression, SqlFragment } from "../types";
import type { Column, RowColumn, RowProxy } from "./types";

const GROUP_KEY = Symbol("pgbuddy.groupKey");
const AGGREGATE = Symbol("pgbuddy.aggregate");
const AGG_SORT = Symbol("pgbuddy.aggregateSort");

type HavingValue = number | bigint;
type ColumnType = "int" | "bigint" | "numeric" | "other";

export interface AggregateSort {
  readonly [AGG_SORT]: true;
  readonly alias: string;
  readonly direction: "ASC" | "DESC";
  readonly nulls?: "first" | "last";
  asc(): AggregateSort;
  desc(): AggregateSort;
  nullsFirst(): AggregateSort;
  nullsLast(): AggregateSort;
}

export interface HavingExpr {
  readonly alias: string;
  readonly source: "aggregate" | "column";
  readonly operator: string;
  readonly value: HavingValue;
  readonly left?: HavingExpr;
  readonly right?: HavingExpr;
  and(other: HavingExpr): HavingExpr;
  or(other: HavingExpr): HavingExpr;
}

export interface Aggregate<V> {
  readonly [AGGREGATE]: true;
  readonly alias: string;
  readonly __value?: V;
  eq(value: HavingValue): HavingExpr;
  ne(value: HavingValue): HavingExpr;
  gt(value: HavingValue): HavingExpr;
  gte(value: HavingValue): HavingExpr;
  lt(value: HavingValue): HavingExpr;
  lte(value: HavingValue): HavingExpr;
  asc(): AggregateSort;
  desc(): AggregateSort;
  nullsFirst(): AggregateSort;
  nullsLast(): AggregateSort;
}

export interface GroupKeyRef {
  readonly [GROUP_KEY]: true;
  readonly field: string;
  asc(): AggregateSort;
  desc(): AggregateSort;
  nullsFirst(): AggregateSort;
  nullsLast(): AggregateSort;
}

export type AggregateSortInput = Aggregate<unknown> | AggregateSort;

type NumericColumn<T extends Row> = {
  [K in keyof T]-?: NonNullable<T[K]> extends number | bigint ? RowProxy<T>[K] : never;
}[keyof T];

type SumIntValue<C> =
  C extends Column<unknown, Row, infer N> ? (N extends true ? bigint | null : bigint) : never;

export interface GroupProxy<T extends Row, K> {
  readonly key: K;
  count(): Aggregate<number>;
  countBig(): Aggregate<bigint>;
  countDistinct(selector: (row: RowProxy<T>) => RowColumn<T>): Aggregate<number>;
  sum(selector: (row: RowProxy<T>) => RowColumn<T>): Aggregate<string>;
  /** Sum an integer or bigint column as `bigint`. Runtime-validated. */
  sumInt<C extends NumericColumn<T>>(selector: (row: RowProxy<T>) => C): Aggregate<SumIntValue<C>>;
  avg(selector: (row: RowProxy<T>) => RowColumn<T>): Aggregate<string>;
  min<V>(selector: (row: RowProxy<T>) => RowColumn<T>): Aggregate<V>;
  max<V>(selector: (row: RowProxy<T>) => RowColumn<T>): Aggregate<V>;
}

export interface WholeAggregate<V> extends Aggregate<V> {
  readonly __nullable?: true;
}

export interface WholeAggregateProxy<T extends Row> {
  count(): Aggregate<number>;
  countBig(): Aggregate<bigint>;
  countDistinct(selector: (row: RowProxy<T>) => RowColumn<T>): Aggregate<number>;
  sum(selector: (row: RowProxy<T>) => RowColumn<T>): WholeAggregate<string>;
  sumInt<C extends NumericColumn<T>>(selector: (row: RowProxy<T>) => C): WholeAggregate<bigint>;
  avg(selector: (row: RowProxy<T>) => RowColumn<T>): WholeAggregate<string>;
  min<V>(selector: (row: RowProxy<T>) => RowColumn<T>): WholeAggregate<V>;
  max<V>(selector: (row: RowProxy<T>) => RowColumn<T>): WholeAggregate<V>;
}

type WholeAggregateValue<A> = A extends { readonly __nullable?: true }
  ? A extends Aggregate<infer V>
    ? V | null
    : never
  : A extends Aggregate<infer V>
    ? V
    : never;

export type WholeAggregateValues<Shape> = {
  [P in keyof Shape]: WholeAggregateValue<Shape[P]>;
};

type AggregateKind =
  | "count"
  | "countBig"
  | "countDistinct"
  | "sum"
  | "sumInt"
  | "avg"
  | "min"
  | "max";

export type GroupState = {
  expressions: Record<string, SqlExpression<unknown>>;
  decoders: Record<string, (value: unknown) => unknown>;
  next: number;
  columnType?: (field: string) => ColumnType;
};

export function createGroupState(columnType?: (field: string) => ColumnType): GroupState {
  return { expressions: {}, decoders: {}, next: 0, columnType };
}

const isGroupKey = (value: unknown): value is GroupKeyRef =>
  typeof value === "object" &&
  value !== null &&
  (value as { [GROUP_KEY]?: unknown })[GROUP_KEY] === true;

const isAggregate = (value: unknown): value is Aggregate<unknown> =>
  typeof value === "object" &&
  value !== null &&
  (value as { [AGGREGATE]?: unknown })[AGGREGATE] === true;

const isAggregateSort = (value: unknown): value is AggregateSort =>
  typeof value === "object" &&
  value !== null &&
  (value as { [AGG_SORT]?: unknown })[AGG_SORT] === true;

const makeSort = (
  alias: string,
  direction: "ASC" | "DESC",
  nulls?: "first" | "last"
): AggregateSort => ({
  [AGG_SORT]: true as const,
  alias,
  direction,
  nulls,
  asc: () => makeSort(alias, "ASC", nulls),
  desc: () => makeSort(alias, "DESC", nulls),
  nullsFirst: () => makeSort(alias, direction, "first"),
  nullsLast: () => makeSort(alias, direction, "last"),
});

const havingExpr = (
  alias: string,
  operator: string,
  value: HavingValue,
  source: HavingExpr["source"]
): HavingExpr => ({
  alias,
  source,
  operator,
  value,
  and: (other) => combineHaving("AND", havingExpr(alias, operator, value, source), other),
  or: (other) => combineHaving("OR", havingExpr(alias, operator, value, source), other),
});

const combineHaving = (
  operator: "AND" | "OR",
  left: HavingExpr,
  right: HavingExpr
): HavingExpr => ({
  alias: "",
  source: "aggregate",
  operator,
  value: 0,
  left,
  right,
  and: (other) => combineHaving("AND", combineHaving(operator, left, right), other),
  or: (other) => combineHaving("OR", combineHaving(operator, left, right), other),
});

export const createGroupKey = (field: string): GroupKeyRef => ({
  [GROUP_KEY]: true,
  field,
  asc: () => makeSort(field, "ASC"),
  desc: () => makeSort(field, "DESC"),
  nullsFirst: () => makeSort(field, "ASC", "first"),
  nullsLast: () => makeSort(field, "ASC", "last"),
});

export const createGroupKeyObject = (
  fields: Record<string, string>
): Record<string, GroupKeyRef> => {
  const key: Record<string, GroupKeyRef> = {};
  for (const [alias, field] of Object.entries(fields)) key[alias] = createGroupKey(field);
  return key;
};

const parseCount = (value: unknown): number => {
  const parsed = typeof value === "bigint" ? Number(value) : Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error("COUNT exceeds Number.MAX_SAFE_INTEGER; use countBig() instead");
  }
  return parsed;
};

const parseBigInt = (value: unknown): bigint | null =>
  value == null ? null : BigInt(value as string | number | bigint);

const aggregateRef = <V>(alias: string, source: HavingExpr["source"]): Aggregate<V> =>
  ({
    [AGGREGATE]: true as const,
    alias,
    eq: (value: HavingValue) => havingExpr(alias, "=", value, source),
    ne: (value: HavingValue) => havingExpr(alias, "<>", value, source),
    gt: (value: HavingValue) => havingExpr(alias, ">", value, source),
    gte: (value: HavingValue) => havingExpr(alias, ">=", value, source),
    lt: (value: HavingValue) => havingExpr(alias, "<", value, source),
    lte: (value: HavingValue) => havingExpr(alias, "<=", value, source),
    asc: () => makeSort(alias, "ASC"),
    desc: () => makeSort(alias, "DESC"),
    nullsFirst: () => makeSort(alias, "ASC", "first"),
    nullsLast: () => makeSort(alias, "ASC", "last"),
  }) as Aggregate<V>;

const makeAggregate = <V>(
  kind: AggregateKind,
  field: string | undefined,
  state: GroupState,
  sql: Sql<Record<string, unknown>>,
  alias = `__agg${state.next++}`
): Aggregate<V> => {
  let expression: SqlExpression<unknown>;
  let decoder: ((value: unknown) => unknown) | undefined;

  switch (kind) {
    case "count":
      expression = { fragment: sql`COUNT(*)::int8` };
      decoder = parseCount;
      break;
    case "countBig":
      expression = { fragment: sql`COUNT(*)` };
      decoder = parseBigInt;
      break;
    case "countDistinct":
      expression = { fragment: sql`COUNT(DISTINCT ${sql(field as string)})::int8` };
      decoder = parseCount;
      break;
    case "sum":
      expression = { fragment: sql`SUM(${sql(field as string)})` };
      decoder = (value) => (value == null ? null : String(value));
      break;
    case "sumInt": {
      const type = field ? (state.columnType?.(field) ?? "other") : "other";
      if (type !== "int" && type !== "bigint") {
        throw new Error("sumInt() requires an integer or bigint column");
      }
      // No ::int8 cast: PostgreSQL returns bigint for int sums and numeric for
      // bigint sums. BigInt() handles both integral representations.
      expression = { fragment: sql`SUM(${sql(field as string)})` };
      decoder = parseBigInt;
      break;
    }
    case "avg":
      expression = { fragment: sql`AVG(${sql(field as string)})` };
      break;
    case "min":
      expression = { fragment: sql`MIN(${sql(field as string)})` };
      break;
    case "max":
      expression = { fragment: sql`MAX(${sql(field as string)})` };
      break;
  }

  state.expressions[alias] = expression;
  if (decoder) state.decoders[alias] = decoder;

  return aggregateRef<V>(alias, "aggregate");
};

const fieldFromSelector = <T extends Row>(
  selector: (row: RowProxy<T>) => unknown,
  fields: ReadonlySet<string>,
  createRowProxy: (fields: ReadonlySet<string>) => RowProxy<T>,
  columnMap?: Readonly<Record<string, string>>
): string => {
  const value = selector(createRowProxy(fields));
  if (!isJoinColumnValue(value)) {
    throw new Error("Group selector must return a column");
  }
  return columnMap?.[value.field] ?? value.field;
};

const isJoinColumnValue = (value: unknown): value is { field: string } =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { field?: unknown }).field === "string";

const makeGroupProxy = <T extends Row, K>(
  state: GroupState,
  key: K,
  fields: ReadonlySet<string>,
  createRowProxy: (fields: ReadonlySet<string>) => RowProxy<T>,
  sql: Sql<Record<string, unknown>>,
  columnMap?: Readonly<Record<string, string>>
): GroupProxy<T, K> => ({
  key,
  count: () => makeAggregate("count", undefined, state, sql),
  countBig: () => makeAggregate("countBig", undefined, state, sql),
  countDistinct: (selector) =>
    makeAggregate(
      "countDistinct",
      fieldFromSelector(selector, fields, createRowProxy, columnMap),
      state,
      sql
    ),
  sum: (selector) =>
    makeAggregate(
      "sum",
      fieldFromSelector(selector, fields, createRowProxy, columnMap),
      state,
      sql
    ),
  sumInt: (selector) =>
    makeAggregate(
      "sumInt",
      fieldFromSelector(selector, fields, createRowProxy, columnMap),
      state,
      sql
    ),
  avg: (selector) =>
    makeAggregate(
      "avg",
      fieldFromSelector(selector, fields, createRowProxy, columnMap),
      state,
      sql
    ),
  min: (selector) =>
    makeAggregate(
      "min",
      fieldFromSelector(selector, fields, createRowProxy, columnMap),
      state,
      sql
    ),
  max: (selector) =>
    makeAggregate(
      "max",
      fieldFromSelector(selector, fields, createRowProxy, columnMap),
      state,
      sql
    ),
});

const makeWholeProxy = <T extends Row>(
  state: GroupState,
  fields: ReadonlySet<string>,
  createRowProxy: (fields: ReadonlySet<string>) => RowProxy<T>,
  sql: Sql<Record<string, unknown>>,
  columnMap?: Readonly<Record<string, string>>
): WholeAggregateProxy<T> => ({
  count: () => makeAggregate("count", undefined, state, sql),
  countBig: () => makeAggregate("countBig", undefined, state, sql),
  countDistinct: (selector) =>
    makeAggregate(
      "countDistinct",
      fieldFromSelector(selector, fields, createRowProxy, columnMap),
      state,
      sql
    ),
  sum: (selector) =>
    makeAggregate(
      "sum",
      fieldFromSelector(selector, fields, createRowProxy, columnMap),
      state,
      sql
    ) as WholeAggregate<string>,
  sumInt: (selector) =>
    makeAggregate(
      "sumInt",
      fieldFromSelector(selector, fields, createRowProxy, columnMap),
      state,
      sql
    ) as WholeAggregate<bigint>,
  avg: (selector) =>
    makeAggregate(
      "avg",
      fieldFromSelector(selector, fields, createRowProxy, columnMap),
      state,
      sql
    ) as WholeAggregate<string>,
  min: <V>(selector: (row: RowProxy<T>) => RowColumn<T>) =>
    makeAggregate<V>(
      "min",
      fieldFromSelector(selector, fields, createRowProxy, columnMap),
      state,
      sql
    ) as WholeAggregate<V>,
  max: <V>(selector: (row: RowProxy<T>) => RowColumn<T>) =>
    makeAggregate<V>(
      "max",
      fieldFromSelector(selector, fields, createRowProxy, columnMap),
      state,
      sql
    ) as WholeAggregate<V>,
});

const compileHaving = (
  expr: HavingExpr,
  sql: Sql<Record<string, unknown>>,
  expressions: Record<string, SqlExpression<unknown>>
): SqlFragment => {
  if (expr.operator === "AND" || expr.operator === "OR") {
    if (!expr.left || !expr.right) throw new Error("Invalid HAVING expression");
    const left = compileHaving(expr.left, sql, expressions);
    const right = compileHaving(expr.right, sql, expressions);
    const operator = sql.unsafe(expr.operator);
    return sql`(${left}) ${operator} (${right})`;
  }
  if (expr.source === "aggregate") {
    const expression = expressions[expr.alias];
    if (!expression) throw new Error(`Unknown aggregate alias ${expr.alias}`);
    return sql`${expression.fragment} ${sql.unsafe(expr.operator)} ${expr.value}`;
  }
  return sql`${sql(expr.alias)} ${sql.unsafe(expr.operator)} ${expr.value}`;
};

const compileOrder = (
  entries: readonly AggregateSort[],
  sql: Sql<Record<string, unknown>>
): SqlFragment => {
  const fragments = entries.map((entry) => {
    const direction = sql.unsafe(entry.direction);
    const nulls = entry.nulls
      ? sql.unsafe(` NULLS ${entry.nulls === "first" ? "FIRST" : "LAST"}`)
      : sql``;
    return sql`${sql(entry.alias)} ${direction}${nulls}`;
  });
  return fragments.reduce((acc, item, index) => (index === 0 ? item : sql`${acc}, ${item}`), sql``);
};

type GroupSpec =
  | { kind: "key"; field: string; alias: string }
  | { kind: "aggregate"; alias: string; output: string; decoder?: (value: unknown) => unknown };

type ResultValue<S> = S extends Aggregate<infer V> ? V : S;

export type GroupResultValues<Shape> = { [P in keyof Shape]: ResultValue<Shape[P]> };

export type GroupResultProxy<Shape> = {
  [P in keyof Shape]: Shape[P] extends Aggregate<infer V> ? Aggregate<V> : GroupKeyRef;
};

const makeResultProxy = <Shape>(specs: readonly GroupSpec[]): GroupResultProxy<Shape> => {
  const proxy: Record<string, unknown> = {};
  for (const spec of specs) {
    proxy[spec.alias] =
      spec.kind === "key" ? createGroupKey(spec.field) : aggregateRef(spec.output, "aggregate");
  }
  return proxy as GroupResultProxy<Shape>;
};

const resultValues = <Result>(
  specs: readonly GroupSpec[],
  rows: Record<string, unknown>[]
): Result[] =>
  rows.map((row) => {
    const output: Record<string, unknown> = {};
    for (const spec of specs) {
      output[spec.alias] =
        spec.kind === "key"
          ? row[spec.field as keyof typeof row]
          : (spec.decoder?.(row[spec.output]) ?? row[spec.output]);
    }
    return output as Result;
  });

export class LinqAggregateQuery<T extends Row> {
  constructor(
    private readonly table: Table<T, SelectKeys<T>, T>,
    private readonly fields: ReadonlySet<string>,
    private readonly createRowProxy: (fields: ReadonlySet<string>) => RowProxy<T>,
    private readonly state: GroupState,
    private readonly columnMap?: Readonly<Record<string, string>>
  ) {}

  async select<TResult extends Record<string, unknown>>(
    selector: (a: WholeAggregateProxy<T>) => TResult
  ): Promise<WholeAggregateValues<TResult>> {
    const sql = this.table.getSql();
    const proxy = makeWholeProxy(this.state, this.fields, this.createRowProxy, sql, this.columnMap);
    const result = selector(proxy);
    const specs: Array<{
      alias: string;
      output: string;
      decoder?: (value: unknown) => unknown;
    }> = [];

    for (const [alias, value] of Object.entries(result)) {
      if (!isAggregate(value)) {
        throw new Error(`Aggregate projection ${alias} must be an aggregate`);
      }
      specs.push({
        alias,
        output: value.alias,
        decoder: this.state.decoders[value.alias],
      });
    }

    const rows = await this.table.executeAggregate(this.state.expressions);
    const row = rows[0] ?? {};
    const output: Record<string, unknown> = {};
    for (const spec of specs) {
      output[spec.alias] = spec.decoder ? spec.decoder(row[spec.output]) : row[spec.output];
    }
    return output as WholeAggregateValues<TResult>;
  }
}

export class LinqGroupedResult<T extends Row, Result, Shape = Result> {
  constructor(
    private readonly table: Table<T, SelectKeys<T>, T>,
    private readonly keyFields: readonly string[],
    private readonly specs: readonly GroupSpec[],
    private readonly aggregates: Record<string, SqlExpression<unknown>>,
    private readonly state: GroupState,
    private readonly havingValue?: HavingExpr,
    private readonly order: readonly AggregateSort[] = []
  ) {}

  having(
    predicate: (r: GroupResultProxy<Shape>) => HavingExpr
  ): LinqGroupedResult<T, Result, Shape> {
    const proxy = makeResultProxy<Shape>(this.specs);
    return new LinqGroupedResult(
      this.table,
      this.keyFields,
      this.specs,
      this.aggregates,
      this.state,
      predicate(proxy),
      this.order
    );
  }

  orderBy(
    selector: (r: GroupResultProxy<Shape>) => AggregateSortInput | readonly AggregateSortInput[]
  ): LinqGroupedResult<T, Result, Shape> {
    return this.withOrder(selector, false);
  }

  orderByDescending(
    selector: (r: GroupResultProxy<Shape>) => AggregateSortInput | readonly AggregateSortInput[]
  ): LinqGroupedResult<T, Result, Shape> {
    return this.withOrder(selector, true);
  }

  private withOrder(
    selector: (r: GroupResultProxy<Shape>) => AggregateSortInput | readonly AggregateSortInput[],
    descending: boolean
  ): LinqGroupedResult<T, Result, Shape> {
    const proxy = makeResultProxy<Shape>(this.specs);
    const value = selector(proxy);
    const entries = (Array.isArray(value) ? value : [value]).map((entry) => {
      const sort = isAggregate(entry)
        ? makeSort(entry.alias, descending ? "DESC" : "ASC")
        : isAggregateSort(entry)
          ? entry
          : undefined;
      if (!sort) {
        throw new Error("Group ORDER BY must use an aggregate or key sort term");
      }
      return descending ? makeSort(sort.alias, "DESC", sort.nulls) : sort;
    });
    return new LinqGroupedResult(
      this.table,
      this.keyFields,
      this.specs,
      this.aggregates,
      this.state,
      this.havingValue,
      [...this.order, ...entries]
    );
  }

  async findMany(): Promise<Array<Result>> {
    const sql = this.table.getSql();
    let grouped = this.table.groupBy(this.keyFields as never, this.aggregates as never);
    if (this.havingValue) {
      grouped = grouped.having(compileHaving(this.havingValue, sql, this.aggregates));
    }
    if (this.order.length) {
      grouped = grouped.orderByRaw(compileOrder(this.order, sql));
    }
    const rows = (await grouped.findMany()) as Record<string, unknown>[];
    return resultValues<Result>(this.specs, rows);
  }

  async findFirst(): Promise<Result | null> {
    const rows = await this.findMany();
    return rows[0] ?? null;
  }

  async findFirstOrThrow(): Promise<Result> {
    const row = await this.findFirst();
    if (!row) throw new Error("No rows");
    return row;
  }
}

export class LinqGroupedQuery<T extends Row, K> {
  constructor(
    private readonly table: Table<T, SelectKeys<T>, T>,
    private readonly keyFields: readonly (keyof T & string)[],
    private readonly key: K,
    private readonly fields: ReadonlySet<string>,
    private readonly createRowProxy: (fields: ReadonlySet<string>) => RowProxy<T>,
    private readonly state: GroupState = { expressions: {}, decoders: {}, next: 0 },
    private readonly havingExpr?: HavingExpr,
    private readonly order: readonly AggregateSort[] = [],
    private readonly columnMap?: Readonly<Record<string, string>>
  ) {}

  private nextQuery(
    havingExpr: HavingExpr | undefined,
    order: readonly AggregateSort[]
  ): LinqGroupedQuery<T, K> {
    return new LinqGroupedQuery(
      this.table,
      this.keyFields,
      this.key,
      this.fields,
      this.createRowProxy,
      this.state,
      havingExpr,
      order,
      this.columnMap
    );
  }

  /** @deprecated Select first, then call having() on the projected result. */
  having(predicate: (g: GroupProxy<T, K>) => HavingExpr): LinqGroupedQuery<T, K> {
    const sql = this.table.getSql();
    const proxy = makeGroupProxy(
      this.state,
      this.key,
      this.fields,
      this.createRowProxy,
      sql,
      this.columnMap
    );
    return this.nextQuery(predicate(proxy), this.order);
  }

  /** @deprecated Select first, then call orderBy() on the projected result. */
  orderBy(
    selector: (g: GroupProxy<T, K>) => AggregateSortInput | readonly AggregateSortInput[]
  ): LinqGroupedQuery<T, K> {
    const sql = this.table.getSql();
    const proxy = makeGroupProxy(
      this.state,
      this.key,
      this.fields,
      this.createRowProxy,
      sql,
      this.columnMap
    );
    const value = selector(proxy);
    const entries = (Array.isArray(value) ? value : [value]).map((entry) =>
      isAggregate(entry) ? makeSort(entry.alias, "ASC") : entry
    );
    if (!entries.every(isAggregateSort)) {
      throw new Error("Group ORDER BY must use an aggregate sort term");
    }
    return this.nextQuery(this.havingExpr, [...this.order, ...entries]);
  }

  /** @deprecated Select first, then call orderByDescending() on the projected result. */
  orderByDescending(
    selector: (g: GroupProxy<T, K>) => AggregateSortInput | readonly AggregateSortInput[]
  ): LinqGroupedQuery<T, K> {
    const sql = this.table.getSql();
    const proxy = makeGroupProxy(
      this.state,
      this.key,
      this.fields,
      this.createRowProxy,
      sql,
      this.columnMap
    );
    const value = selector(proxy);
    const entries = (Array.isArray(value) ? value : [value]).map((entry) => {
      const sort = isAggregate(entry)
        ? makeSort(entry.alias, "DESC")
        : isAggregateSort(entry)
          ? entry
          : undefined;
      if (!sort) {
        throw new Error("Group ORDER BY must use an aggregate sort term");
      }
      return makeSort(sort.alias, "DESC", sort.nulls);
    });
    return this.nextQuery(this.havingExpr, [...this.order, ...entries]);
  }

  select<TResult extends Record<string, unknown>>(
    selector: (g: GroupProxy<T, K>) => TResult
  ): LinqGroupedResult<T, GroupResultValues<TResult>, TResult> {
    const sql = this.table.getSql();
    const proxy = makeGroupProxy(
      this.state,
      this.key,
      this.fields,
      this.createRowProxy,
      sql,
      this.columnMap
    );
    const result = selector(proxy);
    const specs: GroupSpec[] = [];

    for (const [alias, value] of Object.entries(result)) {
      if (isGroupKey(value)) {
        specs.push({ kind: "key", field: value.field, alias });
      } else if (isAggregate(value)) {
        const decoder = this.state.decoders[value.alias];
        specs.push({ kind: "aggregate", alias, output: value.alias, decoder });
      } else {
        throw new Error(`Group projection ${alias} must be g.key or an aggregate`);
      }
    }

    return new LinqGroupedResult<T, GroupResultValues<TResult>, TResult>(
      this.table,
      this.keyFields,
      specs,
      this.state.expressions,
      this.state,
      this.havingExpr,
      this.order
    );
  }
}
