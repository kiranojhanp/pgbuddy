# Paginated Tables

pgbuddy provides the SQL primitive, not the HTTP/table UX:

```ts
const { rows, total } = await users
  .where((u) => u.status.eq("active"))
  .orderBy((u) => u.created_at.desc())
  .skip(offset)
  .take(pageSize)
  .findManyAndCount();
```

`findManyAndCount()` sends the page query and the filtered count in one
postgres.js batch, so it uses one round trip. `total` ignores `skip`/`take` and
counts all rows matching the current filters.

The application should own query-string parsing, the response envelope, and the
allowlists for sortable/filterable fields.

## App-level helper

```ts
import { z } from "zod";
import { PgBuddyClient } from "pgbuddy";

const UserListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  sort: z.enum(["created_at", "full_name", "email"]).default("created_at"),
  direction: z.enum(["asc", "desc"]).default("desc"),
  status: z.enum(["active", "inactive", "banned"]).optional(),
});

export async function listUsers(db: PgBuddyClient, input: unknown) {
  const query = UserListQuery.parse(input);
  const offset = (query.page - 1) * query.pageSize;

  const { rows, total } = await db
    .table("users", UserSchema)
    .whereIf(query.status, (u, status) => u.status.eq(status))
    .orderBy((u) => {
      const column =
        query.sort === "email"
          ? u.email
          : query.sort === "full_name"
            ? u.full_name
            : u.created_at;

      return query.direction === "asc" ? column.asc() : column.desc();
    })
    .skip(offset)
    .take(query.pageSize)
    .findManyAndCount();

  const pageCount = Math.ceil(total / query.pageSize);

  return {
    data: rows,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      pageCount,
      hasNextPage: query.page < pageCount,
      hasPreviousPage: query.page > 1,
    },
  };
}
```

The sort switch and status filter are deliberately explicit. Do not pass
arbitrary query-string values into `orderBy` or `where`.

## Infinite queries

Keyset pagination is the right fit for infinite scrolling:

```ts
const first = await users
  .orderBy((u) => u.id)
  .take(20)
  .findManyInfinite();

const next = await users
  .orderBy((u) => u.id)
  .cursor(first.nextCursor!)
  .take(20)
  .findManyInfinite();
```

`findManyInfinite()` returns:

```ts
{
  rows,
  nextCursor, // Partial<T> | null
  hasMore,
}
```

It fetches one extra row to determine `hasMore`, so use a deterministic,
unique ordering (or a composite cursor) to avoid duplicates/skips. It requires
an explicit `orderBy` of schema columns and a `take()` limit; raw `orderByRaw`
is not supported for cursor derivation. It does not fetch a total.

For backward navigation, use `{ direction: "backward" }` with the first visible
row as the cursor:

```ts
const older = await users
  .orderBy((u) => u.id)
  .cursor({ id: firstVisibleId })
  .take(20)
  .findManyInfinite({ direction: "backward" });
```

Rows are returned in the original order; `nextCursor` continues toward older
rows.

## Choosing a pagination mode

- **Offset pages** (`skip`/`take` + `findManyAndCount`) work well for
  admin tables, search results, and UIs that need page numbers.
- **Keyset pages** (`cursor(...).take(...)`) avoid large offsets and are better
  for infinite feeds. They do not have a natural `total`, so return `hasMore`
  or fetch an exact count only when needed.
- Exact counts can be expensive on large tables. For large datasets, return
  `hasMore` instead of `total`, use an approximate count, or cache the count.

## Relations

If the table includes relations, `findManyAndCount()` still batches the base
rows and count together. Relation hydration runs afterward as separate batched
queries. Keep relation `take` refinements small for table pages.

## Security

- Validate query params with Zod before using them.
- Allowlist sortable columns and filterable columns.
- Apply tenant/authorization predicates server-side before pagination.
- Cap `pageSize` and the offset to avoid expensive scans.
