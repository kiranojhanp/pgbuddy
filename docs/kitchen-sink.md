# Ecommerce Kitchen Sink

The kitchen sink is a single runnable script that exercises the full pgbuddy
surface against an ecommerce schema. Use it as the reference when you want to
see how the pieces fit together.

**File:** [`examples/ecommerce-kitchen-sink.ts`](https://github.com/kiranojhanp/pgbuddy/blob/master/examples/ecommerce-kitchen-sink.ts)

## Run it

```bash
DATABASE_URL=postgres://postgres:postgres@localhost:5432/pgbuddy \
  bun run example:kitchen-sink
```

The script drops and recreates its own tables. Point it at a disposable
database only. It uses the source import (`../src`) rather than the published
package, so it stays in sync with the repository. The example is typechecked by
`bun run test:types`.

## Schema

The scenario has the usual ecommerce tables:

- `users`
- `categories`
- `products`
- `orders`
- `order_items`
- `reviews`
- `inventory`
- `assets` (array/JSONB predicate examples)
- `price_overrides` (used by the SQL write helpers)
- `audit_log` (auto-generated id)

It declares direct relations in both directions:

- user → orders, reviews
- category → products
- product → category, reviews
- order → user, items
- order item → product

## What it covers

| Area | API exercised |
| --- | --- |
| Reads | `findMany`, `findFirst`, `findUnique`, `findUniqueOrThrow`, `findFirstOrThrow`, `count`, `exists` |
| Streaming | `stream(batchSize)`; `signal(AbortSignal)` is documented in [Advanced execution](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/advanced.md) |
| Prepared params | `db.param()` + `prepareParams()` |
| Plans | `explain()` |
| Batch | `db.batch` with deferred builders and synchronous pending-query callback |
| Pagination | `findManyAndCount` via a validated app-level table query helper |
| Filtering | LINQ row predicates, `whereIf`, composable `and`/`or`/`not`, `whereRaw`; object and `WhereCondition[]` forms are deprecated |
| Projection | selector `select`, `omit`, `distinct`, `distinctOn`, `distinctOnExpr`, `selectExpr`, `computed` |
| Pagination | `skip`, `take`, `orderBy` selector arrays with `NULLS`, `orderByRaw`, single and composite `cursor` |
| Relations | callback and declarative `include`, `withCount` refinement, `.any`/`.none`/`.all` quantifiers; `whereRelated`/`whereMissing`/`whereEvery` are deprecated aliases |
| Joins | table-object `innerJoin`/`leftJoin`, `.as()` for self-joins, nested right rows by default, flat selector `select`, join-scope `where`/`orderBy`/`first` |
| Grouping | `groupBy` selector, `select((g) => ...)`, projected `having`/`orderBy`, `groupByExpr` escape hatch, conditional `db.filtered`, grouped `findFirstOrThrow` |
| Aggregates | `count`, `countBig`, `countDistinct`, `sum`, `sumInt`, `avg`, `min`, `max` |
| Transactions | isolation level, read-only/deferrable, nested-capable `transaction`, row locking |
| Writes | `create`, `createMany`, `upsert`, `update`, `delete`; `insertFrom`, `updateFrom`, `deleteUsing`; conflict handling; computed `RETURNING`; count mode |
| Expressions | `whereExpr`, `orderByExpr` |
| JSON/arrays | `arrayContains`, `arrayOverlaps`, `jsonContains`, `jsonHasKey` |
| Zod schemas | `table` for inventory/audit, `omit`, `whereUnique`, `groupBy` |
| Errors | `QueryError.code`, `TableError`, all PostgreSQL error helpers |
| Computed writes | `create`/`update`/`delete`/`upsert` with `computed` |

## Selected excerpts

### Declarative relations

```typescript
const users = db.table("users", UserSchema, {
  relations: {
    orders: {
      table: "orders",
      schema: OrderSchema,
      localKey: "id",
      foreignKey: "user_id",
      relation: "many",
    },
  },
});

const rows = await users
  .include("orders", { where: { status: "paid" }, take: 2 })
  .withCount("orders", (orders) => orders.where({ status: "paid" }))
  .findMany();
```

`include` and `withCount` refinements use the compact `RelationBuilder`, which
keeps object equality and sort specs. The main query surface uses the selector
callbacks shown below.

### Computed fields and writes

```typescript
const computed = await users.findMany({
  computed: {
    lowerEmail: sqlExpr<string>(sql`lower(email)`),
    orderCount: sqlExpr<number>(
      sql`(select count(*)::int from orders where orders.user_id = users.id)`
    ),
  },
});

const [updated] = await users
  .where((u) => u.email.eq("ada@example.com"))
  .update(
    { full_name: "Ada L." },
    { computed: { upperName: sqlExpr<string>(sql`upper(full_name)`) } }
  );
```

### Narrow joins

```typescript
const rows = await products
  .innerJoin(categories, ({ products, categories }) =>
    categories.id.eq(products.category_id)
  )
  .where(({ products }) => products.stock.gt(0))
  .orderBy(({ products }) => products.name.asc())
  .select(({ products }) => ({ id: products.id, name: products.name }))
  .findMany();
```

Joined `select` returns a flat projection. Without `select`, `findMany()` returns
the nested join shape. Self-joins use `.as()`.

### Grouped aggregates

```typescript
const grouped = await orders
  .groupBy((o) => o.status)
  .select((g) => ({
    status: g.key,
    count: g.count(),
    total: g.sum((o) => o.total_cents),
  }))
  .having((r) => r.count.gt(0))
  .orderBy((r) => r.count.desc())
  .findMany();
```

`count()` returns `number`; `sum()` returns `string`. The `groupByExpr` escape
hatch keeps raw SQL aggregates and lower/upper-case grouping available:

```typescript
const byLowerStatus = await orders
  .groupByExpr(
    { statusLower: sqlExpr<string>(sql`lower(status)`) },
    { count: sqlExpr<number>(sql`count(*)::int`) }
  )
  .findMany();
```

### True batch and SQL writes

```typescript
const [rows, count] = await db.batch((tx) => [
  tx.sql`select id, status from orders order by id`,
  tx.sql`select count(*)::int as count from orders`,
]);

await priceOverrides.insertFrom(
  sql`select id, price_cents + 100 from products where id = 1`,
  { columns: ["product_id", "price_cents"] }
);
```

### Locking inside a transaction

```typescript
await db.transaction(async (tx) => {
  await tx
    .table("orders", OrderSchema)
    .where((o) => o.status.eq("pending"))
    .for("update", { skipLocked: true })
    .findMany();
});
```

## Notes

- `having` receives the projected result after `select`; `orderBy` on a grouped
  query sorts projected names and aggregate sort terms.
- Join `on` conditions are typed column predicates (`and`/`or` for compound
  conditions) or the standalone `joinSql` tag; string/schema joins are
  deprecated.
- Transaction retry is demonstrated on the read-only serializable total.
- Infinite pagination includes both forward and backward pages.
- Use qualified column names in `whereRaw`/`orderByRaw` for joins.
- The linked example script still exercises a mix of canonical and deprecated
  builder forms for coverage; the excerpts above show the canonical spelling.
- Relations are read-only and support nested/through configs; relation writes
  are intentionally out of scope.
