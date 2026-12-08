import type { Sql } from "postgres";
import { Errors, PgBuddyClient, QueryError, TableError } from "../../src";
import { startPglite } from "../helpers/pglite";
import { UserSchema } from "../helpers/schemas";

interface User {
  id: number;
  email: string;
  status: "active" | "inactive";
  last_login: Date | null;
}

describe("Security hardening", () => {
  let sql: Sql<Record<string, unknown>>;
  let stop: () => Promise<void>;
  let db: PgBuddyClient;

  beforeAll(async () => {
    const started = await startPglite();
    sql = started.sql;
    stop = started.stop;
    db = new PgBuddyClient(sql);

    await sql`DROP TABLE IF EXISTS users;`;
    await sql`
      CREATE TABLE users (
        id SERIAL PRIMARY KEY,
        email TEXT NOT NULL,
        status TEXT NOT NULL,
        last_login TIMESTAMPTZ NULL
      );
    `;
  });

  afterAll(async () => {
    await sql`DROP TABLE IF EXISTS users;`;
    await stop();
  });

  beforeEach(async () => {
    await sql`DELETE FROM users;`;
    await sql`
      INSERT INTO users (email, status, last_login)
      VALUES
        ('ada@example.com', 'active', NULL),
        ('grace@example.com', 'inactive', NULL);
    `;
  });

  describe("allowedColumns", () => {
    const allowed = ["email", "status", "last_login"] as const;

    test("create rejects columns outside the allowlist", async () => {
      const users = db.table("users", UserSchema, { allowedColumns: allowed });

      await expect(
        users.create({ id: 1, email: "new@example.com", status: "active", last_login: null })
      ).rejects.toThrow(Errors.INSERT.COLUMN_NOT_ALLOWED("id"));
    });

    test("create accepts allowlisted columns", async () => {
      const users = db.table("users", UserSchema, { allowedColumns: allowed });

      const created = await users.create({
        email: "new@example.com",
        status: "active",
        last_login: null,
      } as unknown as User);

      expect(created.email).toBe("new@example.com");
    });

    test("update rejects columns outside the allowlist", async () => {
      const users = db.table("users", UserSchema, { allowedColumns: allowed });

      await expect(
        users.where({ email: "ada@example.com" }).update({ id: 999 } as Partial<User>)
      ).rejects.toThrow(Errors.UPDATE.COLUMN_NOT_ALLOWED("id"));
    });

    test("createMany rejects columns outside the allowlist", async () => {
      const users = db.table("users", UserSchema, { allowedColumns: allowed });

      await expect(
        users.createMany([
          { id: 10, email: "batch@example.com", status: "active", last_login: null },
        ])
      ).rejects.toThrow(Errors.INSERT.COLUMN_NOT_ALLOWED("id"));
    });

    test("client-level allowlist applies to every table", async () => {
      const restricted = new PgBuddyClient(sql, { allowedColumns: allowed });

      await expect(
        restricted
          .table("users", UserSchema)
          .create({ id: 2, email: "client@example.com", status: "active", last_login: null })
      ).rejects.toThrow(Errors.INSERT.COLUMN_NOT_ALLOWED("id"));
    });

    test("invalid allowlist values are rejected", () => {
      expect(() =>
        db.table("users", UserSchema, { allowedColumns: "email" as unknown as string[] })
      ).toThrow(TableError);

      expect(
        () => new PgBuddyClient(sql, { allowedColumns: "email" as unknown as string[] })
      ).toThrow(TableError);
    });
  });

  describe("allowSchema", () => {
    test("dotted table names require allowSchema", () => {
      expect(() => db.table("public.users", UserSchema)).toThrow(TableError);
      expect(() => db.table("public.users", UserSchema, { allowSchema: true })).not.toThrow();
    });
  });

  describe("pagination cap", () => {
    test("take is capped by default", () => {
      expect(() => db.table("users", UserSchema).take(10_001)).toThrow(
        Errors.SELECT.TAKE_EXCEEDS_MAX(10_000)
      );
    });

    test("take respects a per-table cap", () => {
      const users = db.table("users", UserSchema, { maxTake: 5 });

      expect(() => users.take(6)).toThrow(Errors.SELECT.TAKE_EXCEEDS_MAX(5));
      expect(() => users.take(5)).not.toThrow();
    });

    test("findUnique still fetches two rows when maxTake is 1", async () => {
      const users = db.table("users", UserSchema, { maxTake: 1 });

      await expect(users.where({ email: "ada@example.com" }).findUnique()).resolves.toMatchObject({
        email: "ada@example.com",
      });

      await expect(users.findUnique()).rejects.toThrow(Errors.QUERY.NOT_UNIQUE);
    });

    test("invalid maxTake values are rejected", () => {
      expect(() => db.table("users", UserSchema, { maxTake: 0 })).toThrow(TableError);
      expect(() => db.table("users", UserSchema, { maxTake: 1.5 })).toThrow(TableError);
      expect(() => new PgBuddyClient(sql, { maxTake: -1 })).toThrow(TableError);
    });
  });

  describe("undefined values", () => {
    test("where rejects undefined values with a QueryError", () => {
      expect(() =>
        db.table("users", UserSchema).where({ status: undefined } as unknown as Partial<User>)
      ).toThrow(QueryError);
    });

    test("create omits undefined values", async () => {
      const created = await db.table("users", UserSchema).create({
        email: "undefined@example.com",
        status: "active",
        last_login: undefined,
      } as unknown as User);

      expect(created.last_login).toBeNull();
    });
  });

  describe("query state snapshots", () => {
    test("mutating a where array after building does not change the query", async () => {
      const conditions = [{ field: "status" as const, operator: "=" as const, value: "active" }];
      const query = db.table("users", UserSchema).where(conditions);

      conditions[0] = { field: "status", operator: "=", value: "inactive" };

      const rows = await query.findMany();

      expect(rows).toHaveLength(1);
      expect(rows[0]?.email).toBe("ada@example.com");
    });

    test("mutating orderBy specs after building does not change the query", async () => {
      const spec = [{ column: "email" as const, direction: "ASC" as const }];
      const query = db.table("users", UserSchema).orderBy(spec);

      spec[0] = { column: "email", direction: "DESC" };

      const rows = await query.findMany();

      expect(rows.map((row) => row.email)).toEqual(["ada@example.com", "grace@example.com"]);
    });
  });

  test("maxSkip caps offsets at client and table level", async () => {
    const capped = new PgBuddyClient(sql, { maxSkip: 5 });
    const users = capped.table("users", UserSchema);

    expect(() => users.skip(6)).toThrow(QueryError);
    await expect(users.skip(5).findMany()).resolves.toBeDefined();

    const tableCapped = db.table("users", UserSchema, { maxSkip: 2 });
    expect(() => tableCapped.skip(3)).toThrow(QueryError);

    expect(() => new PgBuddyClient(sql, { maxSkip: -1 })).toThrow(TableError);
  });

  test("stream batch size respects maxTake", async () => {
    const users = db.table("users", UserSchema);
    await expect(
      (async () => {
        for await (const _batch of users.stream(10_001)) {
          // consume to trigger validation
        }
      })()
    ).rejects.toBeInstanceOf(QueryError);
  });

  test("rejects invalid transaction modes at runtime", async () => {
    await expect(
      db.transaction(async () => undefined, {
        isolationLevel: "definitely not sql" as never,
      })
    ).rejects.toBeInstanceOf(QueryError);
  });
});
