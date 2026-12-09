# Select Operations

These examples assume a table is already set up. See the
[Introduction](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/introduction.md) or [Chainable API](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/chainable-api.md) for setup.
The schema used here has fields: `id`, `name`, `email`, `status`, `age`,
`last_login`, `deleted_at`, `created_at`.

The canonical callback names are `u` for a source row, `g` for a group proxy,
and `r` for a projected result.

## Basic queries

```typescript
const users = await userTable
  .where((u) => u.status.eq("active"))
  .findMany();

const selected = await userTable
  .where((u) => u.status.eq("active"))
  .orderBy((u) => u.created_at.desc())
  .select((u) => ({ id: u.id, name: u.name, email: u.email }))
  .findMany();
```

`select(["*"])` still expands to every schema column for compatibility, but the
selector form is canonical.

## Filtering

### Equality

```typescript
const users = await userTable
  .where((u) => u.status.eq("active"))
  .where((u) => u.deleted_at.isNull())
  .findMany();
```

Repeated `.where()` calls combine with `AND`.

### Comparisons and ranges

```typescript
const users = await userTable
  .where((u) => u.age.gte(18))
  .where((u) => u.status.eq("active"))
  .where((u) => u.last_login.gt(lastMonth))
  .findMany();
```

Column methods: `eq`, `ne`, `in`, `notIn`, `isNull`, `isNotNull`, `isTrue`,
`isFalse`, `gt`, `gte`, `lt`, `lte`, `between`, `notBetween`, `like`, `ilike`,
`contains`, `icontains`, `startsWith`, `endsWith`, array operators, and JSONB
operators.

### Composable predicates

`.and()` chains only `AND`; `.or()` chains only `OR`. Mixed chains throw. Group
mixed logic explicitly with `or(a.and(b), c)`.

```typescript
import { or } from "pgbuddy";

const users = await userTable
  .where((u) => u.status.eq("active").and(u.age.gte(18)))
  .where((u) => or(u.email.icontains("ada"), u.name.icontains("ada")))
  .findMany();
```

### Optional filters

`whereIf()` skips only `undefined`. `0` and `""` still apply, and the callback
receives the narrowed value.

```typescript
const users = await userTable
  .where((u) => u.status.eq("active"))
  .whereIf(search, (u, value) => u.name.icontains(value))
  .whereIf(minAge, (u, value) => u.age.gte(value))
  .findMany();
```

### Booleans

Boolean columns are never bare predicates. Use `.isTrue()` / `.isFalse()`;
`.eq(true)` / `.eq(false)` and `.not()` remain available.

```typescript
await userTable.where((u) => u.active.isTrue()).findMany();
await userTable.where((u) => u.active.isFalse()).findMany();
```

### Raw conditions

```typescript
const users = await userTable
  .whereRaw(sql`lower(email) = ${email}`)
  .findMany();
```

`whereRaw` is a trusted escape hatch with no identifier validation.

## Sorting

Direction lives on the column:

```typescript
const users = await userTable
  .orderBy((u) => [u.status, u.created_at.desc(), u.last_login.nullsLast()])
  .findMany();
```

`orderByDescending`, `thenBy`, and `thenByDescending` remain as compatibility
aliases. `orderByRaw` adds an expression and combines with the selector form:

```typescript
await userTable
  .orderBy((u) => u.status)
  .orderByRaw(sql`lower(name) ASC`)
  .findMany();
```

For ungrouped queries, `orderBy` comes before `select` because it sorts source
columns, which may not be projected.

## Pagination

### Limit and offset

```typescript
const users = await userTable.skip(20).take(10).findMany();
```

`take` is capped at 10,000 rows by default (`maxTake`). Set `defaultTake` on the
client/table to bound every `findMany`.

### Keyset pagination

```typescript
const page = await userTable
  .orderBy((u) => u.id)
  .cursor({ id: lastId })
  .take(20)
  .findMany();
```

Composite cursors follow the leading `orderBy` columns:

```typescript
const next = await userTable
  .orderBy((u) => [u.status, u.id])
  .cursor({ status: "active", id: lastId })
  .take(20)
  .findMany();
```

## DISTINCT

```typescript
const statuses = await userTable
  .select((u) => ({ status: u.status }))
  .distinct()
  .findMany();

const latestPerStatus = await userTable
  .distinctOn(["status"])
  .orderBy((u) => [u.status, u.created_at.desc()])
  .findMany();
```

`DISTINCT ON` also accepts expressions:

```typescript
const uniqueDomains = await userTable
  .select((u) => ({ email: u.email }))
  .distinctOnExpr([sql`lower(split_part(email, '@', 2))`])
  .orderByRaw(sql`lower(split_part(email, '@', 2)), id`)
  .findMany();
```

## Computed fields

```typescript
import { sqlExpr } from "pgbuddy";

const users = await userTable
  .where((u) => u.status.eq("active"))
  .selectExpr({ lowerEmail: sqlExpr<string>(sql`lower(email)`) })
  .findMany();
```

`findMany({ computed: { ... } })` is the non-terminal form. Computed fields also
work with `findFirst`/`findUnique`/`find*OrThrow`, and on writes via
`RETURNING`.

## Grouped aggregates

Select first, then filter and order projected names:

```typescript
const rows = await userTable
  .where((u) => u.status.eq("active"))
  .groupBy((u) => u.status)
  .select((g) => ({
    status: g.key,
    count: g.count(),
    totalAge: g.sum((u) => u.age),
    totalAgeInt: g.sumInt((u) => u.age),
  }))
  .having((r) => r.count.gt(1))
  .orderBy((r) => r.status)
  .findMany();
```

`having` / `orderBy` refer to projected names. The pre-select `g` form is
deprecated. `sum()` returns `string`; `sumInt()` returns `bigint` and rejects
non-integer schemas while building the query. Relations are not available on
grouped results.

Whole-table aggregates use the same projection shape:

```typescript
const stats = await userTable
  .where((u) => u.status.eq("active"))
  .aggregate((a) => ({
    count: a.count(),
    totalAge: a.sumInt((u) => u.age),
    averageAge: a.avg((u) => u.age),
  }));
```

## Joins

Join callbacks take one destructured scope. Table names are the default aliases;
use `.as()` for self-joins and duplicate names.

```typescript
const rows = await users
  .innerJoin(posts, ({ users, posts }) => users.id.eq(posts.user_id))
  .where(({ posts }) => posts.published.isTrue())
  .orderBy(({ posts }) => posts.createdAt.desc())
  .findMany();
// Array<User & { posts: Post }>
```

`findMany()` without `select` returns the nested join shape. `select` returns a
flat projection:

```typescript
const projected = await users
  .leftJoin(posts, ({ users, posts }) => users.id.eq(posts.user_id))
  .select(({ users, posts }) => ({ userId: users.id, title: posts.title }))
  .findMany();
// Array<{ userId: number; title: string | null }>
```

`innerJoin`, `leftJoin`, `rightJoin`, and `fullJoin` are supported. Compound
conditions use `and()` / `or()`; raw conditions use the standalone `joinSql`
tag. A general join tree is not supported; use `db.sql` for that.

## Row locking

```typescript
await db.transaction(async (tx) => {
  const rows = await tx
    .table("jobs", JobSchema)
    .where((j) => j.status.eq("pending"))
    .for("update", { skipLocked: true })
    .take(10)
    .findMany();
});
```

## Performance tips

- Use `select` to return only the columns you need.
- Index the fields you filter and sort on.
- Bound result sets with `take`/`defaultTake`; optionally set `maxSkip`.
- Use `findManyAndCount()` when you need a page and total in one batch.
- Prefer keyset cursors over large offsets.
- Put the most selective conditions first.
