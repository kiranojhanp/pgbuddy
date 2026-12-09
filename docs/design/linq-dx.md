# PgBuddy LINQ-Style API: Implementation Plan (Revised)

Status: implemented through Phase 5 · 9 December 2026 · second review applied

## Update for review — feedback applied

Everything from the syntax review is implemented and green. This section is the
handoff summary; the canonical syntax below is what shipped.

| # | Feedback | Status | Implementation note |
| --- | --- | --- | --- |
| 1 | One destructured join scope | Done | Join callbacks receive `{ baseName, joinedName }`. Table names are default aliases. Key-selector joins and the third `sql` callback argument were removed. |
| 2 | Remove the `and`/`or` precedence trap | Done | `.and()` returns `AndPredicate` with no `.or`; `.or()` returns `OrPredicate` with no `.and`. Mixed chains and mixed row/join calls are a runtime `QueryError`. Use `or(a.and(b), c)`. |
| 3 | `isTrue()` / `isFalse()` | Done | Added to typed columns and join columns. `.eq(true)` still works. |
| 4 | One existence vocabulary | Done | Relations use `any` / `none` / `all`; `some` / `every` remain deprecated aliases. `all` uses `IS NOT TRUE`, so NULL fails. |
| 5 | Direction on the column | Done | `.asc()`, `.desc()`, `.nullsFirst()`, `.nullsLast()`; `orderBy` accepts arrays. Old method names remain compatibility aliases. |
| 6 | Define aggregates once | Done | `select(...).having(...).orderBy(...)` is the canonical form. The pre-select form is deprecated. The builder inlines aggregate expressions into `HAVING`, and `g.key` was kept. |
| 7 | Optional filter helper | Done | `whereIf(value, (row, v) => predicate)` skips only `undefined`; `0` and `""` apply. |
| 8 | One canonical form | Partial | Clause order is documented separately for grouped and ungrouped queries. The ESLint preset ships with the README; the codemod does not. |

### Follow-up fixes in this pass

| Item | Change |
| --- | --- |
| Clause order | The canonical order is now stated separately: ungrouped `join → where → orderBy → select → terminal`; grouped `join → where → groupBy → select → having → orderBy → terminal`. |
| Pre-select grouping | `groupBy(...).having(...)` and `groupBy(...).orderBy(...)` still run but are marked deprecated. The canonical form selects first, then filters and orders projected names. |
| `andJoin` | `and()` / `or()` now have join-expression overloads, so joins use the same vocabulary as predicates. `andJoin` / `orJoin` remain as deprecated aliases. |
| Stale design text | Locked semantics, Phase 1, the test matrix, Phase 4, and Phase 5 were updated to the shipped syntax. |
| `sum` result type | The `string \| bigint` union was removed. `sum()` returns `string`; `sumInt()` returns `bigint` and validates the integer schema before querying. |
| Brand tests | Added coverage for one schema on two table names, type-only branding, and the missing-`.as()` diagnostic. |
| `sumInt` guard | Float columns are rejected while the query is built, before any database call. Runtime tests assert no query was sent. |
| Nullability | Grouped `sumInt()` is `bigint` for non-null columns and `bigint \| null` for nullable ones. Whole-table `sumInt` is always `bigint \| null`. |
| Join scope guard | Join ON and joined `where` callbacks now use the same unused-operand scope guard as row predicates. |
| Mixed call errors | Mixed operands now produce `MixedPredicateError<"group row predicates and join expressions separately">`, plus a runtime throw. The fixture test asserts the brand name. |
| Whole-table aggregates | `aggregate((a) => ({ ... }))` is the canonical form. The old options-object form is deprecated. |
| README + preset | The README now leads with a cheat sheet, migration table, and the ESLint preset. |

### Answers to the remaining review questions

- **Q2, joined `select`:** returns a flat projection. Nesting is only the default
  `findMany()` shape when no `select` is used.
- **Q5, `count()`:** returns `number`, but the SQL now casts to `int8` and the
  decoder throws above `Number.MAX_SAFE_INTEGER`. `countBig()` is the opt-in.
  `countDistinct()` uses the same guard.
- **Q6, `sum`:** `sum()` returns `string` for every number column. `sumInt()`
  returns `bigint` and is only valid for integer or bigint schemas; it validates
  the schema while the query is built, before any round trip. Grouped `sumInt()`
  follows the selected column's nullability; whole-table `sumInt` is always
  `bigint | null`. `sum(numeric)` and `avg` stay `string`; `min` / `max` keep the
  selected column type. A `sum(int)` can overflow PostgreSQL's `bigint` on
  extremely large tables and raise a database error.

### Caveats to re-review

- `sumInt()` is type-available on every numeric column and rejects non-integer
  schemas while building the query, before any database call. Making it
  type-unavailable on floats would require integer metadata that Zod’s output
  type does not expose.
- The type-level self-join guard covers the first join. Chained self-joins are
  guarded at runtime only, which is acceptable because the error fires on the
  offending builder line.
- Join alias inference uses a type-only table-name brand on the schema
  (`NamedZodSchema` / `TableNameOf`). Tests cover two table names with one
  schema and confirm no symbol keys leak into row types. The missing-`.as()`
  diagnostic is `Property 'users' does not exist on type
  'JoinAliasError<"Join alias collides with the base table name; call .as()
  for self-joins">'.
- Adapter-table grouping is still missing.
- The codemod for deprecated forms is still missing; the ESLint preset ships.
- `bigint` does not survive `JSON.stringify`; this is documented.

### Verification

- `bun run lint` — passes
- `bun run test:types` — passes
- `bun test` — 313 pass, 0 fail
- `bun run build` — passes

### Files touched

- `src/predicates.ts`, `src/linq/columns.ts`, `src/linq/types.ts`,
  `src/linq/row-proxy.ts` — predicate chains, booleans, sort terms, `whereIf`
- `src/linq/join.ts`, `src/zod-table.ts`, `src/client.ts` — join scopes,
  table-name branding, joined operations
- `src/linq/group.ts`, `src/zod-table.ts` — select-first grouping, counts,
  `sum()` / `sumInt()`
- `src/adapter.ts` — `whereIf` and sort-term parity
- `src/types.ts`, `src/table.ts` — whole-table `sumInt` with `bigint | null`
- `tests/integration/linq-where.test.ts`, `tests/types/linq-where.types.ts` —
  runtime and type coverage
- `tests/integration/linq-type-errors.test.ts`, `tests/fixtures/mixed-and.ts` —
  mixed row/join overload diagnostic

## Current implemented syntax

This is the canonical syntax that exists in the code today. The review feedback below has been applied.

### Filters

```ts
users.where((u) => u.status.eq("active").and(u.age.gte(18)));
users.where((u) => u.name.contains("ada").or(u.email.startsWith("ada@")));
users.where((u) => u.deleted_at.isNull());
users.where((u) => u.id.in(ids));
users.where((u) => u.active.isTrue());
users.where((u) => u.active.isFalse());
```

Column methods: `eq`, `ne`, `in`, `notIn`, `isNull`, `isNotNull`, `isTrue`, `isFalse`, `gt`, `gte`, `lt`, `lte`, `between`, `notBetween`, `like`, `ilike`, `contains`, `icontains`, `startsWith`, `endsWith`, array operators, and JSONB operators.

Predicates are same-direction chains:

```ts
a.and(b).and(c);        // ok
a.or(b).or(c);          // ok
or(a.and(b), c);        // explicit grouping
a.and(b).or(c);         // type error and runtime throw
```

For readable multi-condition filters, repeat `where()`; repeated clauses already AND together:

```ts
users
  .where((u) => u.status.eq("active"))
  .where((u) => u.age.gte(18))
  .where((u) => or(u.name.icontains(q), u.email.icontains(q)));
```

Optional filters use `whereIf`. It skips only `undefined`, so `0` and `""` still apply, and the callback receives the narrowed value:

```ts
users
  .whereIf(search, (u, value) => u.name.icontains(value))
  .whereIf(minAge, (u, value) => u.age.gte(value));
```

### Sorting and projection

Direction lives on the column, so multi-key sorts read in one place:

```ts
users
  .orderBy((u) => [u.status, u.created_at.desc(), u.last_login.nullsLast()])
  .select((u) => ({ id: u.id, signedUp: u.created_at }))
  .findMany();
```

`orderByDescending`, `thenBy`, and `thenByDescending` remain as compatibility aliases.

### Existence and relations

Existence uses one vocabulary: `any` / `none` / `all`.

```ts
await users.any((u) => u.status.eq("active"));

users.where((u) => u.posts.any((p) => p.published.isTrue()));
users.where((u) => u.posts.none((p) => p.flagged.isTrue()));
users.where((u) => u.posts.all((p) => p.published.isTrue()));
```

`all` is true when there are no related rows; SQL null does not satisfy the predicate. `some` and `every` remain as deprecated aliases for `any` and `all`.

### Joins

Every join callback takes one destructured scope object. Table names are the default aliases.

```ts
users.innerJoin(posts, ({ users, posts }) => users.id.eq(posts.user_id));
users.leftJoin(posts, ({ users, posts }) => users.id.eq(posts.user_id));
users.rightJoin(posts, ({ users, posts }) => users.id.eq(posts.user_id));
users.fullJoin(posts, ({ users, posts }) => users.id.eq(posts.user_id));
```

Self-joins and duplicate table names require `.as()`:

```ts
users.leftJoin(users.as("manager"), ({ users, manager }) =>
  users.managerId.eq(manager.id),
);
```

Omitting `.as()` for a self-join is a type error and a runtime error. Compound conditions use the same variadic `and` / `or` vocabulary as predicates (`andJoin` / `orJoin` remain as deprecated aliases):

```ts
users.innerJoin(posts, ({ users, posts }) =>
  and(users.id.eq(posts.user_id), posts.published.isTrue()),
);
```

Raw join conditions use the standalone `joinSql` tag; column handles render as alias-qualified identifiers and other values stay bound parameters:

```ts
users.innerJoin(posts, ({ users, posts }) =>
  joinSql`${users.id} = ${posts.user_id} AND ${posts.published} = ${true}`,
);
```

Joined-scope operations use the same scope object:

```ts
users
  .innerJoin(posts, ({ users, posts }) => users.id.eq(posts.user_id))
  .where(({ posts }) => posts.published.isTrue())
  .orderBy(({ users, posts }) => [users.status, posts.id.desc()])
  .select(({ users, posts }) => ({ userId: users.id, postId: posts.id }))
  .findMany();
```

Chained joins extend the same scope by alias. `select` returns a flat projection; `findMany()` without `select` returns the nested join shape.

The key-selector overload (`(u) => u.id`, `(p) => p.user_id`) has been removed; the predicate form is the single join spelling.

### Grouping

Select once, then filter and order the projected names. The builder inlines aggregate expressions into `HAVING`, because PostgreSQL does not allow output aliases there.

```ts
orders
  .groupBy((o) => o.status)
  .select((g) => ({
    status: g.key,
    orders: g.count(),
    revenue: g.sum((o) => o.total),
  }))
  .having((r) => r.revenue.gt(1000))
  .orderBy((r) => [r.revenue.desc(), r.status.asc()])
  .findMany();
```

Composite keys:

```ts
orders
  .groupBy((o) => ({ status: o.status, region: o.region }))
  .select((g) => ({
    status: g.key.status,
    region: g.key.region,
    count: g.count(),
  }));
```

The pre-select form (`groupBy(...).having(...)` or `.orderBy(...)` with the `g` proxy) still runs but is deprecated. `g.key` remains the group-key marker.

Aggregates: `count`, `countBig`, `countDistinct`, `sum`, `sumInt`, `avg`, `min`, `max`.

| Aggregate | Result type |
| --- | --- |
| `count()` | `number`, cast to `int8` and rejected above `Number.MAX_SAFE_INTEGER` |
| `countBig()` | `bigint` |
| `countDistinct()` | `number`, same safe-integer check |
| `sum()` | `string` for every number column |
| `sumInt()` | `bigint`; integer / bigint schemas only, validated while building the query |
| `sumInt()` (nullable column) | `bigint \| null` when grouped |
| `sumInt()` (whole table) | always `bigint \| null`, because `SUM` over zero rows is `NULL` |
| `avg()` | `string` |
| `min()` / `max()` | selected column type |

`bigint` does not survive `JSON.stringify`; convert explicitly when serializing.

### Whole-table aggregates

Use the same projection shape as grouped queries:

```ts
const stats = await users.aggregate((a) => ({
  count: a.count(),
  totalAge: a.sumInt((u) => u.age),
  averageAge: a.avg((u) => u.age),
}));
// count: number
// totalAge: bigint | null
// averageAge: string | null
```

All column aggregates are nullable over zero rows; counts are not. The old
`aggregate({ count: true, sumInt: [...] })` options-object form is deprecated.

### Deprecated builder forms

These still work but are marked deprecated:

- `where(object)` / `where(WhereCondition[])`
- `orderBy(SortSpec[])`
- `select(field[])`
- `groupBy(columns[])`
- `aggregate(optionsObject)`
- `whereRelated` / `whereMissing` / `whereEvery`
- string/schema join overloads
- relation `some` / `every`
- pre-select grouped `having()` / `orderBy()`
- `andJoin` / `orJoin`

### Canonical clause order

Ungrouped queries sort by source columns before projecting:

`join → where → orderBy → select → terminal`

Grouped queries select first, then filter and order projected names:

`join → where → groupBy → select → having → orderBy → terminal`

The split is intentional: ungrouped sorting usually refers to source columns that
may not be projected, while grouped `having` / `orderBy` refer to projected names.

Callback naming convention: `u` is a source row, `g` is a group proxy, and `r` is
a projected result. The parameter name tells you which shape `orderBy` receives.

Object equality stays only for pure-equality `AND` filters, where it is the shortest form.

### Server-table extension impact

The extension plan does not change, but two implementation details do:

- The operator matrix must include arity. `isNull`, `isTrue`, and `isFalse` take no value; the rest take one or two.
- The compile function must use the variadic `and()` / `or()` helpers, not `.and()` chains, because the chains are now direction-locked.

The core addition remains the column metadata export. That metadata must report
arity per operator, nullability, and the integer vs numeric vs bigint distinction
so generated `sumInt()` support matches the runtime schema check.

### Known gaps

- Adapter-table grouping is not implemented yet.
- Advanced guides still contain some builder-era examples.
- A codemod for deprecated forms is not shipped; the ESLint preset is.
- Chained self-joins are guarded at runtime; the type-level guard currently covers the first join.

### Resolved review decisions

1. Join callbacks use one destructured scope object; positional arguments and the third `sql` callback argument are gone.
2. Joined `select` returns a flat projection; nesting is only the default `findMany()` shape.
3. `g.key` is the group key marker.
4. `having()` and `orderBy()` accept the projected result after `select()`; the pre-select form is deprecated.
5. `count()` returns `number` with an `int8` safe-integer guard; `countBig()` is the opt-in.
6. `sum()` returns `string`; `sumInt()` returns `bigint` for integer schemas. `avg` stays `string`.
7. `joinSql` is a standalone tag, not a callback argument.

## Changes from the previous draft

This revision keeps every earlier decision and tightens the places where the first draft had gaps or conflicts.

| Area | Change | Why |
| --- | --- | --- |
| Misuse guard | Track column references as well as predicates. Boolean auto-predicates on access are removed. | Auto-predicates conflicted with `u.active.eq(false)`, `.not()` and `.and()`, and relied on runtime boolean detection, which left adapter tables and wrapped Zod fields unguarded. |
| LIKE escaping | Escape the backslash as well as `%` and `_`, and emit an explicit `ESCAPE` clause. | PostgreSQL treats the backslash as the default `LIKE` escape character, so an unescaped backslash in user input changes the pattern. |
| `in` / `notIn` | List elements are typed non-null, and null elements throw at runtime. | `x NOT IN (1, NULL)` matches no rows, and `x IN (1, NULL)` never matches null rows. |
| Scope rules | Predicates built outside any lambda are external and allowed. Free helpers created inside a lambda register with its scope. Predicates from another finished lambda throw. | Module-level filters must stay legal, and `eq(...) && u.age.gte(1)` must not be a hole. |
| Reusable filters | Export the `RowProxy` and `Predicate` types, and document and test named filter functions. | This is LINQ's reusable-expression pattern. |
| Dynamic lists | Variadic `and` / `or` with defined empty cases. | Arbitrary lists of conditions without `reduce`. |

## Decision

PgBuddy will use a **TypeScript-only, method-based LINQ layer**. There will be no runtime source parsing, no OXC/WASM dependency, and no new runtime dependency. The arrow function receives a typed row proxy, and predicates are built from methods on column objects.

The canonical filter syntax becomes:

```ts
users.where((u) => u.status.eq("active").and(u.age.gte(18)));
```

Plain object equality remains for the simple case:

```ts
users.where({ status: "active" });
```

The existing predicate helpers (`eq`, `or`, `ilike`, and so on) remain as an escape hatch for unusual trees and for dynamic lists. The `{ field, operator, value }` array form stays for compatibility but leaves the main documentation path.

## Locked semantics

- `eq(null)` compiles to `IS NULL`. `ne(null)` compiles to `IS NOT NULL`. `isNull()` / `isNotNull()` are the recommended spellings.
- `in([])` compiles to a false condition, and `notIn([])` compiles to a true condition.
- `in` / `notIn` reject null elements. The element type excludes null, and a null that slips through at runtime throws a `QueryError` that points to `.or(u.x.isNull())` (or `.and(u.x.isNotNull())` for `notIn`).
- `contains`, `startsWith` and `endsWith` escape `%`, `_` and the backslash itself, and the generated SQL carries an explicit `ESCAPE` clause so it does not depend on server defaults. `like` and `ilike` take the pattern as written.
- `icontains` is added for case-insensitive substring search, with the same escaping.
- `every` / `all` means "no row where the predicate is not true" and compiles with `IS NOT TRUE`, so `NULL` fails.
- `.and()` chains only AND, and `.or()` chains only OR. Mixed chains are rejected at the type level and throw at runtime; group explicitly with `or(a.and(b), c)`.
- The exported `and(...)` and `or(...)` helpers are variadic. `and()` with no operands is the constant true and `or()` with no operands is the constant false, using the same constant node as empty `in` / `notIn`.
- `columnMap` applies automatically because predicates ultimately use the existing field-name lowering path.
- Boolean columns are not bare predicates. Use `.isTrue()` / `.isFalse()` as the documented spelling; `.eq(true)` / `.eq(false)` and `.not()` remain available. A bare column returned from a lambda throws, which also closes the `u.active || ...` hole.
- Zod tables and adapter tables share the same predicate surface. Adapter tables cannot infer boolean or nullable metadata at runtime, so they always use the explicit boolean methods.
- No source parsing. No `Function.prototype.toString()` tricks. No build step.

## Phase 1: Predicate lambdas

Implemented.

### Public API

```ts
const rows = await users
  .where((u) => u.status.eq("active").and(u.age.gte(18)))
  .findMany();
```

```ts
users.where((u) => u.active.isTrue());
users.where((u) => u.active.isFalse());
users.where((u) => u.active.isTrue().and(u.age.gte(18)));
users.where((u) => u.deleted_at.isNull());
users.where((u) => u.name.contains("ada").or(u.email.startsWith("ada@")));
users.where((u) => u.name.icontains("ADA"));
users.where((u) => u.status.eq("banned").not());
users.where((u) => u.id.in(ids));
users.where((u) => u.created_at.between(from, to));
```

Repeated `where()` calls still combine with `AND`.

#### Reusable named filters

`RowProxy<T>` and `Predicate<T>` are exported, so a filter can be written once and used anywhere, like a reusable expression in LINQ:

```ts
const isAdult = (u: RowProxy<User>) => u.age.gte(18);

users.where(isAdult);
users.where((u) => isAdult(u).and(u.active.eq(true)));
```

Both calls run inside a single lambda scope, so the guard is satisfied.

#### Dynamic lists

Use the variadic helpers:

```ts
import { or } from "pgbuddy";

users.where((u) => or(...terms.map((t) => u.name.icontains(t))));
```

An empty `terms` list gives `or()`, which is the constant false and returns no rows. `and()` with an empty list is the constant true and returns all rows. The docs state this explicitly.

### Column method matrix

| Column type | Methods |
| --- | --- |
| Any | `eq`, `ne`, `in`, `notIn` |
| Nullable | `isNull`, `isNotNull` |
| Number, bigint, Date | `gt`, `gte`, `lt`, `lte`, `between`, `notBetween` |
| String | `like`, `ilike`, `contains`, `icontains`, `startsWith`, `endsWith` plus ordered methods |
| Boolean | `eq`, `ne`, `not`, `and`, `or`; never a bare predicate |
| Array | `arrayContains`, `arrayContainedBy`, `arrayOverlaps` |
| JSONB | `jsonContains`, `jsonHasKey`, `jsonHasAnyKey`, `jsonHasAllKeys` |
| Any predicate | `and`, `or`, `not` |

### Type model

```ts
type RowProxy<T> = {
  [K in keyof T]-?: ColumnFor<NonNullable<T[K]>, null extends T[K] ? true : false>;
};

type ColumnFor<V, IsNullable extends boolean> =
  V extends Date ? OrderedColumn<Date, IsNullable> :
  V extends string ? TextColumn<IsNullable> :
  V extends number | bigint ? OrderedColumn<V, IsNullable> :
  [V] extends [boolean]
    ? IsNullable extends true
      ? Column<boolean, true>
      : BoolColumn
    : V extends readonly (infer E)[]
      ? Column<V, IsNullable> & ArrayColumn<E>
      : V extends Record<string, unknown>
        ? Column<V, IsNullable> & JsonColumn
        : Column<V, IsNullable>;
```

`V` is always the non-null value type, so list arguments cannot contain null. `eq` and `ne` accept null only when the column is nullable. (The `T` parameter on `Predicate` is omitted below for brevity.)

```ts
interface Column<V, N extends boolean = false> {
  eq(value: N extends true ? V | null : V): Predicate;
  ne(value: N extends true ? V | null : V): Predicate;
  in(values: readonly V[]): Predicate;
  notIn(values: readonly V[]): Predicate;
}
```

`BoolColumn` is a `Column<boolean>` with `isTrue`, `isFalse`, `and`, `or`, and `not` methods. It is deliberately not a `Predicate`, so returning a bare boolean column is a type error.

Predicates gain direction-locked chains:

```ts
interface Predicate<T extends Row> {
  and(other: AnyPredicate<T>): AndPredicate<T>;
  or(other: AnyPredicate<T>): OrPredicate<T>;
  not(): Predicate<T>;
}

interface AndPredicate<T extends Row> {
  and(other: AnyPredicate<T>): AndPredicate<T>;
  not(): Predicate<T>;
}

interface OrPredicate<T extends Row> {
  or(other: AnyPredicate<T>): OrPredicate<T>;
  not(): Predicate<T>;
}
```

### Runtime design

- `src/linq/columns.ts` creates a fresh lightweight column handle for each property access, using cached schema field metadata.
- `src/linq/row-proxy.ts` returns a Proxy with string keys validated against the schema shape. Symbol keys, `then` and `toJSON` return `undefined`. Unknown string keys throw. Every string-key access creates a handle and registers it as a pending reference in the active scope.
- `src/linq/predicate-scope.ts` owns a `WeakMap` over both predicates and column handles, holding `{ scope, consumed }` for each. The exact rules are in the next section.
- Boolean columns do not register an automatic `= true` predicate on access. They are columns, not predicates. `.isTrue()`, `.isFalse()`, `.eq(true)`, `.eq(false)`, `.not()`, `.and()` and `.or()` turn them into predicates. A bare column returned from the lambda is rejected.
- `where` accepts a function or the existing `WhereInput`. A function branch evaluates the lambda inside a scope and passes the resulting predicate to `Table.where`.
- `src/predicates.ts` adds a constant node for empty `in` / `notIn` and empty `and()` / `or()`, allows null for `eq` / `ne`, rejects null list elements, makes `and` / `or` variadic, adds `LIKE` escaping (backslash, `%`, `_`) with an explicit `ESCAPE` clause, and attaches the fluent methods to every predicate.
- Predicates created through typed column handles are marked trusted. Validation still walks the final tree, but trusted column predicates skip redundant Zod value parsing; free predicate helpers created inside the same lambda remain fully validated.
- The SQL builder omits the outer `AND` / `OR` parentheses for a single top-level predicate, so the LINQ and builder paths generate identical SQL text.
- `src/utils/sql-builder.ts` renders the new constant node, the `ESCAPE` clause and the existing null node.
- `src/zod-table.ts` and `src/adapter.ts` add the function overloads. `ZodProjectedQuery` delegates. Join and group query types are later phases.

### The misuse guard

JavaScript will accept `&&`, `||` and `!` on objects without complaint, and `u.age.gte(18) && u.active` silently keeps only the right-hand side. The guard makes these mistakes throw on the line that built the query.

1. A lambda opens a scope. Each property access on the row proxy registers a pending reference. Each predicate created while the scope is active, whether by a column method or by a free helper such as `eq(...)`, registers as unconsumed.
2. Calling any method on a handle consumes it. Passing a handle as an argument to a column method (column-to-column comparison in Phase 4) also consumes it. `.and`, `.or`, `.not` and the `and` / `or` / `not` helpers consume their operands.
3. A bare column returned from the lambda throws with a message pointing to `.isTrue()` / `.eq(true)`. Boolean handles are converted to predicates only through `.isTrue()`, `.isFalse()`, `.eq(...)`, `.not()`, `.and()`, `.or()`, or a free helper.
4. When the lambda returns, exactly one unconsumed item may remain, and it must be the returned predicate. A bare column is never a valid return value.
5. These all throw immediately: a non-predicate return, an async or Promise return, an orphaned predicate, an orphaned column reference (including a stray `u.age;`), and an operand from another finished lambda scope.
6. Predicates created outside any lambda, such as a module-level `const adult = gte("age", 18)`, are external. They are legal operands and are never reported as orphans.
7. Reusing a predicate more than once inside the same scope is legal. Only unconsumed items throw.

How this covers the known mistakes:

- `u.age.gte(18) && u.active`: the `gte` predicate is orphaned, so it throws.
- `u.active && u.age.gte(18)`: the `u.active` reference is never consumed, so it throws.
- `u.active || u.age.gte(18)`: returns a boolean column, so it is rejected as a bare column return.
- `!u.active`: the lambda returns a boolean, so it throws.
- `eq("a", 1) && u.age.gte(1)`: the free helper registered with the scope, so it throws.
- `u.active.eq(false)`, `u.active.not()` and `u.active.and(...)` are fine, because each consumes the reference.

Because the guard tracks references rather than relying on knowing a column is boolean, it works for adapter tables and for Zod fields wrapped in `.default()`, `.pipe()` or `.transform()`.

### Files

New:

- `src/linq/types.ts`
- `src/linq/columns.ts`
- `src/linq/row-proxy.ts`
- `src/linq/predicate-scope.ts`
- `src/linq/zod-fields.ts`
- `src/linq/symbols.ts`

Modified:

- `src/predicates.ts`
- `src/utils/sql-builder.ts`
- `src/zod-table.ts`
- `src/adapter.ts`
- `src/index.ts` (export `RowProxy` and `Predicate`)
- `src/types.ts` if shared aliases are needed

Tests:

- `tests/unit/linq-columns.test.ts`
- `tests/integration/linq-where.test.ts`
- `tests/types/linq-where.types.ts`

### Test matrix

#### Unit and SQL snapshots

- Every column method lowers to the expected SQL and parameters.
- `eq(null)`, `ne(null)`, `in([])`, `notIn([])`.
- `in` and `notIn` with a null element throw a `QueryError`.
- `contains`, `startsWith` and `endsWith` escape `%`, `_` and the backslash. Test inputs `50%`, `a_b` and a string containing a literal backslash, and assert the explicit `ESCAPE` clause. `icontains` uses `ILIKE`.
- `.and`, `.or`, `.not`, nested composition, and explicit grouping via variadic `or(a.and(b), c)`.
- Variadic `and(...)` and `or(...)`, including the zero-operand cases.
- `columnMap` is applied for every method.

#### Integration with PGlite

- Equality, comparison, dates, text, nulls, sets, arrays and JSONB.
- Boolean column with `.isTrue()`, `.isFalse()`, `.eq(true)`, `.ne(true)`, `.not()` and `.and(...)`.
- Repeated `where()` calls still AND.
- A dynamic `or(...terms.map(...))` list, including the empty list.
- Reusable filter function `(u: RowProxy<User>) => ...` used both as `where(isAdult)` and inside a larger lambda.
- A module-level predicate built with free helpers works inside a lambda.
- Unknown column throws a `QueryError`.

#### Guard tests

- `u.age.gte(18) && u.active` throws.
- `u.active && u.age.gte(18)` throws (and a bare boolean return is a type error).
- `u.active || u.age.gte(18)` throws.
- `!u.active` throws.
- A stray `u.age;` reference throws.
- Unused predicate throws.
- Async callback throws.
- `eq(...)` created inside the lambda and combined with `&&` throws.
- Boolean on an adapter table, and a Zod boolean wrapped in `.default()`, `.pipe()` or `.transform()`: `u.flag && x` still throws.
- A bare boolean return (`u => u.flag`) throws.
- Reused predicate in two branches of the same lambda still works.
- A predicate saved from one finished lambda and used in another throws, with a message that suggests a reusable function.
- Nested scopes: `u.posts.some(...)` (Phase 3) has its own scope, and its result is consumed by the outer scope.

#### Type tests

- Correct inference for each column type.
- Wrong operator rejects at compile time: `u.name.gt(5)`, `u.age.contains("x")`, and `isNull()` on a non-nullable column.
- Unknown column rejects.
- `eq(null)` only on nullable columns.
- `in(["a", null])` rejects.
- Bare boolean columns are not assignable to `Predicate`; `.isTrue()` or `.eq(true)` is required.
- Adapter-table booleans are not assignable to `Predicate`.
- A function typed `(u: RowProxy<User>) => Predicate<User>` is accepted by `where`.
- Object equality form still compiles.

### Acceptance criteria

- A filter with no imports and no column-name strings reads naturally.
- A wrong column or wrong operator fails at compile time.
- A predicate misuse fails at the line that built the query, for Zod and adapter tables alike.
- `columnMap` works without extra user work.
- User-supplied search text cannot act as a `LIKE` wildcard or escape character.
- `bun test`, `bun run test:types`, `bun run build` and `bun run lint` pass.
- No new runtime dependencies.

## Phase 2: Selector pipeline

- `orderBy((u) => u.name)`
- `orderBy((u) => [u.status, u.created_at.desc(), u.last_login.nullsLast()])`
- `orderByDescending`, `thenBy`, and `thenByDescending` as compatibility aliases
- `select((u) => ({ id: u.id, email: u.email, signedUp: u.created_at }))`

Selector lambdas run in the same scope machinery. The returned column reference (or an object whose values are column references) is consumed by the return. Any other pending reference or predicate throws, so a stray `u.name;` is caught here too.

The first selector implementation can support simple aliases through the existing projection builder. Renamed aliases need a small projection AST so `signedUp: u.created_at` becomes `"created_at" AS "signedUp"`.

Add `any(predicate?)` as a convenience for `.where(predicate).exists()`.

Keep `select(["id", "email"])` as the validated shorthand.

## Phase 3: Relations and quantifiers

```ts
users.where((u) => u.posts.any((p) => p.published.isTrue()));
users.where((u) => u.posts.none((p) => p.flagged.isTrue()));
users.where((u) => u.posts.all((p) => p.published.isTrue()));
```

Lower `any`, `none` and `all` onto the existing relation `EXISTS` machinery. `all` must use `IS NOT TRUE`, not `NOT (predicate)`, so nullable predicates fail as documented. `some` and `every` remain deprecated aliases.

The inner lambda opens its own scope and receives a row proxy typed from the relation's schema. The predicate it returns becomes an operand consumed by the outer scope. Predicates from the inner scope must not leak into the outer one, and the reverse.

Add the terminal `all(predicate)` with the same null rule.

## Phase 4: Joins (revised)

The join surface takes table objects, not a string plus schema. The table already
knows its name, schema, and mapping.

```ts
users.innerJoin(posts, ({ users, posts }) => users.id.eq(posts.userId));
```

The callback receives one destructured scope object. The key-selector form was
removed during review: two lambdas cost more to read than one predicate.

### Aliases and self-joins

`as` returns a join target, not a string:

```ts
const manager = users.as("manager");
users.leftJoin(manager, ({ users, manager }) => users.managerId.eq(manager.id));
```

Join targets keep their schema and alias together. Aliases must not collide with
other aliases or relation names.

### Compound conditions

Use the same `and` / `or` vocabulary as `where`:

```ts
users.innerJoin(posts, ({ users, posts }) =>
  and(users.id.eq(posts.userId), posts.published.isTrue()),
);
users.innerJoin(posts, ({ users, posts }) =>
  users.id.eq(posts.userId).and(posts.published.isTrue()),
);
```

`and()` / `or()` have join-expression overloads, so there is one boolean
vocabulary. `andJoin` / `orJoin` remain deprecated aliases.

### Raw escape hatch

The raw join escape hatch must be alias-aware and parameterized:

```ts
users.innerJoin(posts, ({ users, posts }) =>
  joinSql`${users.id} = ${posts.userId} AND ${posts.deletedAt} IS NULL`,
);
```

Column references interpolate as qualified identifiers; other values become
bound parameters. `joinSql` is a standalone exported tag; it is not a callback
argument.

### Left joins

Inside the ON callback, joined columns are non-null. Only the result scope
becomes nullable:

```ts
leftJoin<A extends string, R>(
  target: Table<A, R>,
  on: (scope: Scope & Record<A, Ref<R>>) => Predicate
): Query<Scope & Record<A, Nullable<R>>>
```

Give nullable columns `isNull`, `isNotNull`, and `coalesce` / `orElse` helpers
so consumers can project a fallback value.

### More than two tables

Positional arguments become unreadable past two joins. Every callback takes one
destructured scope object:

```ts
.where(({ users, posts, comments }) => ...)
```

There is no positional callback form.

### Build order

1. `ColumnRef` carrying `{ alias, column }`, with proxies created per alias.
2. Column-to-column predicate nodes for `eq`, `ne`, `lt`, `gt`, and friends,
   accepting a literal or another `ColumnRef`.
3. Destructured scope object keyed by alias, threaded through join callbacks,
   `where`, `select`, and `orderBy`.
4. `leftJoin` / `rightJoin` / `fullJoin` nullability mapping.
5. Alias-aware `joinSql` tagged-template interpolation.

Keep the raw join-condition form as the escape hatch. A join alias must not
collide with a declared relation name. Mark the old string/schema join overload
deprecated once the table-object form ships.

## Phase 5: Grouping and aggregates (revised)

```ts
orders
  .groupBy((o) => o.status)
  .select((g) => ({
    status: g.key,
    orders: g.count(),
    revenue: g.sum((o) => o.total),
  }))
  .having((r) => r.revenue.gt(1000));
```

### Aggregate surface

Keep the LINQ-friendly selector methods and add the missing ones:

- `g.count()`
- `g.countDistinct((o) => o.userId)`
- `g.sum((o) => o.total)`
- `g.sumInt((o) => o.count)` (integer columns only)
- `g.avg((o) => o.total)`
- `g.min((o) => o.created_at)`
- `g.max((o) => o.created_at)`

Composite keys use objects:

```ts
orders.groupBy((o) => ({ status: o.status, region: o.region }));
// g.key.status, g.key.region
```

`orderBy` must accept aggregate sort terms, and `select()` should come first so
`having()` and `orderBy()` can reference the projected names:

```ts
.select((g) => ({ status: g.key, revenue: g.sum((o) => o.total) }))
.having((r) => r.revenue.gt(1000))
.orderBy((r) => r.revenue.desc())
```

### Aggregate result policy

Locked and implemented:

| Aggregate | PostgreSQL | TypeScript | SQL/typing |
| --- | --- | --- | --- |
| `count()` | bigint string | `number` | cast `::int8`, reject above `MAX_SAFE_INTEGER` |
| `countBig()` | bigint string | `bigint` | opt-in huge-table count |
| `countDistinct()` | bigint string | `number` | cast `::int8`, same safe-integer check |
| `sum()` | bigint / numeric / float | `string` | decoder stringifies every result |
| `sumInt()` | bigint / numeric | `bigint` (or `bigint \| null` for nullable columns) | integer / bigint schemas only; `BigInt()` without `::int8` |
| `avg(...)` | numeric string | `string` | explicit `.toNumber()` opt-in |
| `min` / `max` | same as column | column type | nullable only when the column is |

Grouped aggregates are nullable only when the source column is nullable; groups
are never empty. Whole-table aggregates use `aggregate((a) => ({ ... }))` and are
always nullable except counts.

This phase is implemented. `sum()` returns `string`; `sumInt()` returns `bigint`
and rejects non-integer schemas while building the query. Grouped nullability
follows the source column; whole-table aggregates are always nullable. `avg`
stays `string`. A `sum(int)` can overflow PostgreSQL's `bigint` on extremely
large tables and raise a database error.

## Phase 6: Docs and deprecations

- Lead the README with the lambda form.
- Keep object equality as the simple serializable form.
- Move `{ field, operator, value }` arrays and free predicate helpers to an "advanced" section, noting that variadic `and` / `or` are the way to build dynamic lists.
- Document reusable filters with `RowProxy<T>`.
- Document the guard, null and empty semantics, `LIKE` escaping, same-direction chains, and `columnMap`.
- Add a migration table from the 2.x forms.

## Risks

- **Type-checking cost.** Measure `bun run test:types` on a wide schema before expanding the type model. The `IsNullable` parameter adds a conditional per column, so include it in the measurement.
- **Proxy edge cases.** Handle symbols, `then`, `toJSON`, inspection hooks, inherited keys and descriptor caching explicitly. Allocating a handle per access is cheap, but benchmark it on a query with many columns.
- **Guard false positives.** Reusing a predicate in two branches of one lambda, and using module-level external predicates, must stay legal. Only unconsumed items and other-scope operands should throw.
- **Zod unwrapping.** Deciding whether a field is a non-nullable boolean at runtime must see through `.default()`, `.optional()`, `.nullable()`, `.pipe()`, effects and brands. When in doubt it must refuse the bare-boolean shortcut and point to `.isTrue()` / `.eq(true)`, rather than guess.
- **Adapter tables.** Adapters cannot reliably report boolean or nullable metadata. They get the full guard, but not the bare-boolean predicate. Document `.isTrue()` / `.eq(true)` as their path.
- **Projection aliases.** `select` with renamed keys needs its own projection path. Do not force it through the current column-list `select`.
- **Aggregate types.** Resolved: `sum()` returns `string`; `sumInt()` returns `bigint` for integer schemas; `avg` stays `string`.

## Implementation status

Done:

- `where(row => predicate)` with typed column handles and the misuse guard
- `orderBy` selector arrays with `.desc()` / `.nullsFirst()` / `.nullsLast()`
- `orderByDescending`, `thenBy`, and `thenByDescending` compatibility aliases
- `select(row => ({ alias: row.column }))` projection
- `any()` and `all()` terminals
- Relation `any()`, `none()`, and `all()` quantifiers
- Boolean `isTrue()` / `isFalse()`
- Same-direction predicate chains with mixed-chain guards
- `whereIf()` optional filters
- Table-object joins with a destructured scope, aliases, and chained joins
- Joined-scope `where`, `orderBy`, `select`, and standalone `joinSql`
- Right and full joins with nullability
- LINQ grouping, composite keys, and select-then-HAVING/orderBy
- Safe integer counts, `sum() -> string`, and `sumInt() -> bigint`
- Whole-table `sumInt()` with `bigint | null` semantics
- Join ON / joined `where` misuse guard
- Mixed row/join `and()` / `or()` runtime guard
- Pre-select grouped `having()` / `orderBy()` marked deprecated
- Adapter-table support for where, orderBy, select, any, and all
- README cheat sheet and 2.x migration table
- ESLint preset for deprecated builder forms
- Builder-form deprecations for where, orderBy, select, and relation filters
- Monomorphic runtime handles, cached proxies, trusted predicate validation
- Benchmark comparison against builders, Kysely, Drizzle, and raw postgres.js

Still to land:

- Adapter-table grouping support
- Advanced guide migration to LINQ syntax
- Codemod for deprecated forms
- Removal of deprecated builder overloads in the next major

## Recommended next action

The README and ESLint preset are in place. Next:

1. Migrate the remaining advanced guides to the canonical syntax.
2. Add adapter-table grouping.
3. Ship the codemod for deprecated forms.
4. Specify `describeColumns` for the server-table extension.
5. Remove deprecated builder overloads in the next major.
