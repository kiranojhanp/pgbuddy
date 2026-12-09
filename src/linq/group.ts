import type { Row, Sql } from "postgres";
import type { Table } from "../table";
import type { SelectKeys, SqlExpression, SqlFragment } from "../types";
import type { RowColumn, RowProxy } from "./types";

const GROUP_KEY = Symbol("pgbuddy.groupKey");
const AGGREGATE = Symbol("pgbuddy.aggregate");

export interface HavingExpr {
  readonly alias: string;
  readonly operator: string;
  readonly value: number;
  readonly left?: HavingExpr;
  readonly right?: HavingExpr;
  and(other: HavingExpr): HavingExpr;
  or(other: HavingExpr): HavingExpr;
}

export interface Aggregate<V> {
  readonly [AGGREGATE]: true;
  readonly alias: string;
  readonly __value?: V;
  eq(value: number): HavingExpr;
  ne(value: number): HavingExpr;
  gt(value: number): HavingExpr;
  gte(value: number): HavingExpr;
  lt(value: number): HavingExpr;
  lte(value: number): HavingExpr;
}

export interface GroupProxy<T extends Row, K> {
  readonly key: K;
  count(): Aggregate<number>;
  countBig(): Aggregate<bigint>;
  countDistinct(selector: (row: RowProxy<T>) => RowColumn<T>): Aggregate<number>;
  sum(selector: (row: RowProxy<T>) => RowColumn<T>): Aggregate<string>;
  avg(selector: (row: RowProxy<T>) => RowColumn<T>): Aggregate<string>;
  min<V>(selector: (row: RowProxy<T>) => RowColumn<T>): Aggregate<V>;
  max<V>(selector: (row: RowProxy<T>) => RowColumn<T>): Aggregate<V>;
}

type AggregateKind = "count" | "countBig" | "countDistinct" | "sum" | "avg" | "min" | "max";

type GroupState = {
  expressions: Record<string, SqlExpression<unknown>>;
  decoders: Record<string, (value: unknown) => unknown>;
  next: number;
};

type GroupKeyRef = {
  readonly [GROUP_KEY]: true;
  readonly field: string;
};

export const createGroupKey = (field: string): GroupKeyRef => ({
  [GROUP_KEY]: true,
  field,
});

export const createGroupKeyObject = (
  fields: Record<string, string>
): Record<string, GroupKeyRef> => {
  const key: Record<string, GroupKeyRef> = {};
  for (const [alias, field] of Object.entries(fields)) key[alias] = createGroupKey(field);
  return key;
};

const isGroupKey = (value: unknown): value is GroupKeyRef =>
  typeof value === "object" &&
  value !== null &&
  (value as { [GROUP_KEY]?: unknown })[GROUP_KEY] === true;

const isAggregate = (value: unknown): value is Aggregate<unknown> =>
  typeof value === "object" &&
  value !== null &&
  (value as { [AGGREGATE]?: unknown })[AGGREGATE] === true;

const havingExpr = (alias: string, operator: string, value: number): HavingExpr => ({
  alias,
  operator,
  value,
  and: (other) => combineHaving("AND", havingExpr(alias, operator, value), other),
  or: (other) => combineHaving("OR", havingExpr(alias, operator, value), other),
});

const combineHaving = (operator: "AND" | "OR", left: HavingExpr, right: HavingExpr): HavingExpr =>
  ({
    alias: "",
    operator,
    value: 0,
    and: (other) => combineHaving("AND", combineHaving(operator, left, right), other),
    or: (other) => combineHaving("OR", combineHaving(operator, left, right), other),
  }) as HavingExpr;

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
      expression = { fragment: sql`COUNT(*)::int` };
      break;
    case "countBig":
      expression = { fragment: sql`COUNT(*)` };
      decoder = (value) => (value == null ? null : BigInt(value as string));
      break;
    case "countDistinct":
      expression = { fragment: sql`COUNT(DISTINCT ${sql(field as string)})::int` };
      break;
    case "sum":
      expression = { fragment: sql`SUM(${sql(field as string)})` };
      break;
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

  const aggregate = {
    [AGGREGATE]: true as const,
    alias,
    eq: (value: number) => havingExpr(alias, "=", value),
    ne: (value: number) => havingExpr(alias, "<>", value),
    gt: (value: number) => havingExpr(alias, ">", value),
    gte: (value: number) => havingExpr(alias, ">=", value),
    lt: (value: number) => havingExpr(alias, "<", value),
    lte: (value: number) => havingExpr(alias, "<=", value),
  } as Aggregate<V>;
  return aggregate;
};

const fieldFromSelector = <T extends Row>(
  selector: (row: RowProxy<T>) => RowColumn<T>,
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
  const expression = expressions[expr.alias];
  if (!expression) throw new Error(`Unknown aggregate alias ${expr.alias}`);
  return sql`${expression.fragment} ${sql.unsafe(expr.operator)} ${expr.value}`;
};

type GroupSpec =
  | { kind: "key"; field: string; alias: string }
  | { kind: "aggregate"; alias: string; output: string; decoder?: (value: unknown) => unknown };

export class LinqGroupedResult<T extends Row, Result> {
  constructor(
    private readonly table: Table<T, SelectKeys<T>, T>,
    private readonly keyFields: readonly string[],
    private readonly specs: readonly GroupSpec[],
    private readonly aggregates: Record<string, SqlExpression<unknown>>,
    private readonly having?: HavingExpr,
    private readonly order?: { alias: string; direction: "ASC" | "DESC" }
  ) {}

  async findMany(): Promise<Array<Result>> {
    const sql = this.table.getSql();
    let grouped = this.table.groupBy(this.keyFields as never, this.aggregates as never);
    if (this.having) grouped = grouped.having(compileHaving(this.having, sql, this.aggregates));
    if (this.order) {
      grouped = grouped.orderByRaw(
        sql`${sql(this.order.alias)} ${sql.unsafe(this.order.direction)}`
      );
    }
    const rows = await grouped.findMany();
    return rows.map((row) => {
      const output: Record<string, unknown> = {};
      for (const spec of this.specs) {
        output[spec.alias] =
          spec.kind === "key"
            ? row[spec.field as keyof typeof row]
            : (spec.decoder?.(row[spec.output]) ?? row[spec.output]);
      }
      return output as Result;
    });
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
    private readonly order?: { alias: string; direction: "ASC" | "DESC" }
  ) {}

  having(predicate: (g: GroupProxy<T, K>) => HavingExpr): LinqGroupedQuery<T, K> {
    const sql = this.table.getSql();
    const proxy = makeGroupProxy(this.state, this.key, this.fields, this.createRowProxy, sql);
    return new LinqGroupedQuery(
      this.table,
      this.keyFields,
      this.key,
      this.fields,
      this.createRowProxy,
      this.state,
      predicate(proxy),
      this.order
    );
  }

  orderByDescending(selector: (g: GroupProxy<T, K>) => Aggregate<unknown>): LinqGroupedQuery<T, K> {
    const sql = this.table.getSql();
    const proxy = makeGroupProxy(this.state, this.key, this.fields, this.createRowProxy, sql);
    const aggregate = selector(proxy);
    return new LinqGroupedQuery(
      this.table,
      this.keyFields,
      this.key,
      this.fields,
      this.createRowProxy,
      this.state,
      this.havingExpr,
      { alias: aggregate.alias, direction: "DESC" }
    );
  }

  select<TResult extends Record<string, unknown>>(
    selector: (g: GroupProxy<T, K>) => TResult
  ): LinqGroupedResult<
    T,
    { [P in keyof TResult]: TResult[P] extends Aggregate<infer V> ? V : TResult[P] }
  > {
    const sql = this.table.getSql();
    const proxy = makeGroupProxy(this.state, this.key, this.fields, this.createRowProxy, sql);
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

    return new LinqGroupedResult<
      T,
      { [P in keyof TResult]: TResult[P] extends Aggregate<infer V> ? V : TResult[P] }
    >(this.table, this.keyFields, specs, this.state.expressions, this.havingExpr, this.order);
  }
}
