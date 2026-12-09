<div align="center">

<img src="https://raw.githubusercontent.com/kiranojhanp/pgbuddy/master/assets/banner.png" alt="PgBuddy: type-safe PostgreSQL queries for postgres.js, built on your Zod schemas." width="100%" />

[![CI](https://github.com/kiranojhanp/pgbuddy/actions/workflows/ci.yml/badge.svg)](https://github.com/kiranojhanp/pgbuddy/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/pgbuddy.svg)](https://www.npmjs.com/package/pgbuddy)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/kiranojhanp/pgbuddy/blob/master/LICENSE)
[![postgres.js v4](https://img.shields.io/badge/postgres.js-%5E4.0.0-336791?logo=postgresql&logoColor=white)](https://github.com/porsager/postgres)

[Cheat sheet](#cheat-sheet) · [Quick start](#quick-start) · [Why PgBuddy](#why-pgbuddy) · [API at a glance](#api-at-a-glance) · [Documentation](#documentation) · [AI agents](#ai-agents)

</div>

---

PgBuddy is a small, validation-first query layer for [postgres.js](https://github.com/porsager/postgres). You define a table with a runtime schema. PgBuddy gives you typed CRUD, filters, sorting, pagination, relations, narrow joins, and batching over that schema. It does not replace postgres.js, hide SQL, or try to be an ORM.

```ts
const UserSchema = z.object({
  id: z.number().int().optional(),
  email: z.string().email(),
  name: z.string(),
  status: z.enum(["active", "invited"]),
  created_at: z.date().optional(),
});

const users = db.table("users", UserSchema);

const { rows, total } = await users
  .where((u) => u.status.eq("active"))
  .orderBy((u) => u.created_at.desc())
  .skip(0)
  .take(25)
  .findManyAndCount();
```

`rows` is typed from the schema. `total` is the filtered count from the same round trip. No code generation, no decorators, no separate runtime process.

> [!NOTE]
> **LINQ-first API.** Filters, sorting, projection, joins, grouping, and aggregates use typed callback syntax. Builder-style `where`, `orderBy`, `select`, `groupBy`, aggregate-option, and relation-filter forms are deprecated.
>
> **Scope: 2.x.** PgBuddy is intentionally narrow. It covers common single-table work, read-only relations, chained joins, grouped aggregates, and execution helpers. Everything outside that surface stays available through `db.sql`.

## Why PgBuddy?

- **Validate before SQL.** Every `db.table()` needs a schema. `z.object` strips unknown keys; `z.strictObject` rejects them. Writes never bypass the parser.
- **One source of types.** Results, filters, sorts, computed fields, and relation includes all infer from the schema you already wrote.
- **postgres.js stays yours.** PgBuddy wraps the `Sql` instance you pass in. Your pool, connection settings, and escape hatches are unchanged.
- **Fewer round trips where it counts.** `findManyAndCount()`, `db.batch()`, prepared plans, and streaming are built in.
- **A small surface on purpose.** The typed API stops where SQL gets interesting. `db.sql` is always one call away.

## Install

```bash
npm install pgbuddy postgres zod
# or
bun add pgbuddy postgres zod
```

## Cheat sheet

`u` is a source row, `g` is a group proxy, and `r` is a projected result. The
parameter name tells you which row shape a callback receives.

```ts
// Filter
users.where((u) => u.status.eq("active").and(u.age.gte(18)));

// Optional filter: skips only undefined
users.whereIf(search, (u, value) => u.name.icontains(value));

// Sort source rows before projecting
users.orderBy((u) => [u.status, u.created_at.desc()]);

// Project
users.select((u) => ({ id: u.id, email: u.email }));

// Relation quantifiers
users.where((u) => u.posts.any((p) => p.published.isTrue()));

// Join
users.innerJoin(posts, ({ users, posts }) => users.id.eq(posts.user_id));

// Group, then filter and order projected names
orders
  .groupBy((o) => o.status)
  .select((g) => ({ status: g.key, count: g.count() }))
  .having((r) => r.count.gt(1))
  .orderBy((r) => r.count.desc());

// Whole-table aggregate
users.aggregate((a) => ({ count: a.count(), total: a.sumInt((u) => u.age) }));
```

Clause order:

```text
ungrouped: join -> where -> orderBy -> select -> terminal
grouped:   join -> where -> groupBy -> select -> having -> orderBy -> terminal
```

Four rules that surprise people:

1. `all(...)` is true on zero related rows.
2. `whereIf()` skips only `undefined`; `0` and `""` still apply.
3. Mixed `.and()` / `.or()` chains throw. Group explicitly with `or(a.and(b), c)`.
4. Boolean columns are never bare predicates. Use `.isTrue()` / `.isFalse()`.

### Migrating from 2.x

| 2.x form | Canonical form |
| --- | --- |
| `where({ status: "active" })` | `where((u) => u.status.eq("active"))` |
| `where([{ field: "age", operator: ">", value: 18 }])` | `where((u) => u.age.gt(18))` or `or(...)` / `and(...)` |
| `orderByDescending((u) => u.created_at)` | `orderBy((u) => u.created_at.desc())` |
| `orderBy([{ column: "status", direction: "ASC" }])` | `orderBy((u) => u.status)` |
| `select(["id", "email"])` | `select((u) => ({ id: u.id, email: u.email }))` |
| `whereRelated("posts", ...)` | `where((u) => u.posts.any((p) => ...))` |
| `whereMissing("posts")` | `where((u) => u.posts.none())` |
| `whereEvery("posts", ...)` | `where((u) => u.posts.all((p) => ...))` |
| `innerJoin("posts", PostSchema, on)` | `innerJoin(posts, ({ users, posts }) => ...)` |
| `groupBy(["status"], { count: ... })` | `groupBy((o) => o.status).select((g) => ...)` |
| `aggregate({ count: true, sumInt: [...] })` | `aggregate((a) => ({ count: a.count(), total: a.sumInt(...) }))` |

### Enforce the canonical form

Ship the preset with ESLint:

```json
{
  "extends": ["pgbuddy/eslint"]
}
```

It warns on deprecated builder forms, relation-filter aliases, `andJoin`/`orJoin`,
and string/schema joins.

## Quick start

```ts
import postgres from "postgres";
import { z } from "zod";
import { PgBuddyClient } from "pgbuddy";

const sql = postgres(process.env.DATABASE_URL!);
const db = new PgBuddyClient(sql);

const UserSchema = z.object({
  id: z.number().int().optional(), // generated by the database
  email: z.string().email(),
  name: z.string(),
  status: z.enum(["active", "invited"]),
  created_at: z.date().optional(),
});

const users = db.table("users", UserSchema);

// Insert — validated, parameterized, returns the created row.
const user = await users.create({
  email: "ada@example.com",
  name: "Ada Lovelace",
  status: "invited",
});

// Read — typed filters and results.
const found = await users.where((u) => u.email.eq("ada@example.com")).findFirst();

// Project with LINQ-style selectors.
const summary = await users
  .where((u) => u.status.eq("active"))
  .orderBy((u) => u.created_at.desc())
  .select((u) => ({ id: u.id, email: u.email, createdAt: u.created_at }))
  .take(25)
  .findMany();

// Page and count — one postgres.js batch, one round trip.
const { rows, total } = await users
  .where((u) => u.status.eq("active"))
  .orderBy((u) => u.created_at.desc())
  .skip(0)
  .take(25)
  .findManyAndCount();
```

PgBuddy never opens a connection for you. Create one `PgBuddyClient` per postgres.js `Sql` instance, and close the connection the way you normally would.

## Defining tables

Zod is the default. Use `.optional()` for database defaults and generated IDs, and `.nullable()` for nullable columns.

```ts
const PostSchema = z.object({
  id: z.number().int().optional(),
  userId: z.number().int(),
  title: z.string(),
  body: z.string().nullable(),
  published: z.boolean(),
  createdAt: z.date().optional(),
});

const posts = db.table("posts", PostSchema, {
  columnMap: {
    userId: "user_id",
    createdAt: "created_at",
  },
});
```

`columnMap` translates between schema names and database column names everywhere: reads, writes, filters, ordering, cursors, aggregates, and grouping.

To use another validator, configure one adapter on the client:

```ts
import { valibotValidator } from "pgbuddy/adapters/valibot";

const db = new PgBuddyClient(sql, { adapter: valibotValidator });
const users = db.table("users", ValibotUserSchema);
```

Built-in adapters: `zodValidator` (default), `pgbuddy/adapters/valibot`, and `pgbuddy/adapters/yup`. Relations and schema-derived projections remain Zod-only.

## API at a glance

| You want to… | Write |
| --- | --- |
| Filter rows | `users.where((u) => u.status.eq("active")).findMany()` |
| Compose a predicate | `users.where((u) => u.status.eq("active").or(u.status.eq("invited")))` |
| Search text | `users.where((u) => u.name.icontains("ada")).findMany()` |
| Sort | `.orderBy((u) => [u.status, u.created_at.desc()])` |
| Page and count | `.orderBy((u) => u.created_at.desc()).skip(0).take(25).findManyAndCount()` |
| Keyset page | `.orderBy((u) => u.id).take(25).findManyInfinite()` |
| Pick columns | `users.select((u) => ({ id: u.id, email: u.email })).findMany()` |
| Load relations | `users.include("posts").withCount("posts").findMany()` |
| Join one table | `users.innerJoin(posts, ({ users, posts }) => users.id.eq(posts.user_id)).findMany()` |
| Group and aggregate | `orders.groupBy((o) => o.status).select((g) => ({ status: g.key, count: g.count() })).findMany()` |
| Whole-table aggregate | `users.aggregate((a) => ({ count: a.count(), total: a.sumInt((u) => u.age) }))` |
| Insert many | `users.createMany(records, { skipDuplicates: true })` |
| Upsert | `users.upsert({ where: { email }, create, update })` |
| Update | `users.where((u) => u.id.eq(id)).update({ name })` |
| Delete | `users.where((u) => u.id.eq(id)).delete()` |
| Batch queries | `db.batch([users.findMany(), users.count()])` |
| Transaction | `db.transaction(async (tx) => { … })` |
| Raw SQL | `` db.sql`select * from users where id = ${id}` `` |

## Queries

### Filters and predicates

Object conditions are equality checks. Operator objects and composable predicates cover the rest.

```ts
import { or } from "pgbuddy";

const rows = await users
  .where((u) => u.status.eq("active"))
  .where((u) => u.created_at.gte(new Date("2026-01-01")))
  .where((u) => or(u.name.icontains("ada"), u.email.eq("ada@example.com")))
  .findMany();
```

Repeated `.where()` calls combine with `AND`. Predicates include comparison, null, `IN`, `BETWEEN`, LIKE/ILIKE, JSONB, and array operators. `.and()` chains only `AND`; `.or()` chains only `OR`; group mixed logic with `or(a.and(b), c)`. Raw fragments remain available as `whereRaw` and `orderByRaw` for trusted SQL.

### Pagination

Offset pagination and keyset pagination are both first-class.

```ts
// Offset page with a filtered total.
const page = await users
  .where((u) => u.status.eq("active"))
  .orderBy((u) => u.created_at.desc())
  .skip((pageNumber - 1) * pageSize)
  .take(pageSize)
  .findManyAndCount();

// Keyset page for infinite scrolling.
const first = await users
  .orderBy((u) => u.id.desc())
  .take(pageSize)
  .findManyInfinite();

const next = await users
  .orderBy((u) => u.id.desc())
  .cursor(first.nextCursor!)
  .take(pageSize)
  .findManyInfinite();
// next.rows, next.nextCursor, next.hasMore
```

`findManyAndCount()` counts all rows matching the current filters, ignoring `skip` and `take`.

### Projections and computed fields

```ts
import { sqlExpr } from "pgbuddy";

const rows = await users
  .select((u) => ({ id: u.id, email: u.email }))
  .findMany();

const withDomain = await users
  .selectExpr({
    domain: sqlExpr<string>(sql`split_part(email, '@', 2)`),
  })
  .findMany();
```

`select` returns a flat projection whose keys come from the callback. `omit` removes columns from the full schema projection. `toSQL()` returns the SQL text and parameters without executing.

## Writes

All writes validate input with the table schema and return rows by default.

```ts
const created = await users.create({ email, name, status: "invited" });

const updated = await users
  .where((u) => u.id.eq(id))
  .update({ name: "Ada Byron" });

// Return the number of affected rows instead of the rows themselves.
const deletedCount = await users
  .where((u) => u.status.eq("invited"))
  .delete({ returning: false });
```

Bulk inserts and upserts use PostgreSQL conflict handling:

```ts
const inserted = await users.createMany(records, { skipDuplicates: true });

const user = await users.upsert({
  where: { email: "ada@example.com" },
  create: { email: "ada@example.com", name: "Ada", status: "invited" },
  update: { name: "Ada Lovelace" },
});
```

`update` and `delete` require a `where` clause. Omit `update` in `upsert` to get find-or-create behavior.

## Relations

Relations are declared once on the table and loaded in batched queries. Includes are read-only and work with `find*` methods.

```ts
const UserSchema = z.object({
  id: z.number().int(),
  email: z.string(),
  name: z.string(),
});

const PostSchema = z.object({
  id: z.number().int(),
  user_id: z.number().int(),
  title: z.string(),
  body: z.string().nullable(),
  published: z.boolean(),
});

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
  .include("posts", (posts) =>
    posts
      .where(eq("published", true))
      .orderBy([{ column: "id", direction: "DESC" }])
      .take(5)
      .select(["id", "title"])
  )
  .withCount("posts")
  .findMany();
// Array<User & { posts: Post[]; posts_count: number }>
```

Relation refinements use the compact `RelationBuilder`; the main query surface uses
the selector syntax above.

Relation filters compose with the query:

```ts
users.where((u) => u.posts.any((p) => p.published.isTrue()));
users.where((u) => u.posts.none((p) => p.flagged.isTrue()));
users.where((u) => u.posts.all((p) => p.published.isTrue()));
```

`any`, `none`, and `all` lower to `EXISTS` / `NOT EXISTS`; `all` uses `IS NOT TRUE`, so NULL fails. `whereRelated`, `whereMissing`, and `whereEvery` remain deprecated aliases. `orderByRelated` sorts parents by a correlated aggregate. Many-to-many relations use `through` instead of `foreignKey`.

## Joins

Join callbacks take one destructured scope. Table names are the default aliases; use `.as()` for self-joins and duplicate names.

```ts
const rows = await users
  .innerJoin(posts, ({ users, posts }) => users.id.eq(posts.user_id))
  .where(({ posts }) => posts.published.isTrue())
  .orderBy(({ posts }) => posts.createdAt.desc())
  .findMany();
// Array<User & { posts: Post }>

const projected = await users
  .leftJoin(posts, ({ users, posts }) => users.id.eq(posts.user_id))
  .select(({ users, posts }) => ({ userId: users.id, title: posts.title }))
  .findMany();
// Array<{ userId: number; title: string | null }>
```

`innerJoin`, `leftJoin`, `rightJoin`, and `fullJoin` are supported. `findMany()` without `select` returns the nested shape; `select` returns a flat projection. Compound join conditions use `and(...)` / `or(...)`. Raw conditions use the standalone `joinSql` tag. A general join tree is not supported; use `db.sql` for that.

## Execution

### One round trip

```ts
const [active, invitedCount] = await db.batch([
  users.where((u) => u.status.eq("active")).findMany(),
  users.where((u) => u.status.eq("invited")).count(),
]);
```

`db.batch()` runs independent deferred queries through one postgres.js batch. Use `db.transaction()` when later statements depend on earlier results.

### Transactions and retries

```ts
await db.transaction(
  async (tx) => {
    const users = tx.table("users", UserSchema);
    const posts = tx.table("posts", PostSchema);

    const user = await users.create({ email, name, status: "active" });
    await posts.create({
      user_id: user.id!,
      title: "Hello",
      body: null,
      published: true,
    });
  },
  {
    isolationLevel: "serializable",
    retry: {
      max: 3,
      delayMs: 25,
      backoff: "exponential",
      on: ["40001", "40P01"],
    },
  }
);
```

Nested transactions use savepoints. Retries rerun the callback from the beginning, so keep it safe to repeat.

### Prepared statements, streaming, and plans

```ts
const findUser = users
  .where((u) => u.id.eq(db.param<number>("id")))
  .prepareParams<{ id: number }>();

const ada = await findUser({ id: 1 });
const grace = await findUser({ id: 2 });

for await (const batch of users.where((u) => u.status.eq("active")).stream(100)) {
  // batch is an array of rows
}

const plan = await users.where((u) => u.status.eq("active")).explain();
```

Prepared execution and streaming do not hydrate relation includes. Use `findMany()` when you need relations.

## Security

PgBuddy binds values as query parameters and lets postgres.js escape identifiers. Two rules remain at the call site:

1. **Never pass an unvalidated request body to a write.** `create`, `createMany`, and `update` write every non-`undefined` key they receive. A parsed schema or the `allowedColumns` option is the boundary.
2. **Treat raw SQL as developer input.** `db.sql`, `whereRaw`, `orderByRaw`, join `on`, `prepare`, and `batchSQL` accept trusted SQL only.

```ts
const db = new PgBuddyClient(sql, {
  allowedColumns: ["name", "email", "status"],
  strictNames: true,
  maxTake: 100,
});
```

Database errors pass through as the original postgres.js errors, with helpers for the common cases:

```ts
import { constraintName, isUniqueViolation } from "pgbuddy";

try {
  await users.create({ email, name, status: "invited" });
} catch (error) {
  if (isUniqueViolation(error)) {
    console.log("Duplicate:", constraintName(error));
  }
}
```

## Where PgBuddy stops

- **No migrations or schema sync.** Bring your own migration tool; PgBuddy expects the database to match your schema.
- **No schema toolkit.** Views, enums, domains, RLS policies, generated columns, and constraints as schema metadata are not modeled. Keep them in SQL migrations.
- **No relation writes.** `include` is read-only. Create, update, and delete one table at a time, or use a transaction with `db.sql` for relationship graphs.
- **No CTEs, window functions, set operations, or arbitrary join trees.** These are SQL-shaped problems. Use `db.sql`.
- **No plain TypeScript tables.** A runtime schema is required, because types alone cannot validate input.
- **No adapter parity.** Valibot and Yup cover core CRUD, joins, aggregates, and adapter relations; Zod-only features include schema-derived projections and standard relations.
- **No relation hydration in prepared or streamed execution.**
- **PostgreSQL only.** PgBuddy wraps postgres.js; it does not target other databases or drivers.

## Documentation

| If you want to… | Read |
| --- | --- |
| Install and learn the model | [Introduction](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/introduction.md) |
| Create, update, upsert, and delete | [CRUD operations](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/crud-operations.md) |
| Filter, sort, project, and paginate | [Select operations](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/select-operations.md) |
| Understand query state and chaining | [Chainable API](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/chainable-api.md) |
| Map columns and encode values | [Data transformation](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/data-transformation.md) |
| Batch, prepare, stream, and explain | [Advanced execution](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/advanced.md) |
| Look up every method and option | [API reference](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/api-reference.md) |
| Build a paginated table | [Paginated tables recipe](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/recipes/paginated-tables.md) |
| Add soft deletes | [Soft deletes recipe](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/recipes/soft-deletes.md) |
| Scope tenants or use RLS | [Tenant scoping recipe](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/recipes/tenant-scoping.md) |
| See the full API in one file | [Ecommerce kitchen sink](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/kitchen-sink.md) |
| Compare PgBuddy with postgres.js, Drizzle, and Kysely | [Benchmarks](https://github.com/kiranojhanp/pgbuddy/blob/master/bench/README.md) |
| Check what is intentionally out of scope | [Roadmap](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/roadmap.md) |

The canonical AI index is [llms.txt](https://github.com/kiranojhanp/pgbuddy/blob/master/llms.txt).

## AI agents

<details>
<summary><strong>Prompt for an AI coding agent</strong></summary>

~~~text
You are an AI coding agent working in a TypeScript project that uses PgBuddy.

# PgBuddy

PgBuddy is a type-safe query helper for postgres.js v4. It is not an ORM. Raw SQL is always available via `db.sql`.

Docs (source of truth, don't invent APIs):
- https://github.com/kiranojhanp/pgbuddy/blob/master/llms.txt
- https://github.com/kiranojhanp/pgbuddy/blob/master/docs/api-reference.md
- https://github.com/kiranojhanp/pgbuddy/blob/master/docs/advanced.md
- https://github.com/kiranojhanp/pgbuddy/blob/master/docs/recipes/paginated-tables.md

If an API isn't in the docs or the installed types, say so instead of guessing.

## Rules
- Strict TypeScript. No `any` or casts to silence errors.
- One `PgBuddyClient` per postgres.js connection.
- Define tables with `db.table("name", ZodObjectSchema)`. Use `.optional()` for DB defaults/generated ids and `.nullable()` for nullable columns.
- Validate external input with Zod before any write. Never pass a raw request body to a write. Use `z.strictObject` to reject unknown keys.
- `db.sql`, `whereRaw`, `orderByRaw`, `prepare`, and `batchSQL` are for trusted SQL only. Pass values as parameters, never interpolate user input.
- Use the canonical LINQ syntax: one line per clause, `u`/`g`/`r` callback names, `select` before grouped `having`/`orderBy`, and `isTrue()`/`isFalse()` for booleans.
- Use `findManyAndCount()` for page + total, `db.batch([...])` for independent queries, and `db.transaction()` for dependent steps.
- Don't add CTEs, set operations, window functions, migrations, or relation write graphs to PgBuddy. Use raw SQL and tell me when you do.

## Before finishing
Run `bun test`, `bun run test:types`, and `bun run build`. Fix failures; never weaken tests to pass.
Report what changed, what raw SQL was used, and anything unverified. Don't claim a feature works unless a test covers it.
~~~

</details>

## Requirements

- postgres.js `^4.0.0` (CI runs `4.1.1`)
- Zod `>=4.6.6` for Zod tables and relations
- Valibot or Yup only if you use an adapter
- PostgreSQL only; CI verifies PostgreSQL 16, and other versions are not currently tested

## Contributing

Issues and pull requests are welcome. See the [open issues](https://github.com/kiranojhanp/pgbuddy/issues) and the [roadmap](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/roadmap.md).

```bash
bun install
bun run lint
bun test
bun run test:types
bun run build
```

## License

MIT. See [LICENSE](https://github.com/kiranojhanp/pgbuddy/blob/master/LICENSE).
