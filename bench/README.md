# Benchmark: raw postgres.js vs PgBuddy vs Drizzle and Kysely

`compare-query.ts` measures the same filtered page query through raw
[`postgres.js`](https://github.com/porsager/postgres), PgBuddy,
[Drizzle ORM](https://orm.drizzle.team/), and
[Kysely](https://kysely.dev/).

The goal is not to benchmark PostgreSQL. It is to compare the builder and ORM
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

- Drizzle uses `drizzle-orm/postgres-js`.
- Kysely uses `kysely-postgres-js`.

Before timing, the script runs every implementation once and verifies that they
return the same row IDs. The benchmark aborts if they diverge.

## Run

```bash
bun run bench
```

Defaults: 20,000 rows, 2 seconds per task, 500 ms warmup, in-process PGlite.

Override the workload:

```bash
BENCH_ROWS=100000 BENCH_TIME=5000 BENCH_WARMUP=1000 bun run bench
```

Use a real PostgreSQL server:

```bash
PGBUDDY_BENCH_DATABASE_URL=postgres://user:pass@localhost:5432/bench bun run bench
```

The script creates and drops its own `bench_users` table. Do not point it at a
database whose `bench_users` table you care about.

## Latest result

Last run: 9 December 2026. Environment: Apple M1, macOS 27.0.1, Bun 1.2.19,
PGlite, 20,000 rows, three runs at 3 seconds per task and 1 second warmup. The
table uses the median of each run's median latency; averages are more sensitive
to outliers.

| Implementation | Median latency | Median throughput |
| --- | ---: | ---: |
| Raw postgres.js | 431,625 ns (0.432 ms) | 2,317 ops/s |
| PgBuddy | 464,417 ns (0.464 ms) | 2,153 ops/s |
| Kysely | 466,000 ns (0.466 ms) | 2,146 ops/s |
| Drizzle ORM | 680,500 ns (0.681 ms) | 1,470 ops/s |

In this run, PgBuddy and Kysely were within roughly 8% of raw `postgres.js`;
Drizzle added roughly 58%. Treat the ranking as the useful signal, not the
absolute numbers. PGlite is in-process, so builder overhead looks larger here
than it will against a remote PostgreSQL server.

The query-builder changes in this revision are not fully visible in this
database-bound benchmark. A builder-only microbenchmark showed relation-aware
chains dropping from roughly 2.7 µs to 0.5 µs and five-`where` chains from
roughly 5.2 µs to 1.3 µs.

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
