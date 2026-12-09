# Chainable API

## Defining tables

```typescript
import { z } from "zod";
import { PgBuddyClient } from "pgbuddy";

const sql = postgres("postgres://...");
const db = new PgBuddyClient(sql);

const UserSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  email: z.string().email(),
  status: z.enum(["active", "inactive"]),
  created_at: z.date(),
});

const users = db.table("users", UserSchema);
```

## Query syntax

Reads use typed selector callbacks. `u` is a source row, `g` is a group proxy,
and `r` is a projected result. The parameter name tells you which row shape a
callback receives.

```typescript
users.where((u) => u.status.eq("active"));
users.orderBy((u) => [u.status, u.created_at.desc()]);
users.select((u) => ({ id: u.id, email: u.email }));
```

Sort direction and null placement live on the column: `.asc()`, `.desc()`,
`.nullsFirst()`, and `.nullsLast()`.

Clause order:

```text
ungrouped: join -> where -> orderBy -> select -> terminal
grouped:   join -> where -> groupBy -> select -> having -> orderBy -> terminal
```

A few rules apply throughout:

- Repeated `.where()` calls combine with `AND`. `.and()` chains only `AND` and
  `.or()` chains only `OR`; mixed chains throw. Group mixed logic explicitly
  with `or(a.and(b), c)`.
- Boolean columns are predicates only after `.isTrue()` or `.isFalse()`.
  Nullable columns use `.isNull()` / `.isNotNull()`.
- Sets use `.in(values)` / `.notIn(values)` and the dedicated array methods.
- Values are bound as parameters. Raw SQL stays on `whereRaw`, `orderByRaw`,
  and `joinSql`.

## Find operations

### findMany

```typescript
// All records
const allUsers = await users.findMany();

// With conditions
const activeUsers = await users.where((u) => u.status.eq("active")).findMany();

// Repeated where() calls AND together
const activeEmailUsers = await users
  .where((u) => u.status.eq("active"))
  .where((u) => u.email.icontains("ada"))
  .findMany();

// Select specific fields
const userEmails = await users.select((u) => ({ id: u.id, email: u.email })).findMany();

// With pagination and sorting
const paginatedUsers = await users
  .skip(10)
  .take(5)
  .orderBy((u) => u.created_at.desc())
  .findMany();
```

`findMany` without `take` returns every matching row. `take` is capped at
10,000 rows by default; change the cap with the `maxTake` option.

### findFirst

```typescript
const firstUser = await users
  .where((u) => u.status.eq("active"))
  .orderBy((u) => u.created_at.desc())
  .findFirst();
```

### findUnique

```typescript
// Throws QueryError if more than one record matches
const uniqueUser = await users.where((u) => u.id.eq(1)).findUnique();
```

## Mutations

### Create

```typescript
const newUser = await users.create({
  name: "John Doe",
  email: "john@example.com",
  status: "active",
  created_at: new Date(),
});

const newUsers = await users.createMany([
  { name: "John Doe", email: "john@example.com", status: "active", created_at: new Date() },
  { name: "Jane Smith", email: "jane@example.com", status: "active", created_at: new Date() },
], {
  onConflict: {
    target: ["email"],
    update: ["name"],
    set: { updated_at: sql`now()` },
  },
  computed: { lowerEmail: sqlExpr<string>(sql`lower(email)`) },
});
```

`undefined` values are omitted. Large batches are chunked automatically. Use
`skipDuplicates: true` for `ON CONFLICT DO NOTHING`, or `onConflict` to update
conflicting rows.

### Update

```typescript
// Returns an array of updated records
const [updatedUser] = await users
  .where((u) => u.id.eq(1))
  .update({ status: "inactive" });
```

### Delete

```typescript
// Returns an array of deleted records
const [deletedUser] = await users.where((u) => u.id.eq(1)).delete();
```

`update` and `delete` require a `where` clause. The selector form of `select`
is canonical for reads; to narrow a write's `RETURNING` projection, use the
column-list form before the write:

```typescript
const [updated] = await users
  .select(["id"])
  .where((u) => u.id.eq(1))
  .update({ name: "Ada" });
// Array<{ id: number }>
```

That column-list form is the only list projection on the main query surface that
remains canonical; read projections use the selector form.

## Upsert and bulk inserts

```typescript
const user = await users.upsert({
  where: { email: "ada@example.com" },
  create: { email: "ada@example.com", name: "Ada" },
  update: { name: "Ada Lovelace" },
});

// Skip rows that violate a unique index instead of failing the batch
const inserted = await users.createMany(records, {
  skipDuplicates: true,
  computed: { lowerEmail: sqlExpr<string>(sql`lower(email)`) },
});
```

## Grouped aggregates

```typescript
const rows = await users
  .where((u) => u.status.eq("active"))
  .groupBy((u) => u.status)
  .select((g) => ({ status: g.key, count: g.count() }))
  .having((r) => r.count.gt(1))
  .orderBy((r) => r.count.desc())
  .findMany();
```

`select` comes after `groupBy`, so `having` and `orderBy` reference projected
names. `having` accepts projected aggregate conditions such as
`r.count.gt(1)`. `orderBy`, `skip`, and `take` compose with the grouped query,
and `g.key` is the group-key marker. The pre-select `having` / `orderBy` form
that uses the `g` proxy is deprecated.

Aggregates are `count`, `countBig`, `countDistinct`, `sum`, `sumInt`, `avg`,
`min`, and `max`. `sum` returns a `string`; `sumInt` returns a `bigint` for
integer columns and is validated against the schema while the query is built.
Relations are not available on grouped results.

## Computed fields

Add aliased SQL expressions to a find query with `computed`:

```typescript
import { sqlExpr } from "pgbuddy";

const rows = await users.findMany({
  computed: {
    lowerEmail: sqlExpr<string>(sql`lower(email)`),
  },
});
```

`findFirst`, `findUnique`, and `find*OrThrow` accept the same option. The
chainable form is:

```typescript
const rows = await users
  .where((u) => u.status.eq("active"))
  .selectExpr({ lowerEmail: sqlExpr<string>(sql`lower(email)`) })
  .findMany();
```

## Distinct and cursor pagination

```typescript
// Unique projected values
const statuses = await users
  .select((u) => ({ status: u.status }))
  .distinct()
  .findMany();

// One row per status (PostgreSQL DISTINCT ON)
const latest = await users
  .distinctOn(["status"])
  .orderBy((u) => [u.status, u.id.desc()])
  .findMany();

// Cursor pagination
const page = await users
  .orderBy((u) => u.id)
  .cursor({ id: lastId })
  .take(20)
  .findMany();

// DISTINCT ON expression
const domains = await users
  .select((u) => ({ email: u.email }))
  .distinctOnExpr([sql`lower(split_part(email, '@', 2))`])
  .orderByRaw(sql`lower(split_part(email, '@', 2)), id`)
  .findMany();

// Composite cursor
const next = await users
  .orderBy((u) => [u.status, u.id])
  .cursor({ status: "active", id: lastId })
  .take(20)
  .findMany();

// Keyset helper: rows, nextCursor, and hasMore
const infinite = await users
  .orderBy((u) => u.id.desc())
  .take(20)
  .findManyInfinite();
```

## Unique lookups

```typescript
const users = db.table("users", UserSchema, { unique: [["email"]] });

const user = await users.whereUnique({ email: "ada@example.com" }).findUnique();
```

`whereUnique` validates the key against the configured unique sets and lets
`findUnique` fetch a single row instead of checking for duplicates. Its object
argument is a unique-key lookup, not the general filter form.

## Relations

Relations are declared on the table and loaded with `include` (read-only,
`find*` methods only):

```typescript
const users = db.table("users", UserSchema, {
  relations: {
    posts: {
      table: "posts",
      schema: PostSchema,
      localKey: "id",
      foreignKey: "user_id",
      relation: "many",
    },
  },
});

const rows = await users
  .include("posts")
  .withCount("posts")
  .findMany();
```

`withCount` adds `<name>_count` to each row. Relation filters use the same
`any` / `none` / `all` quantifiers as SQL:

```typescript
const withPublished = await users
  .where((u) => u.posts.any((p) => p.published.isTrue()))
  .findMany();

const withoutPublished = await users
  .where((u) => u.posts.none((p) => p.published.isTrue()))
  .findMany();

const allPublished = await users
  .where((u) => u.posts.all((p) => p.published.isTrue()))
  .findMany();
```

`any`, `none`, and `all` lower to `EXISTS` / `NOT EXISTS`; `all` uses
`IS NOT TRUE`, so a NULL row does not satisfy it, and `all` is true when there
are zero related rows. `whereRelated`, `whereMissing`, and `whereEvery` are
deprecated aliases. `orderByRelated` sorts parents by a correlated aggregate,
and many-to-many relations use `through` instead of `foreignKey`.

`include` also accepts an optional refinement. Refinements use the compact
`RelationBuilder` surface (object conditions, sort specs, `take`, and a field
list), not the main LINQ selector syntax above.

## Joins

```typescript
const rows = await users
  .innerJoin(posts, ({ users, posts }) => users.id.eq(posts.user_id))
  .where(({ posts }) => posts.published.isTrue())
  .orderBy(({ posts }) => posts.id.desc())
  .findMany();
// Array<User & { posts: Post }>

const projected = await users
  .leftJoin(posts, ({ users, posts }) => users.id.eq(posts.user_id))
  .select(({ users, posts }) => ({ userId: users.id, title: posts.title }))
  .findMany();
// Array<{ userId: number; title: string | null }>
```

Join callbacks take one destructured scope object; table names are the default
aliases. `innerJoin`, `leftJoin`, `rightJoin`, and `fullJoin` are supported.
`findMany()` without `select` returns the nested join shape; joined `select`
returns a flat projection using the same scope. Compound conditions use
`and(...)` / `or(...)`, and raw conditions use the standalone `joinSql` tag.

Self-joins and duplicate table names require `.as()`:

```typescript
const manager = users.as("manager");
```

Chained joins extend the same scope by alias. A general join tree is not
supported; use `db.sql` for that. The deprecated string/schema join overload
takes a name, schema, and raw `on` fragment instead of a table object.

## Counts, existence, and aggregates

```typescript
const count = await users.where((u) => u.status.eq("active")).count();
const exists = await users.where((u) => u.email.eq(email)).exists();
const hasActive = await users.any((u) => u.status.eq("active"));

const totals = await users.aggregate((a) => ({
  count: a.count(),
  distinctStatuses: a.countDistinct((u) => u.status),
  newestSignup: a.max((u) => u.created_at),
}));
```

`aggregate` takes a projection callback; the older options-object form is
deprecated. Counts are numbers. `sum` returns a `string`, `sumInt` returns a
`bigint` for integer columns, and whole-table aggregates other than counts are
nullable because they run over zero rows.

## Raw and advanced conditions

```typescript
const results = await users
  .where((u) => u.name.startsWith("John"))
  .where((u) => u.created_at.gt(new Date("2023-01-01")))
  .findMany();
```

The legacy `{ field, operator, value }` array form is deprecated. Write typed
filters with column methods, and reserve `whereRaw` / `whereExpr` for trusted
SQL.

## Composable predicates

Column methods cover typed filters. The free predicate helpers remain available
for module-level predicates and dynamic lists. They compile to parameterized
SQL and compose with column predicates.

```typescript
import { or } from "pgbuddy";

const results = await users
  .where((u) => u.status.eq("active").or(u.status.eq("pending")))
  .where((u) => u.email.ne("blocked@example.com"))
  .where((u) => u.name.contains("Jo"))
  .findMany();

// Dynamic list
users.where((u) => or(...terms.map((term) => u.name.icontains(term))));

// Optional filter: skips only undefined
users.whereIf(search, (u, value) => u.name.icontains(value));
```

Repeated `.where()` calls combine with `AND`. `.and()` chains only `AND` and
`.or()` chains only `OR`; mixed chains throw. Group explicitly with
`or(a.and(b), c)`. `whereIf` skips only `undefined`, so `0` and `""` still
apply.

Free helpers include `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `inArray`,
`notInArray`, `isNull`, `isNotNull`, `like`, `ilike`, `contains`, `startsWith`,
`endsWith`, `between`, `notBetween`, `and`, `or`, `not`, plus the JSONB and
array helpers.

For anything the helpers do not cover, `whereRaw` accepts a postgres.js
fragment:

```typescript
await users.whereRaw(sql`lower(email) = ${email}`).findMany();
```

## Column methods

- Comparisons: `eq`, `ne`, `gt`, `gte`, `lt`, `lte`
- Sets: `in`, `notIn`
- NULL: `isNull`, `isNotNull`
- Patterns: `like`, `ilike` (SQL wildcard semantics); `contains`, `icontains`,
  `startsWith`, `endsWith` (wildcard characters are escaped)
- Ranges: `between`, `notBetween`
- Boolean: `isTrue`, `isFalse`; `.not()` negates a predicate
- JSONB: `jsonContains`, `jsonHasKey`, `jsonHasAnyKey`, `jsonHasAllKeys`
- Arrays: `arrayContains`, `arrayContainedBy`, `arrayOverlaps`
- Composition: `.and()`, `.or()`, `.not()`, and the variadic `and(...)` /
  `or(...)` helpers

## Pagination and execution

Page plus total in one batch:

```typescript
const { rows, total } = await users
  .where((u) => u.status.eq("active"))
  .orderBy((u) => u.created_at.desc())
  .skip(0)
  .take(25)
  .findManyAndCount();
```

Typed deferred batching:

```typescript
const [activeUsers, totalActive] = await db.batch([
  users.where((u) => u.status.eq("active")).findMany(),
  users.where((u) => u.status.eq("active")).count(),
]);
```

Parameterized prepared SELECT:

```typescript
const findUser = users
  .where((u) => u.id.eq(db.param<number>("id")))
  .prepareParams<{ id: number }>();

const ada = await findUser({ id: 1 });
```

Streaming and cancellation:

```typescript
const controller = new AbortController();

for await (const batch of users
  .where((u) => u.status.eq("active"))
  .signal(controller.signal)
  .stream(100)) {
  // batch is an array of rows
}
```

Explain a SELECT:

```typescript
const plan = await users.where((u) => u.status.eq("active")).explain();
```

Typed expressions:

```typescript
await users
  .whereExpr(sqlExpr<boolean>(sql`lower(email) = ${email}`))
  .orderByExpr(sqlExpr<string>(sql`lower(name)`), { direction: "ASC" })
  .findMany();
```

See [Advanced execution](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/advanced.md)
for batchSQL, retries, SQL write helpers, JSONB/array predicates, and prepared
plan details.

## Transactions and locking

```typescript
await db.transaction(
  async (tx) => {
    const users = tx.table("users", UserSchema);
    await users.create({ email: "ada@example.com", name: "Ada" });

    const jobs = await tx
      .table("jobs", JobSchema)
      .where((j) => j.status.eq("pending"))
      .for("update", { skipLocked: true })
      .take(10)
      .findMany();
  },
  { isolationLevel: "serializable", readOnly: false, deferrable: false }
);
```

`for` supports `"update"`, `"share"`, `"no key update"`, and `"key share"`, with
`skipLocked` or `noWait`.

## Error handling

PgBuddy throws two error types:

- `TableError` — invalid table configuration
- `QueryError` — invalid queries, missing `where` on mutations, or multiple results from `findUnique`; `error.code` is stable

```typescript
try {
  const user = await users.where((u) => u.id.eq(999)).findUnique();
} catch (error) {
  if (error instanceof QueryError) {
    console.error("Query error:", error.message);
  } else {
    console.error("Unexpected error:", error);
  }
}
```
