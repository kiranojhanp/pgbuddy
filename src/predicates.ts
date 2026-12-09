import type { Row } from "postgres";
import { Errors, QueryError } from "./errors";
import { isJoinExpr, type JoinExpr } from "./query/join";
import {
  currentScope,
  markTrackedConsumed,
  mergeTrackedScopes,
  registerTracked,
  trackedScope,
} from "./query/predicate-scope";
import { COLUMN } from "./query/symbols";
import type { LikePattern, SqlFragment, WhereCondition } from "./types";

const PREDICATE = Symbol("pgbuddy.predicate");
const TRUSTED = Symbol("pgbuddy.trusted");

type ComparisonOperator = "=" | "!=" | ">" | "<" | ">=" | "<=";
type LikeOperator = "LIKE" | "ILIKE";
type StringPattern = "contains" | "startsWith" | "endsWith";

/**
 * Internal AST for a composable filter expression. Instances are created with
 * the exported helpers (`eq`, `and`, `or`, ...) and are immutable.
 */
export type PredicateNode<T extends Row> =
  | {
      type: "comparison";
      field: keyof T & string;
      operator: ComparisonOperator;
      value: unknown;
    }
  | {
      type: "in";
      field: keyof T & string;
      values: readonly unknown[];
      negated: boolean;
    }
  | {
      type: "null";
      field: keyof T & string;
      negated: boolean;
    }
  | {
      type: "boolean";
      field: keyof T & string;
      value: boolean;
    }
  | {
      type: "like";
      field: keyof T & string;
      operator: LikeOperator;
      value: string;
      pattern?: LikePattern;
    }
  | {
      type: "stringPattern";
      field: keyof T & string;
      pattern: StringPattern;
      value: string;
      caseInsensitive?: boolean;
    }
  | {
      type: "between";
      field: keyof T & string;
      low: unknown;
      high: unknown;
      negated: boolean;
    }
  | {
      type: "and" | "or";
      predicates: readonly AnyPredicate<T>[];
    }
  | {
      type: "not";
      predicate: AnyPredicate<T>;
    }
  | {
      type: "operator";
      field: keyof T & string;
      operator: "@>" | "<@" | "&&" | "?" | "?|" | "?&";
      value: unknown;
    }
  | {
      type: "raw";
      fragment: SqlFragment;
    }
  | {
      type: "constant";
      value: boolean;
    };

/**
 * A composable filter expression. Combine predicates with `and`, `or` and
 * `not`, and pass them to {@link Table.where}.
 *
 * @example
 * ```typescript
 * await users
 *   .where(or(eq("email", email), eq("username", username)))
 *   .where(not(eq("status", "banned")))
 *   .findMany();
 * ```
 */
export interface PredicateBase<T extends Row> {
  readonly [PREDICATE]: PredicateNode<T>;
  not(): Predicate<T>;
}

/** Type-level error for calls that mix row predicates and join expressions. */
export type MixedPredicateError<Message extends string> = {
  readonly __pgbuddyMixedPredicateError: Message;
};

/** A predicate that may start an AND or an OR chain. */
export interface Predicate<T extends Row> extends PredicateBase<T> {
  and(other: AnyPredicate<T>): AndPredicate<T>;
  or(other: AnyPredicate<T>): OrPredicate<T>;
}

/** An AND chain; use `or(...)` to group it with an OR branch. */
export interface AndPredicate<T extends Row> extends PredicateBase<T> {
  and(other: AnyPredicate<T>): AndPredicate<T>;
}

/** An OR chain; use `and(...)` to group it with an AND branch. */
export interface OrPredicate<T extends Row> extends PredicateBase<T> {
  or(other: AnyPredicate<T>): OrPredicate<T>;
}

/** Any predicate form accepted by `where`, `and`, `or`, and `not`. */
export type AnyPredicate<T extends Row> = Predicate<T> | AndPredicate<T> | OrPredicate<T>;

type ColumnLike = {
  readonly [COLUMN]: true;
  readonly field: string;
  toPredicate(): Predicate<Row>;
};

/**
 * All the shapes accepted by `where`:
 * - a plain object of equality conditions
 * - an array of `WhereCondition` objects
 * - a composable predicate from `eq`/`and`/`or`/...
 */
export type WhereInput<T extends Row> = Partial<T> | WhereCondition<T>[] | AnyPredicate<T>;

class PredicateImpl<T extends Row> implements Predicate<T> {
  readonly [PREDICATE]: PredicateNode<T>;

  constructor(node: PredicateNode<T>) {
    this[PREDICATE] = node;
  }

  and(other: AnyPredicate<T>): AndPredicate<T> {
    return andTwo(this as unknown as Predicate<T>, other);
  }

  or(other: AnyPredicate<T>): OrPredicate<T> {
    return orTwo(this as unknown as Predicate<T>, other);
  }

  not(): Predicate<T> {
    return notPredicates(this);
  }
}

class AndPredicateImpl<T extends Row> implements AndPredicate<T> {
  readonly [PREDICATE]: PredicateNode<T>;

  constructor(node: PredicateNode<T>) {
    this[PREDICATE] = node;
  }

  and(other: AnyPredicate<T>): AndPredicate<T> {
    return andTwo(this as unknown as Predicate<T>, other);
  }

  or(_other: AnyPredicate<T>): never {
    throw new QueryError(Errors.WHERE.MIXED_LOGIC, { code: "INVALID_WHERE" });
  }

  not(): Predicate<T> {
    return notPredicates(this as unknown as Predicate<T>);
  }
}

class OrPredicateImpl<T extends Row> implements OrPredicate<T> {
  readonly [PREDICATE]: PredicateNode<T>;

  constructor(node: PredicateNode<T>) {
    this[PREDICATE] = node;
  }

  and(_other: AnyPredicate<T>): never {
    throw new QueryError(Errors.WHERE.MIXED_LOGIC, { code: "INVALID_WHERE" });
  }

  or(other: AnyPredicate<T>): OrPredicate<T> {
    return orTwo(this as unknown as Predicate<T>, other);
  }

  not(): Predicate<T> {
    return notPredicates(this as unknown as Predicate<T>);
  }
}

type PredicateKind = "base" | "and" | "or";

function createPredicate<T extends Row>(
  node: PredicateNode<T>,
  scope = currentScope(),
  trusted = false,
  kind: PredicateKind = "base"
): Predicate<T> {
  const predicate =
    kind === "and"
      ? new AndPredicateImpl<T>(node)
      : kind === "or"
        ? new OrPredicateImpl<T>(node)
        : new PredicateImpl<T>(node);
  if (trusted) (predicate as { [TRUSTED]?: boolean })[TRUSTED] = true;
  registerTracked(predicate, scope);
  return predicate as unknown as Predicate<T>;
}

/** Mark a predicate as created from typed column methods. */
export function markPredicateTrusted<T extends Row>(predicate: Predicate<T>): Predicate<T> {
  (predicate as { [TRUSTED]?: boolean })[TRUSTED] = true;
  return predicate;
}

export function isPredicateTrusted(predicate: object): boolean {
  return (predicate as { [TRUSTED]?: boolean })[TRUSTED] === true;
}

export function isPredicate(value: unknown): value is Predicate<Row> {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { [PREDICATE]?: unknown })[PREDICATE] !== undefined
  );
}

export function isColumnLike(value: unknown): value is ColumnLike {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { [COLUMN]?: unknown })[COLUMN] === true &&
    typeof (value as { toPredicate?: unknown }).toPredicate === "function"
  );
}

function normalizePredicate<T extends Row>(value: AnyPredicate<T>): AnyPredicate<T> {
  if (isColumnLike(value)) {
    return value.toPredicate() as Predicate<T>;
  }
  return value;
}

export function getPredicateNode<T extends Row>(predicate: AnyPredicate<T>): PredicateNode<T> {
  return predicate[PREDICATE];
}

function assertComparisonValue(field: string, operator: string, value: unknown): void {
  if (value === null || value === undefined) {
    throw new QueryError(Errors.WHERE.INVALID_COMPARISON(field, operator), {
      code: "INVALID_WHERE",
    });
  }
}

function assertLikeValue(field: string, value: unknown): asserts value is string {
  if (typeof value !== "string") {
    throw new QueryError(Errors.WHERE.INVALID_LIKE(field), { code: "INVALID_WHERE" });
  }
}

/** `field = value` */
export function eq<T extends Row, K extends keyof T & string>(field: K, value: T[K]): Predicate<T> {
  if (value === null) return createPredicate({ type: "null", field, negated: false });
  assertComparisonValue(field, "=", value);
  return createPredicate({ type: "comparison", field, operator: "=", value });
}

/** `field <> value` */
export function ne<T extends Row, K extends keyof T & string>(field: K, value: T[K]): Predicate<T> {
  if (value === null) return createPredicate({ type: "null", field, negated: true });
  assertComparisonValue(field, "!=", value);
  return createPredicate({ type: "comparison", field, operator: "!=", value });
}

/** `field > value` */
export function gt<T extends Row, K extends keyof T & string>(field: K, value: T[K]): Predicate<T> {
  assertComparisonValue(field, ">", value);
  return createPredicate({ type: "comparison", field, operator: ">", value });
}

/** `field >= value` */
export function gte<T extends Row, K extends keyof T & string>(
  field: K,
  value: T[K]
): Predicate<T> {
  assertComparisonValue(field, ">=", value);
  return createPredicate({ type: "comparison", field, operator: ">=", value });
}

/** `field < value` */
export function lt<T extends Row, K extends keyof T & string>(field: K, value: T[K]): Predicate<T> {
  assertComparisonValue(field, "<", value);
  return createPredicate({ type: "comparison", field, operator: "<", value });
}

/** `field <= value` */
export function lte<T extends Row, K extends keyof T & string>(
  field: K,
  value: T[K]
): Predicate<T> {
  assertComparisonValue(field, "<=", value);
  return createPredicate({ type: "comparison", field, operator: "<=", value });
}

/** `field = ANY(values)` */
export function inArray<T extends Row, K extends keyof T & string>(
  field: K,
  values: readonly T[K][]
): Predicate<T> {
  if (!Array.isArray(values)) {
    throw new QueryError(Errors.WHERE.INVALID_IN(field), { code: "INVALID_WHERE" });
  }
  if (values.length === 0) return createPredicate({ type: "constant", value: false });
  if (values.some((value) => value === null || value === undefined)) {
    throw new QueryError(Errors.WHERE.INVALID_IN_NULL(field), { code: "INVALID_WHERE" });
  }
  return createPredicate({ type: "in", field, values, negated: false });
}

/** `field <> ALL(values)` */
export function notInArray<T extends Row, K extends keyof T & string>(
  field: K,
  values: readonly T[K][]
): Predicate<T> {
  if (!Array.isArray(values)) {
    throw new QueryError(Errors.WHERE.INVALID_IN(field), { code: "INVALID_WHERE" });
  }
  if (values.length === 0) return createPredicate({ type: "constant", value: true });
  if (values.some((value) => value === null || value === undefined)) {
    throw new QueryError(Errors.WHERE.INVALID_IN_NULL(field), { code: "INVALID_WHERE" });
  }
  return createPredicate({ type: "in", field, values, negated: true });
}

function arrayPredicate<T extends Row, K extends keyof T & string>(
  field: K,
  values: readonly unknown[],
  operator: "@>" | "<@" | "&&"
): Predicate<T> {
  if (!Array.isArray(values)) {
    throw new QueryError(Errors.WHERE.INVALID_IN(field), { code: "INVALID_WHERE" });
  }
  return createPredicate({ type: "operator", field, operator, value: values });
}

/** PostgreSQL array containment: `field @> values`. */
export function arrayContains<T extends Row, K extends keyof T & string>(
  field: K,
  values: readonly unknown[]
): Predicate<T> {
  return arrayPredicate(field, values, "@>");
}

/** PostgreSQL array containment: `field <@ values`. */
export function arrayContainedBy<T extends Row, K extends keyof T & string>(
  field: K,
  values: readonly unknown[]
): Predicate<T> {
  return arrayPredicate(field, values, "<@");
}

/** PostgreSQL array overlap: `field && values`. */
export function arrayOverlaps<T extends Row, K extends keyof T & string>(
  field: K,
  values: readonly unknown[]
): Predicate<T> {
  return arrayPredicate(field, values, "&&");
}

function keyPredicate<T extends Row, K extends keyof T & string>(
  field: K,
  value: string | readonly string[],
  operator: "?" | "?|" | "?&"
): Predicate<T> {
  if (
    (typeof value === "string" && value.length === 0) ||
    (Array.isArray(value) && value.length === 0)
  ) {
    throw new QueryError(Errors.WHERE.INVALID_IN(field), { code: "INVALID_WHERE" });
  }
  return createPredicate({ type: "operator", field, operator, value });
}

/** JSONB containment: `field @> value`. */
export function jsonContains<T extends Row, K extends keyof T & string>(
  field: K,
  value: unknown
): Predicate<T> {
  return createPredicate({ type: "operator", field, operator: "@>", value });
}

/** JSONB key existence: `field ? key`. */
export function jsonHasKey<T extends Row, K extends keyof T & string>(
  field: K,
  key: string
): Predicate<T> {
  return keyPredicate(field, key, "?");
}

/** JSONB any-key existence: `field ?| keys`. */
export function jsonHasAnyKey<T extends Row, K extends keyof T & string>(
  field: K,
  keys: readonly string[]
): Predicate<T> {
  return keyPredicate(field, keys, "?|");
}

/** JSONB all-keys existence: `field ?& keys`. */
export function jsonHasAllKeys<T extends Row, K extends keyof T & string>(
  field: K,
  keys: readonly string[]
): Predicate<T> {
  return keyPredicate(field, keys, "?&");
}

/** `field IS NULL` */
export function isNull<T extends Row, K extends keyof T & string>(field: K): Predicate<T> {
  return createPredicate({ type: "null", field, negated: false });
}

/** `field IS NOT NULL` */
export function isNotNull<T extends Row, K extends keyof T & string>(field: K): Predicate<T> {
  return createPredicate({ type: "null", field, negated: true });
}

/** `field IS TRUE`; NULL does not match. */
export function isTrue<T extends Row, K extends keyof T & string>(field: K): Predicate<T> {
  return createPredicate({ type: "boolean", field, value: true });
}

/** `field IS FALSE`; NULL does not match. */
export function isFalse<T extends Row, K extends keyof T & string>(field: K): Predicate<T> {
  return createPredicate({ type: "boolean", field, value: false });
}

/**
 * SQL `LIKE`, with wildcards in `value` interpreted as patterns. For literal
 * matching use `contains`, `startsWith` or `endsWith`, which escape wildcards.
 */
export function like<T extends Row, K extends keyof T & string>(
  field: K,
  value: string
): Predicate<T> {
  assertLikeValue(field, value);
  return createPredicate({ type: "like", field, operator: "LIKE", value });
}

/** Case-insensitive SQL `ILIKE`. */
export function ilike<T extends Row, K extends keyof T & string>(
  field: K,
  value: string
): Predicate<T> {
  assertLikeValue(field, value);
  return createPredicate({ type: "like", field, operator: "ILIKE", value });
}

/** Literal containment (`%value%`), wildcard characters are escaped. */
export function contains<T extends Row, K extends keyof T & string>(
  field: K,
  value: string
): Predicate<T> {
  assertLikeValue(field, value);
  return createPredicate({ type: "stringPattern", field, pattern: "contains", value });
}

/** Literal prefix match (`value%`), wildcard characters are escaped. */
export function startsWith<T extends Row, K extends keyof T & string>(
  field: K,
  value: string
): Predicate<T> {
  assertLikeValue(field, value);
  return createPredicate({ type: "stringPattern", field, pattern: "startsWith", value });
}

/** Literal suffix match (`%value`), wildcard characters are escaped. */
export function endsWith<T extends Row, K extends keyof T & string>(
  field: K,
  value: string
): Predicate<T> {
  assertLikeValue(field, value);
  return createPredicate({ type: "stringPattern", field, pattern: "endsWith", value });
}

/** Case-insensitive literal containment; wildcard characters are escaped. */
export function icontains<T extends Row, K extends keyof T & string>(
  field: K,
  value: string
): Predicate<T> {
  assertLikeValue(field, value);
  return createPredicate({
    type: "stringPattern",
    field,
    pattern: "contains",
    value,
    caseInsensitive: true,
  });
}

/** `field BETWEEN low AND high` */
export function between<T extends Row, K extends keyof T & string>(
  field: K,
  low: T[K],
  high: T[K]
): Predicate<T> {
  assertComparisonValue(field, "BETWEEN", low);
  assertComparisonValue(field, "BETWEEN", high);
  return createPredicate({ type: "between", field, low, high, negated: false });
}

/** `field NOT BETWEEN low AND high` */
export function notBetween<T extends Row, K extends keyof T & string>(
  field: K,
  low: T[K],
  high: T[K]
): Predicate<T> {
  assertComparisonValue(field, "NOT BETWEEN", low);
  assertComparisonValue(field, "NOT BETWEEN", high);
  return createPredicate({ type: "between", field, low, high, negated: true });
}

function combineTwoScopes<T extends Row>(
  left: AnyPredicate<T>,
  right: AnyPredicate<T>
): ReturnType<typeof currentScope> {
  let scope = currentScope();
  const leftScope = trackedScope(left);
  if (leftScope) {
    if (scope && scope !== leftScope) {
      throw new QueryError(Errors.WHERE.SCOPE_MISMATCH, { code: "INVALID_WHERE" });
    }
    scope = leftScope;
  }
  const rightScope = trackedScope(right);
  if (rightScope) {
    if (scope && scope !== rightScope) {
      throw new QueryError(Errors.WHERE.SCOPE_MISMATCH, { code: "INVALID_WHERE" });
    }
    scope = rightScope;
  }
  return scope;
}

function andTwo<T extends Row>(left: AnyPredicate<T>, right: AnyPredicate<T>): AndPredicate<T> {
  const scope = combineTwoScopes(left, right);
  const leftColumn = isColumnLike(left);
  const rightColumn = isColumnLike(right);
  const leftPredicate = leftColumn ? (left.toPredicate() as Predicate<T>) : left;
  const rightPredicate = rightColumn ? (right.toPredicate() as Predicate<T>) : right;

  if (leftColumn) markTrackedConsumed(left);
  if (rightColumn) markTrackedConsumed(right);
  markTrackedConsumed(leftPredicate);
  markTrackedConsumed(rightPredicate);
  const trusted = isPredicateTrusted(leftPredicate) && isPredicateTrusted(rightPredicate);

  return createPredicate(
    { type: "and", predicates: [leftPredicate, rightPredicate] },
    scope,
    trusted,
    "and"
  );
}

function orTwo<T extends Row>(left: AnyPredicate<T>, right: AnyPredicate<T>): OrPredicate<T> {
  const scope = combineTwoScopes(left, right);
  const leftColumn = isColumnLike(left);
  const rightColumn = isColumnLike(right);
  const leftPredicate = leftColumn ? (left.toPredicate() as Predicate<T>) : left;
  const rightPredicate = rightColumn ? (right.toPredicate() as Predicate<T>) : right;

  if (leftColumn) markTrackedConsumed(left);
  if (rightColumn) markTrackedConsumed(right);
  markTrackedConsumed(leftPredicate);
  markTrackedConsumed(rightPredicate);
  const trusted = isPredicateTrusted(leftPredicate) && isPredicateTrusted(rightPredicate);

  return createPredicate(
    { type: "or", predicates: [leftPredicate, rightPredicate] },
    scope,
    trusted,
    "or"
  );
}

/** Combine predicates with `AND`. With no operands this is the constant true. */
export function andPredicates<T extends Row>(...values: AnyPredicate<T>[]): AndPredicate<T> {
  const scope = mergeTrackedScopes(values);
  const predicates = values.map((value) => normalizePredicate(value));

  for (const value of values) markTrackedConsumed(value);
  for (const predicate of predicates) markTrackedConsumed(predicate);

  if (predicates.length === 0) {
    return createPredicate(
      { type: "constant", value: true },
      scope,
      true,
      "and"
    ) as AndPredicate<T>;
  }
  const trusted = predicates.every(isPredicateTrusted);

  return createPredicate({ type: "and", predicates }, scope, trusted, "and") as AndPredicate<T>;
}

/** Combine predicates with `OR`. With no operands this is the constant false. */
export function orPredicates<T extends Row>(...values: AnyPredicate<T>[]): OrPredicate<T> {
  const scope = mergeTrackedScopes(values);
  const predicates = values.map((value) => normalizePredicate(value));

  for (const value of values) markTrackedConsumed(value);
  for (const predicate of predicates) markTrackedConsumed(predicate);

  if (predicates.length === 0) {
    return createPredicate({ type: "constant", value: false }, scope, true, "or") as OrPredicate<T>;
  }
  const trusted = predicates.every(isPredicateTrusted);

  return createPredicate({ type: "or", predicates }, scope, trusted, "or") as OrPredicate<T>;
}

/** Negate a predicate with `NOT`. */
export function notPredicates<T extends Row>(value: AnyPredicate<T>): Predicate<T> {
  const scope = mergeTrackedScopes([value]);
  const predicate = normalizePredicate(value);
  markTrackedConsumed(value);
  markTrackedConsumed(predicate);
  return createPredicate({ type: "not", predicate }, scope, isPredicateTrusted(predicate));
}

/** Combine predicates with `AND`. */
export function and<T extends Row>(...predicates: AnyPredicate<T>[]): AndPredicate<T>;
/** Combine join expressions with `AND`. */
export function and(...expressions: JoinExpr[]): JoinExpr;
/** Reject mixed row/join operands with a named type error. */
export function and(
  ...invalid: readonly MixedPredicateError<"group row predicates and join expressions separately">[]
): never;
export function and(...values: readonly unknown[]): AndPredicate<Row> | JoinExpr {
  const joinCount = values.filter(isJoinExpr).length;
  if (joinCount > 0 && joinCount !== values.length) {
    throw new QueryError(
      "and() cannot mix row predicates and join expressions; group each kind separately",
      { code: "INVALID_WHERE" }
    );
  }
  if (joinCount === values.length && values.length > 0) {
    return (values as JoinExpr[]).reduce((left, right) => left.and(right));
  }
  return andPredicates(...(values as AnyPredicate<Row>[]));
}

/** Combine predicates with `OR`. */
export function or<T extends Row>(...predicates: AnyPredicate<T>[]): OrPredicate<T>;
/** Combine join expressions with `OR`. */
export function or(...expressions: JoinExpr[]): JoinExpr;
/** Reject mixed row/join operands with a named type error. */
export function or(
  ...invalid: readonly MixedPredicateError<"group row predicates and join expressions separately">[]
): never;
export function or(...values: readonly unknown[]): OrPredicate<Row> | JoinExpr {
  const joinCount = values.filter(isJoinExpr).length;
  if (joinCount > 0 && joinCount !== values.length) {
    throw new QueryError(
      "or() cannot mix row predicates and join expressions; group each kind separately",
      { code: "INVALID_WHERE" }
    );
  }
  if (joinCount === values.length && values.length > 0) {
    return (values as JoinExpr[]).reduce((left, right) => left.or(right));
  }
  return orPredicates(...(values as AnyPredicate<Row>[]));
}

/** Negate a predicate with `NOT`. */
export function not<T extends Row>(predicate: AnyPredicate<T>): Predicate<T> {
  return notPredicates(predicate);
}

/**
 * Wrap a raw postgres.js fragment as a predicate. Prefer the typed helpers;
 * this is an escape hatch, so identifiers and values are your responsibility.
 */
export function rawPredicate<T extends Row>(fragment: SqlFragment): Predicate<T> {
  return createPredicate({ type: "raw", fragment });
}

/** @internal Raw predicate used to assemble SQL without entering the guard scope. */
export function rawPredicateUntracked<T extends Row>(fragment: SqlFragment): Predicate<T> {
  return new PredicateImpl({ type: "raw", fragment });
}
