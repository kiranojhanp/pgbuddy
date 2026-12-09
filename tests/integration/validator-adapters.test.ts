import type { Sql } from "postgres";
import * as v from "valibot";
import * as yup from "yup";
import { PgBuddyClient, QueryError } from "../../src";
import { valibotValidator } from "../../src/adapters/valibot";
import { yupValidator } from "../../src/adapters/yup";
import { startPglite } from "../helpers/pglite";

describe("Valibot and Yup adapters", () => {
  let sql: Sql<Record<string, unknown>>;
  let stop: () => Promise<void>;
  let valibotDb: PgBuddyClient;
  let yupDb: PgBuddyClient;

  beforeAll(async () => {
    const started = await startPglite();
    sql = started.sql;
    stop = started.stop;
    valibotDb = new PgBuddyClient(sql, { adapter: valibotValidator });
    yupDb = new PgBuddyClient(sql, { adapter: yupValidator });

    await sql`DROP TABLE IF EXISTS valibot_users;`;
    await sql`DROP TABLE IF EXISTS yup_users;`;
    await sql`CREATE TABLE valibot_users (id INTEGER PRIMARY KEY, email TEXT NOT NULL, status TEXT NOT NULL);`;
    await sql`CREATE TABLE yup_users (id INTEGER PRIMARY KEY, email TEXT NOT NULL, status TEXT NOT NULL);`;
  });

  afterAll(async () => {
    await sql`DROP TABLE IF EXISTS valibot_users;`;
    await sql`DROP TABLE IF EXISTS yup_users;`;
    await stop();
  });

  test("validates through Valibot", async () => {
    const schema = v.object({
      id: v.number(),
      email: v.pipe(v.string(), v.email()),
      status: v.picklist(["active", "inactive"]),
    });

    const users = valibotDb.table("valibot_users", schema);

    const created = await users.create({ id: 1, email: "ada@example.com", status: "active" });
    expect(created.email).toBe("ada@example.com");

    const [updated] = (await users
      .where((u) => u.id.eq(1))
      .update({ status: "inactive" })) as Array<{
      status: string;
    }>;
    expect(updated?.status).toBe("inactive");

    await expect(users.create({ id: 2, email: "bad", status: "active" })).rejects.toBeInstanceOf(
      QueryError
    );
  });

  test("supports lambda predicates through an adapter", async () => {
    const schema = v.object({
      id: v.number(),
      email: v.pipe(v.string(), v.email()),
      status: v.picklist(["active", "inactive"]),
    });

    const users = valibotDb.table("valibot_users", schema);
    await users.create({ id: 10, email: "lambda@example.com", status: "active" });

    const found = await users.where((u) => u.email.eq("lambda@example.com")).findFirst();
    expect(found?.id).toBe(10);
  });

  test("supports selector orderBy, select, any and all through an adapter", async () => {
    const schema = v.object({
      id: v.number(),
      email: v.pipe(v.string(), v.email()),
      status: v.picklist(["active", "inactive"]),
    });

    const users = valibotDb.table("valibot_users", schema);
    await users.create({ id: 20, email: "selector@example.com", status: "inactive" });

    const rows = await users
      .orderBy((u) => u.id)
      .select((u) => ({ id: u.id, email: u.email }))
      .findMany();
    expect(rows.some((row) => row.id === 20)).toBe(true);

    await expect(users.any((u) => u.id.eq(20))).resolves.toBe(true);
    await expect(users.all((u) => u.id.gte(0))).resolves.toBe(true);
  });

  test("validates through Yup", async () => {
    const schema = yup.object({
      id: yup.number().required(),
      email: yup.string().email().required(),
      status: yup.string().oneOf(["active", "inactive"]).required(),
    });

    const users = yupDb.table("yup_users", schema);

    const created = await users.create({ id: 1, email: "grace@example.com", status: "active" });
    expect(created.email).toBe("grace@example.com");

    await expect(users.create({ id: 2, email: "bad", status: "active" })).rejects.toBeInstanceOf(
      QueryError
    );
  });
});
