# PgBuddy Query API Design

Status: canonical query surface · 9 December 2026

## Decision

PgBuddy exposes one query style: typed callback selectors. There is no builder
overload, no condition-array form, and no parallel relation-filter vocabulary.

Callback names carry the row shape:

- `u` — a source row
- `g` — a group proxy
- `r` — a projected result
- `a` — a whole-table aggregate proxy

## Clause order

Ungrouped queries sort source columns before projecting:

```text
join -> where -> orderBy -> skip/take -> select -> terminal
```

Grouped queries project first, then filter and order projected names:

```text
join -> where -> groupBy -> select -> having -> orderBy -> terminal
```

## Filters

```ts
users.where((u) => u.status.eq("active").and(u.age.gte(18)));
users.where((u) => u.active.isTrue());
users.where((u) => u.deleted_at.isNull());
users.where((u) => u.id.in(ids));
users.where((u) => or(u.name.icontains(q), u.email.icontains(q)));
```

Column methods: `eq`, `ne`, `in`, `notIn`, `isNull`, `isNotNull`, `isTrue`,
`isFalse`, `gt`, `gte`, `lt`, `lte`, `between`, `notBetween`, `like`, `ilike`,
`contains`, `icontains`, `startsWith`, `endsWith`, array operators, and JSONB
operators.

Predicate chains are direction-locked. `.and()` returns an `AndPredicate` with no
`.or`; `.or()` returns an `OrPredicate` with no `.and`. Mixed chains fail at the
type level and throw at runtime. Group mixed logic with `or(a.and(b), c)`.

Repeated `where()` calls combine with `AND`. `whereIf(value, (u, v) => ...)`
applies only when `value` is not `undefined`; `0` and `""` still apply.


### Null and empty values

- `eq(null)` compiles to `IS NULL`; `ne(null)` compiles to `IS NOT NULL`.
  `isNull()` and `isNotNull()` are the preferred spellings.
- `in([])` compiles to a false condition, and `notIn([])` compiles to a true
  condition.
- `in` / `notIn` reject `null` elements at runtime. Use
  `or(u.x.in(values), u.x.isNull())` when null rows must match.
- `and()` with no operands is the constant true. `or()` with no operands is the
  constant false.

### Reusable filters

Predicates can be built outside the callback and reused:

```ts
import type { RowProxy } from "pgbuddy";

const isAdult = (u: RowProxy<User>) => u.age.gte(18);

users.where(isAdult);
users.where((u) => isAdult(u).and(u.status.eq("active")));
```

Module-level filters are allowed. Predicates created inside one callback cannot
be reused in another.

### Misuse guard

Predicates and column references created inside a callback must be consumed by
the returned expression. These throw:

```ts
users.where((u) => u.active && u.age.gte(18)); // use .and(...)
users.where((u) => u.active || u.age.gte(18)); // use .or(...)
users.where((u) => !u.active);                 // use .not()
users.where((u) => {
  u.age;                // created but never used
  return u.active.isTrue();
});
```

Boolean columns are not bare predicates. Return `.isTrue()` / `.isFalse()` (or
another predicate), not the column itself.

### `whereIf` and writes

`whereIf()` skips only `undefined`. A skipped clause contributes no filter, so
`update()` and `delete()` reject the query when no other `where` is present:

```ts
await users.whereIf(undefined, (u, id) => u.id.eq(id)).delete();
// QueryError: NO_CONDITIONS

await users
  .where((u) => u.status.eq("inactive"))
  .whereIf(undefined, (u, id) => u.id.eq(id))
  .delete(); // the first where is still required
```

## Sorting and projection

```ts
users.orderBy((u) => [u.status, u.created_at.desc(), u.last_login.nullsLast()]);
users.select((u) => ({ id: u.id, signedUp: u.created_at }));
```

Direction and null placement live on the column: `.asc()`, `.desc()`,
`.nullsFirst()`, `.nullsLast()`.

## Existence and relations

```ts
await users.any((u) => u.status.eq("active"));
await users.all((u) => u.age.gte(18));

users.where((u) => u.posts.any((p) => p.published.isTrue()));
users.where((u) => u.posts.none((p) => p.flagged.isTrue()));
users.where((u) => u.posts.all((p) => p.published.isTrue()));
```

`all` is true on zero related rows. SQL `NULL` does not satisfy the predicate;
`all` compiles with `IS NOT TRUE`.

Relation refinements use the same selectors:

```ts
users.include("posts", (posts) =>
  posts
    .where((p) => p.published.isTrue())
    .orderBy((p) => p.created_at.desc())
    .take(5)
    .select((p) => ({ id: p.id, title: p.title })),
);
```

## Joins

Join callbacks receive one destructured scope object. Table names are the default
aliases:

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

Omitting `.as()` is a type error and a runtime error. Chained joins extend the
same scope by alias. `findMany()` without `select` returns the nested join shape;
joined `select` returns a flat projection.

Compound join conditions use the variadic `and()` / `or()` helpers:

```ts
users.innerJoin(posts, ({ users, posts }) =>
  and(users.id.eq(posts.user_id), posts.published.isTrue()),
);
```

Raw join conditions use the standalone `joinSql` tag. Column handles render as
alias-qualified identifiers; other values stay bound parameters:

```ts
users.innerJoin(posts, ({ users, posts }) =>
  joinSql`${users.id} = ${posts.user_id} AND ${posts.published} = ${true}`,
);
```

Joined-scope `where`, `orderBy`, and `select` callbacks receive the same scope.

## Grouping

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

Composite keys use objects:

```ts
orders
  .groupBy((o) => ({ status: o.status, region: o.region }))
  .select((g) => ({
    status: g.key.status,
    region: g.key.region,
    count: g.count(),
  }));
```

`g.key` is the group-key marker. `having` and `orderBy` refer to projected names.
The builder inlines aggregate expressions into `HAVING`, because PostgreSQL does
not allow output aliases there.

Aggregates: `count`, `countBig`, `countDistinct`, `sum`, `sumInt`, `avg`, `min`,
`max`.

| Aggregate | Result type |
| --- | --- |
| `count()` | `number`; cast to `int8` and rejected above `Number.MAX_SAFE_INTEGER` |
| `countBig()` | `bigint` |
| `countDistinct()` | `number`, same safe-integer check |
| `sum()` | `string` for every number column |
| `sumInt()` | `bigint`; integer/bigint schemas only, validated while building |
| `sumInt()` on nullable column | `bigint \| null` |
| `avg()` | `string` |
| `min()` / `max()` | selected column type |

`sum(int)` can overflow PostgreSQL's `bigint` on extremely large tables and raise
a database error. `bigint` does not survive `JSON.stringify`.

## Whole-table aggregates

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

Column aggregates are nullable over zero rows; counts are not.

## Guardrails

- Predicates and column references created in a `where`, join `ON`, or joined
  `where` callback must be consumed by the returned expression.
- `and()` / `or()` reject mixed row predicates and join expressions with
  `MixedPredicateError<"group row predicates and join expressions separately">`.
- `joinSql` is the only raw join escape hatch.
- `whereRaw`, `orderByRaw`, `whereExpr`, and `groupByExpr` are trusted escapes for
  SQL that the typed surface cannot express.

## Server-table extension impact

The extension plan does not change. Its column metadata must expose:

- operator arity, because `isNull`, `isTrue`, and `isFalse` take no value;
- nullability;
- integer vs numeric vs bigint classification, so generated `sumInt()` support
  matches the runtime schema check.

The compile function must use the variadic `and()` / `or()` helpers, not
direction-locked `.and()` chains.
