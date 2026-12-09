# Benchmark: raw postgres.js vs PgBuddy vs Drizzle and Kysely

`compare-query.ts` measures the same filtered page query through raw
[`postgres.js`](https://github.com/porsager/postgres), the PgBuddy callback API,
[Drizzle ORM](https://orm.drizzle.team/), and [Kysely](https://kysely.dev/).

The goal is not to benchmark PostgreSQL. It is to compare the query-layer and ORM
overhead each library adds on top of the connection and SQL execution path.

Kysely is a type-safe query builder rather than a full ORM, but it is included
as a close peer comparison. Prisma, TypeORM, and MikroORM are not included
because they require generated clients, decorated entity metadata, or a
different database driver, which would make the comparison less
apples-to-apples.

## Bundle safety

Drizzle, Kysely, and `kysely-postgres-js` are **devDependencies only**. They are
imported by `bench/compare-query.ts`, never by `src/`. PgBuddy publishes only
`dist/*`, so these packages do not ship with the library, are not install-time
peer dependencies, and do not affect PgBuddy's runtime bundle.

## Query

```sql
SELECT id, email, status, age, created_at
FROM bench_users
WHERE status = 'active' AND age >= 40
ORDER BY created_at DESC
LIMIT 25
```

The table is seeded with 20,000 rows by default and indexed on
`(status, age, created_at DESC)`. Every implementation uses the same
`postgres.js` instance and the same dataset:

- The PgBuddy callback case uses `where((u) => u.status.eq(...).and(u.age.gte(...)))`.
- Drizzle uses `drizzle-orm/postgres-js`.
- Kysely uses `kysely-postgres-js`.

Before timing, the script runs every implementation once and verifies that they
return the same row IDs. The benchmark aborts if they diverge.

## Run

```bash
bun run bench
```

Defaults: 20,000 rows, 2 seconds per task per round, 500 ms warmup, four
alternating-order rounds, in-process PGlite. Alternating the task order avoids
giving later tasks a systematic JIT/GC disadvantage.

Override the workload:

```bash
BENCH_ROWS=100000 BENCH_TIME=5000 BENCH_WARMUP=1000 BENCH_ROUNDS=4 bun run bench
```

Use a real PostgreSQL server:

```bash
PGBUDDY_BENCH_DATABASE_URL=postgres://user:pass@localhost:5432/bench bun run bench
```

The script creates and drops its own `bench_users` table. Do not point it at a
database whose `bench_users` table you care about.

## Latest result

Last run: 9 December 2026. Environment: Apple M1, macOS 27.0.1, Bun 1.2.19,
PGlite, 20,000 rows, eight alternating-order rounds at 2 seconds per task with
500 ms warmup. The table reports the median of the rounds.

| Implementation | Median latency | Median throughput |
| --- | ---: | ---: |
| Raw postgres.js | 468,042 ns (0.468 ms) | 2,137 ops/s |
| PgBuddy callbacks | 507,124 ns (0.507 ms) | 1,972 ops/s |
| Kysely | 500,833 ns (0.501 ms) | 1,999 ops/s |
| Drizzle ORM | 749,937 ns (0.750 ms) | 1,334 ops/s |

In this run, PgBuddy callbacks were within roughly 8.4% of raw `postgres.js`,
Kysely within roughly 7.0%, and Drizzle added roughly 60%.
Treat the ranking as the useful signal, not the absolute numbers. The remaining
gap to raw `postgres.js` is mostly the deferred/batch terminal contract and
result plumbing; the raw benchmark has no equivalent deferred contract. PGlite is in-process, so query-layer overhead looks larger here than it will
against a remote PostgreSQL server.

## Query-layer cost

A build-only loop (callback evaluation plus SQL assembly, without executing the
query) measures roughly **7 µs per query** on the benchmark machine. The full
in-process PGlite round trip is around 0.5 ms, so query construction is roughly
**1.5%** of the sample. The table differences above are dominated by SQL
execution and run-to-run variance; further micro-optimization would be noise at
this query size.

The callback path uses cached row proxies, lightweight column and predicate
handles, symbol-backed scope metadata, a two-operand fast path for `.and()` /
`.or()`, and trusted column predicates that skip redundant Zod value
validation. Free predicate helpers are still validated. The generated SQL is
identical to the raw query.

## How to read this

- **PGlite is in-process.** It removes most network and socket overhead, so
  builder costs are exaggerated. Run with `PGBUDDY_BENCH_DATABASE_URL` for
  production-shaped numbers.
- **One query shape.** This measures a filtered, ordered, limited read. Writes,
  counts, batches, relations, and cold starts are separate workloads.
- **No concurrency.** Tinybench runs the tasks sequentially over a single
  connection, so the result is per-query latency, not pool throughput.
- **Tinybench reports a warm steady state** after the configured warmup. It does
  not measure process startup, connection establishment, or TypeScript build
  time.
- **Single runs vary.** Run three times and compare medians before treating a
  small difference as real.

When comparing changes, rerun on the same machine and database with the same
`BENCH_ROWS`, `BENCH_TIME`, and `BENCH_WARMUP` values. Update the table above
with the new environment and results.
