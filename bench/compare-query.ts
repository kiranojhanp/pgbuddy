/**
 * Query benchmark: raw postgres.js vs PgBuddy vs Drizzle and Kysely.
 *
 * Usage:
 *   bun run bench
 *   BENCH_ROWS=50000 BENCH_TIME=3000 bun run bench
 *   PGBUDDY_BENCH_DATABASE_URL=postgres://... bun run bench
 *
 * Without a database URL, the benchmark starts an in-process PGlite server,
 * matching the integration-test setup. For meaningful production numbers, use
 * a real PostgreSQL instance and keep the same connection settings for every
 * implementation.
 *
 * Drizzle and Kysely are dev-only benchmark dependencies. They are not imported
 * by `src/`, are not part of the published package, and do not affect PgBuddy's
 * runtime bundle.
 */

import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { and, desc, eq as drizzleEq, gte as drizzleGte } from "drizzle-orm";
import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import { Kysely } from "kysely";
import { PostgresJSDialect } from "kysely-postgres-js";
import { Bench } from "tinybench";
import postgres from "postgres";
import { z } from "zod";
import { PgBuddyClient, gte } from "../src";
import { getAvailablePort } from "../tests/helpers/pglite";

const BENCH_ROWS = clampInteger(Number(process.env.BENCH_ROWS ?? 20_000), 100, 1_000_000);
const BENCH_TIME = clampInteger(Number(process.env.BENCH_TIME ?? 2_000), 250, 60_000);
const BENCH_WARMUP = clampInteger(Number(process.env.BENCH_WARMUP ?? 500), 0, 60_000);
const BENCH_ROUNDS = clampInteger(Number(process.env.BENCH_ROUNDS ?? 4), 1, 10);
const ACTIVE_STATUS = "active";
const MIN_AGE = 40;
const PAGE_SIZE = 25;

const BenchUserSchema = z.object({
  id: z.number().int(),
  email: z.string(),
  status: z.enum(["active", "inactive"]),
  age: z.number().int(),
  created_at: z.date(),
});

const drizzleUsers = pgTable("bench_users", {
  id: integer("id").primaryKey(),
  email: text("email").notNull(),
  status: text("status").notNull(),
  age: integer("age").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
});

interface KyselyDatabase {
  bench_users: {
    id: number;
    email: string;
    status: string;
    age: number;
    created_at: Date;
  };
}

function clampInteger(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  if (sorted.length % 2 === 0) {
    return ((sorted[middle - 1] ?? upper) + upper) / 2;
  }
  return upper;
}

async function openDatabase() {
  const url = process.env.PGBUDDY_BENCH_DATABASE_URL ?? process.env.DATABASE_URL;

  if (!url) {
    const db = await PGlite.create();
    const port = await getAvailablePort();
    const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1" });
    await server.start();

    const sql = postgres({
      host: "127.0.0.1",
      port,
      database: "template1",
      max: 1,
      onnotice: () => {},
    });

    return {
      sql,
      stop: async () => {
        await sql.end({ timeout: 5 });
        await server.stop();
        await db.close();
      },
    };
  }

  const sql = postgres(url, {
    max: 1,
    onnotice: () => {},
  });

  await sql`select 1`;

  return {
    sql,
    stop: async () => {
      await sql.end({ timeout: 5 });
    },
  };
}

async function seed(sql: Awaited<ReturnType<typeof openDatabase>>["sql"], rows: number) {
  await sql`DROP TABLE IF EXISTS bench_users`;
  await sql`
    CREATE TABLE bench_users (
      id INTEGER PRIMARY KEY,
      email TEXT NOT NULL,
      status TEXT NOT NULL,
      age INTEGER NOT NULL,
      created_at TIMESTAMPTZ NOT NULL
    )
  `;
  await sql`
    INSERT INTO bench_users (id, email, status, age, created_at)
    SELECT
      g,
      'user' || g || '@example.com',
      CASE WHEN g % 10 = 0 THEN 'active' ELSE 'inactive' END,
      18 + (g % 60),
      NOW() - (g || ' seconds')::interval
    FROM generate_series(1, ${rows}) AS g
  `;
  await sql`
    CREATE INDEX bench_users_filter_idx
    ON bench_users (status, age, created_at DESC)
  `;
  await sql`ANALYZE bench_users`;
}

function ids(rows: readonly unknown[]): number[] {
  return rows.map((row) => (row as { id: number }).id);
}

function assertSameIds(label: string, expected: number[], actual: number[]) {
  if (expected.length !== actual.length || expected.some((id, index) => id !== actual[index])) {
    throw new Error(
      `${label} returned different rows.\nraw: ${expected.slice(0, 5).join(", ")}\n` +
        `${label}: ${actual.slice(0, 5).join(", ")}`
    );
  }
}

async function main() {
  const connection = await openDatabase();
  const { sql, stop } = connection;

  try {
    console.log(
      `Seeding ${BENCH_ROWS.toLocaleString()} rows ` +
        `(${process.env.PGBUDDY_BENCH_DATABASE_URL || process.env.DATABASE_URL ? "external PostgreSQL" : "PGlite"})...`
    );
    await seed(sql, BENCH_ROWS);

    const db = new PgBuddyClient(sql);
    const currentUsers = db.table("bench_users", BenchUserSchema);
    const drizzleDb = drizzle(sql);
    const kyselyDb = new Kysely<KyselyDatabase>({
      dialect: new PostgresJSDialect({ postgres: sql }),
    });

    const rawQuery = () => sql<Array<{ id: number }>>`
      SELECT id, email, status, age, created_at
      FROM bench_users
      WHERE status = ${ACTIVE_STATUS} AND age >= ${MIN_AGE}
      ORDER BY created_at DESC
      LIMIT ${PAGE_SIZE}
    `;

    const currentQuery = () =>
      currentUsers
        .where({ status: ACTIVE_STATUS })
        .where(gte("age", MIN_AGE))
        .orderBy([{ column: "created_at", direction: "DESC" }])
        .take(PAGE_SIZE)
        .findMany();

    const callbackQuery = () =>
      currentUsers
        .where((u) => u.status.eq(ACTIVE_STATUS).and(u.age.gte(MIN_AGE)))
        .orderBy([{ column: "created_at", direction: "DESC" }])
        .take(PAGE_SIZE)
        .findMany();

    const drizzleQuery = () =>
      drizzleDb
        .select()
        .from(drizzleUsers)
        .where(
          and(
            drizzleEq(drizzleUsers.status, ACTIVE_STATUS),
            drizzleGte(drizzleUsers.age, MIN_AGE)
          )
        )
        .orderBy(desc(drizzleUsers.createdAt))
        .limit(PAGE_SIZE);

    const kyselyQuery = () =>
      kyselyDb
        .selectFrom("bench_users")
        .selectAll()
        .where("status", "=", ACTIVE_STATUS)
        .where("age", ">=", MIN_AGE)
        .orderBy("created_at", "desc")
        .limit(PAGE_SIZE)
        .execute();

    const [rawRows, currentRows, callbackRows, drizzleRows, kyselyRows] = [
      await rawQuery(),
      await currentQuery(),
      await callbackQuery(),
      await drizzleQuery(),
      await kyselyQuery(),
    ];

    const rawIds = ids(rawRows);
    assertSameIds("current PgBuddy", rawIds, ids(currentRows));
    assertSameIds("PgBuddy callbacks", rawIds, ids(callbackRows));
    assertSameIds("Drizzle", rawIds, ids(drizzleRows));
    assertSameIds("Kysely", rawIds, ids(kyselyRows));

    console.log(
      `Query: status = '${ACTIVE_STATUS}' AND age >= ${MIN_AGE} ` +
        `ORDER BY created_at DESC LIMIT ${PAGE_SIZE} (${rawIds.length} rows)\n`
    );

    const tasks = [
      { name: "raw postgres.js", fn: rawQuery },
      { name: "pgbuddy", fn: currentQuery },
      { name: "pgbuddy callbacks", fn: callbackQuery },
      { name: "drizzle orm", fn: drizzleQuery },
      { name: "kysely", fn: kyselyQuery },
    ];

    type RoundResult = {
      name: string;
      latencyNs: number;
      throughput: number;
      samples: number;
    };

    const results = new Map<string, RoundResult[]>();

    for (let round = 0; round < BENCH_ROUNDS; round += 1) {
      // Alternate task order so later tasks do not systematically win or lose
      // because of JIT and GC state from the previous task.
      const ordered = round % 2 === 0 ? tasks : [...tasks].reverse();
      const bench = new Bench({
        name: "PgBuddy query overhead",
        time: BENCH_TIME,
        warmupTime: BENCH_WARMUP,
        warmup: true,
      });

      for (const task of ordered) {
        bench.add(task.name, async () => {
          await task.fn();
        });
      }

      await bench.run();

      for (const task of bench.tasks) {
        const result = task.result;
        if (result.state !== "completed") {
          throw new Error(`Benchmark task did not complete: ${task.name}`);
        }

        const list = results.get(task.name) ?? [];
        list.push({
          name: task.name,
          latencyNs: result.latency.p50 * 1_000_000,
          throughput: result.throughput.p50,
          samples: result.latency.samplesCount,
        });
        results.set(task.name, list);
      }
    }

    const rows = tasks.map((task) => {
      const list = results.get(task.name) ?? [];
      return {
        "Task name": task.name,
        "Median latency (ns)": median(list.map((entry) => entry.latencyNs)).toFixed(0),
        "Median throughput (ops/s)": median(list.map((entry) => entry.throughput)).toFixed(0),
        Samples: list.reduce((total, entry) => total + entry.samples, 0),
      };
    });

    console.log(
      `PgBuddy query overhead (${BENCH_ROUNDS} alternating rounds, ` +
        `${(BENCH_TIME / 1000).toFixed(1)}s/task/round)`
    );
    console.table(rows);
  } finally {
    await sql`DROP TABLE IF EXISTS bench_users`.catch(() => {});
    await stop();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
