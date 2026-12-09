import type { Sql } from "postgres";
import { z } from "zod";
import { and, eq, joinSql, or, PgBuddyClient, QueryError, type RowProxy } from "../../src";
import { startPglite } from "../helpers/pglite";

const UserSchema = z.object({
  id: z.number().int(),
  email: z.string(),
  status: z.enum(["active", "inactive"]),
  age: z.number().int(),
  active: z.boolean(),
  bonus: z.number().int().nullable(),
  last_login: z.date().nullable(),
});

const FloatSchema = z.object({
  id: z.number().int(),
  status: z.string(),
  score: z.number(),
});

const PostSchema = z.object({
  id: z.number().int(),
  user_id: z.number().int(),
  published: z.boolean(),
  flagged: z.boolean(),
});

const MappedUserSchema = z.object({
  id: z.number().int(),
  email: z.string(),
  lastLogin: z.date().nullable(),
});

type User = z.output<typeof UserSchema>;

describe("LINQ-style where", () => {
  let sql: Sql<Record<string, unknown>>;
  let stop: () => Promise<void>;
  let db: PgBuddyClient;

  beforeAll(async () => {
    const started = await startPglite();
    sql = started.sql;
    stop = started.stop;
    db = new PgBuddyClient(sql);

    await sql`DROP TABLE IF EXISTS linq_posts;`;
    await sql`DROP TABLE IF EXISTS linq_users;`;
    await sql`DROP TABLE IF EXISTS linq_mapped_users;`;
    await sql`
      CREATE TABLE linq_users (
        id INTEGER PRIMARY KEY,
        email TEXT NOT NULL,
        status TEXT NOT NULL,
        age INTEGER NOT NULL,
        active BOOLEAN NOT NULL,
        bonus INTEGER NULL,
        last_login TIMESTAMPTZ NULL
      )
    `;
    await sql`
      CREATE TABLE linq_posts (
        id INTEGER PRIMARY KEY,
        user_id INTEGER NOT NULL,
        published BOOLEAN NOT NULL,
        flagged BOOLEAN NOT NULL
      )
    `;
    await sql`
      CREATE TABLE linq_mapped_users (
        id INTEGER PRIMARY KEY,
        email TEXT NOT NULL,
        last_login TIMESTAMPTZ NULL
      )
    `;
  });

  afterAll(async () => {
    await sql`DROP TABLE IF EXISTS linq_posts;`;
    await sql`DROP TABLE IF EXISTS linq_users;`;
    await sql`DROP TABLE IF EXISTS linq_mapped_users;`;
    await stop();
  });

  beforeEach(async () => {
    await sql`DELETE FROM linq_posts;`;
    await sql`DELETE FROM linq_users;`;
    await sql`DELETE FROM linq_mapped_users;`;
    await sql`
      INSERT INTO linq_users (id, email, status, age, active, last_login)
      VALUES
        (1, 'ada@example.com', 'active', 30, TRUE, NULL),
        (2, 'grace@example.com', 'active', 17, TRUE, NOW()),
        (3, 'linus@corp.com', 'inactive', 45, FALSE, NULL),
        (4, 'alan@example.com', 'active', 40, FALSE, NOW())
    `;
    await sql`
      INSERT INTO linq_posts (id, user_id, published, flagged)
      VALUES
        (1, 1, TRUE, FALSE),
        (2, 1, FALSE, FALSE),
        (3, 2, TRUE, FALSE),
        (4, 3, TRUE, TRUE),
        (5, 4, FALSE, TRUE),
        (6, 99, TRUE, FALSE)
    `;
    await sql`
      INSERT INTO linq_mapped_users (id, email, last_login)
      VALUES
        (1, 'ada@example.com', NULL),
        (2, 'grace@example.com', NOW())
    `;
  });

  const users = () => db.table("linq_users", UserSchema);

  const posts = () => db.table("linq_posts", PostSchema);

  const usersWithPosts = () =>
    db.table("linq_users", UserSchema, {
      relations: {
        posts: {
          table: "linq_posts",
          schema: PostSchema,
          localKey: "id",
          foreignKey: "user_id",
          relation: "many",
        },
      },
    });

  test("filters with typed column methods", async () => {
    const rows = await users()
      .where((u) => u.status.eq("active").and(u.age.gte(18)))
      .orderBy([{ column: "id", direction: "ASC" }])
      .findMany();

    expect(rows.map((row) => row.id)).toEqual([1, 4]);
  });

  test("supports boolean columns directly and through methods", async () => {
    const direct = await users()
      .where((u) => u.active.eq(true))
      .orderBy([{ column: "id", direction: "ASC" }])
      .findMany();
    expect(direct.map((row) => row.id)).toEqual([1, 2]);

    const negative = await users()
      .where((u) => u.active.eq(false))
      .orderBy([{ column: "id", direction: "ASC" }])
      .findMany();
    expect(negative.map((row) => row.id)).toEqual([3, 4]);

    const negated = await users()
      .where((u) => u.active.not())
      .orderBy([{ column: "id", direction: "ASC" }])
      .findMany();
    expect(negated.map((row) => row.id)).toEqual([3, 4]);
  });

  test("handles nulls and empty sets", async () => {
    const nulls = await users()
      .where((u) => u.last_login.isNull())
      .orderBy([{ column: "id", direction: "ASC" }])
      .findMany();
    expect(nulls.map((row) => row.id)).toEqual([1, 3]);

    const eqNull = await users()
      .where((u) => u.last_login.eq(null))
      .orderBy([{ column: "id", direction: "ASC" }])
      .findMany();
    expect(eqNull.map((row) => row.id)).toEqual([1, 3]);

    const nonNull = await users()
      .where((u) => u.last_login.ne(null))
      .orderBy([{ column: "id", direction: "ASC" }])
      .findMany();
    expect(nonNull.map((row) => row.id)).toEqual([2, 4]);

    const none = await users()
      .where((u) => u.id.in([]))
      .findMany();
    expect(none).toHaveLength(0);

    const all = await users()
      .where((u) => u.id.notIn([]))
      .findMany();
    expect(all).toHaveLength(4);
  });

  test("supports text, sets, composition and negation", async () => {
    const contains = await users()
      .where((u) => u.email.contains("ADA"))
      .findMany();
    expect(contains).toHaveLength(0);

    const icontains = await users()
      .where((u) => u.email.icontains("ADA"))
      .findMany();
    expect(icontains.map((row) => row.id)).toEqual([1]);

    const starts = await users()
      .where((u) => u.email.startsWith("gr"))
      .findMany();
    expect(starts.map((row) => row.id)).toEqual([2]);

    const set = await users()
      .where((u) => u.id.in([1, 3]))
      .orderBy([{ column: "id", direction: "ASC" }])
      .findMany();
    expect(set.map((row) => row.id)).toEqual([1, 3]);

    const composed = await users()
      .where((u) => u.status.eq("inactive").or(u.age.gte(40)))
      .orderBy([{ column: "id", direction: "ASC" }])
      .findMany();
    expect(composed.map((row) => row.id)).toEqual([3, 4]);

    const negated = await users()
      .where((u) => u.status.eq("inactive").not())
      .orderBy([{ column: "id", direction: "ASC" }])
      .findMany();
    expect(negated.map((row) => row.id)).toEqual([1, 2, 4]);
  });

  test("defines empty and/or constants", async () => {
    const none = await users()
      .where(() => or())
      .findMany();
    expect(none).toHaveLength(0);

    const all = await users()
      .where(() => and())
      .findMany();
    expect(all).toHaveLength(4);
  });

  test("supports selector orderBy and projection", async () => {
    const rows = await users()
      .orderBy((u) => u.age)
      .thenByDescending((u) => u.id)
      .select((u) => ({ userId: u.id, email: u.email, age: u.age }))
      .findMany();

    expect(rows).toEqual([
      { userId: 2, email: "grace@example.com", age: 17 },
      { userId: 1, email: "ada@example.com", age: 30 },
      { userId: 4, email: "alan@example.com", age: 40 },
      { userId: 3, email: "linus@corp.com", age: 45 },
    ]);
  });

  test("supports any()", async () => {
    await expect(users().any((u) => u.status.eq("inactive"))).resolves.toBe(true);
    await expect(users().any((u) => u.id.in([]))).resolves.toBe(false);
  });

  test("supports all()", async () => {
    await expect(users().all((u) => u.age.gte(17))).resolves.toBe(true);
    await expect(users().all((u) => u.age.gte(18))).resolves.toBe(false);

    await expect(
      users()
        .where({ status: "inactive" })
        .all((u) => u.active.eq(false))
    ).resolves.toBe(true);
    await expect(
      users()
        .where({ status: "active" })
        .all((u) => u.active.eq(true))
    ).resolves.toBe(false);
  });

  test("supports relation quantifiers", async () => {
    const somePublished = await usersWithPosts()
      .where((u) => u.posts.any((p) => p.published.isTrue()))
      .orderBy((u) => u.id)
      .findMany();
    expect(somePublished.map((row) => row.id)).toEqual([1, 2, 3]);

    const nonePublished = await usersWithPosts()
      .where((u) => u.posts.none((p) => p.published.isTrue()))
      .orderBy((u) => u.id)
      .findMany();
    expect(nonePublished.map((row) => row.id)).toEqual([4]);

    const allPublished = await usersWithPosts()
      .where((u) => u.posts.all((p) => p.published.isTrue()))
      .orderBy((u) => u.id)
      .findMany();
    expect(allPublished.map((row) => row.id)).toEqual([2, 3]);

    const noneFlagged = await usersWithPosts()
      .where((u) => u.posts.none((p) => p.flagged.isTrue()))
      .orderBy((u) => u.id)
      .findMany();
    expect(noneFlagged.map((row) => row.id)).toEqual([1, 2]);
  });

  test("supports grouping and aggregates", async () => {
    const grouped = await users()
      .groupBy((u) => u.status)
      .select((g) => ({
        status: g.key,
        count: g.count(),
        totalAge: g.sum((u) => u.age),
        totalAgeInt: g.sumInt((u) => u.age),
      }))
      .findMany();

    expect(grouped).toEqual([
      { status: "active", count: 3, totalAge: "87", totalAgeInt: 87n },
      { status: "inactive", count: 1, totalAge: "45", totalAgeInt: 45n },
    ]);

    const filtered = await users()
      .groupBy((u) => u.status)
      .select((g) => ({ status: g.key, count: g.count() }))
      .having((r) => r.count.gt(1))
      .findMany();
    expect(filtered).toEqual([{ status: "active", count: 3 }]);

    const ordered = await users()
      .groupBy((u) => u.status)
      .select((g) => ({ status: g.key, count: g.count() }))
      .orderByDescending((r) => r.count)
      .findMany();
    expect(ordered.map((row) => row.status)).toEqual(["active", "inactive"]);

    const composite = await users()
      .groupBy((u) => ({ status: u.status, active: u.active }))
      .select((g) => ({ status: g.key.status, active: g.key.active, count: g.count() }))
      .findMany();
    expect(composite).toHaveLength(3);

    const projected = await users()
      .groupBy((u) => u.status)
      .select((g) => ({
        status: g.key,
        count: g.count(),
        totalAge: g.sum((u) => u.age),
        totalAgeInt: g.sumInt((u) => u.age),
      }))
      .having((r) => r.count.gt(1))
      .orderBy((r) => r.totalAgeInt.desc())
      .findMany();
    expect(projected).toEqual([{ status: "active", count: 3, totalAge: "87", totalAgeInt: 87n }]);
  });

  test("sumInt is bigint, nullable, and rejected before querying", async () => {
    const grouped = await users()
      .groupBy((u) => u.status)
      .select((g) => ({ status: g.key, bonus: g.sumInt((u) => u.bonus) }))
      .findMany();
    expect(grouped.every((row) => row.bonus === null)).toBe(true);

    const totals = await users().aggregate((a) => ({
      count: a.count(),
      total: a.sumInt((u) => u.age),
      totalText: a.sum((u) => u.age),
    }));
    expect(totals).toEqual({ count: 4, total: 132n, totalText: "132" });

    let sent = 0;
    const counted = new Proxy(sql, {
      apply(target, thisArg, args) {
        sent += 1;
        return Reflect.apply(target, thisArg, args);
      },
    }) as typeof sql;
    const countedDb = new PgBuddyClient(counted);
    expect(() =>
      countedDb
        .table("linq_users", FloatSchema)
        .groupBy((u) => u.status)
        .select((g) => ({ total: g.sumInt((u) => u.score) }))
    ).toThrow(/integer or bigint/);
    expect(sent).toBe(0);
  });

  test("whole-table aggregates return null over zero rows", async () => {
    const empty = await users()
      .where({ id: -1 })
      .aggregate((a) => ({
        count: a.count(),
        total: a.sumInt((u) => u.age),
        average: a.avg((u) => u.age),
      }));
    expect(empty).toEqual({ count: 0, total: null, average: null });
  });

  test("guards join-scope operands and mixed and/or calls", () => {
    expect(() =>
      users().innerJoin(posts().as("posts"), ({ linq_users, posts }) => {
        linq_users.id;
        return posts.id.eq(1);
      })
    ).toThrow(QueryError);

    expect(() =>
      users()
        .innerJoin(posts().as("posts"), ({ linq_users, posts }) => linq_users.id.eq(posts.user_id))
        .where(({ linq_users, posts }) => {
          linq_users.id;
          return posts.published.isTrue();
        })
    ).toThrow(QueryError);

    expect(() =>
      users().innerJoin(posts().as("posts"), ({ linq_users, posts }) => {
        const predicate = eq("id", 1);
        return (and as (...values: unknown[]) => unknown)(
          predicate,
          linq_users.id.eq(posts.user_id)
        ) as never;
      })
    ).toThrow(/cannot mix/i);
  });

  test("supports table-object joins", async () => {
    const rows = await users()
      .innerJoin(posts().as("posts"), ({ linq_users, posts }) => linq_users.id.eq(posts.user_id))
      .where(({ linq_users }) => linq_users.email.eq("ada@example.com"))
      .findMany();

    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.posts.published)).toEqual([true, false]);

    const aliased = await users()
      .innerJoin(posts().as("p"), ({ linq_users, p }) =>
        and(linq_users.id.eq(p.user_id), p.published.isTrue())
      )
      .where(({ linq_users }) => linq_users.email.eq("ada@example.com"))
      .findMany();
    expect(aliased).toHaveLength(1);
    expect(aliased[0]?.p.published).toBe(true);

    const scoped = await users()
      .innerJoin(posts().as("posts"), ({ linq_users, posts }) => linq_users.id.eq(posts.user_id))
      .where(({ posts }) => posts.published.isTrue())
      .orderBy(({ posts }) => posts.id)
      .findMany();
    expect(scoped.map((row) => row.posts.id)).toEqual([1, 3, 4]);

    const projected = await users()
      .innerJoin(posts().as("posts"), ({ linq_users, posts }) => linq_users.id.eq(posts.user_id))
      .where(({ linq_users }) => linq_users.email.eq("ada@example.com"))
      .orderBy(({ posts }) => posts.id.desc())
      .select(({ linq_users, posts }) => ({
        userId: linq_users.id,
        postId: posts.id,
        published: posts.published,
      }))
      .findMany();
    expect(projected).toEqual([
      { userId: 1, postId: 2, published: false },
      { userId: 1, postId: 1, published: true },
    ]);

    const rawJoin = await users()
      .innerJoin(
        posts().as("posts"),
        ({ linq_users, posts }) =>
          joinSql`${linq_users.id} = ${posts.user_id} AND ${posts.published} = ${true}`
      )
      .where(({ linq_users }) => linq_users.email.eq("ada@example.com"))
      .findMany();
    expect(rawJoin).toHaveLength(1);
    expect(rawJoin[0]?.posts.id).toBe(1);

    const right = await users()
      .rightJoin(posts().as("posts"), ({ linq_users, posts }) => linq_users.id.eq(posts.user_id))
      .where(({ posts }) => posts.user_id.eq(99))
      .findMany();
    expect(right).toHaveLength(1);
    expect(right[0]?.email).toBeNull();

    const full = await users()
      .fullJoin(posts().as("posts"), ({ linq_users, posts }) => linq_users.id.eq(posts.user_id))
      .findMany();
    expect(full).toHaveLength(6);

    const selfJoin = await users()
      .leftJoin(users().as("other"), ({ linq_users, other }) => linq_users.id.eq(other.id))
      .findMany();
    expect(selfJoin).toHaveLength(4);

    expect(() =>
      users().innerJoin(users(), ({ linq_users, other }) => linq_users.id.eq(other.id))
    ).toThrow(QueryError);
  });

  test("supports column sort terms", async () => {
    const rows = await users()
      .orderBy((u) => [u.active.desc(), u.id.desc()])
      .findMany();
    expect(rows.map((row) => row.id)).toEqual([2, 1, 4, 3]);

    const { text } = users()
      .orderBy((u) => [u.last_login.nullsLast(), u.id.desc()])
      .toSQL();
    expect(text).toContain("NULLS LAST");
    expect(text).toContain("DESC");
  });

  test("supports whereIf", async () => {
    const search: string | undefined = "ada";
    const filtered = await users()
      .whereIf(search, (u, value) => u.email.icontains(value))
      .whereIf(undefined, (u) => u.status.eq("inactive"))
      .whereIf(18, (u, value) => u.age.gte(value))
      .orderBy((u) => u.id)
      .findMany();
    expect(filtered.map((row) => row.id)).toEqual([1]);
  });

  test("supports reusable filters and dynamic lists", async () => {
    const isAdult = (u: RowProxy<User>) => u.age.gte(18);

    const adults = await users()
      .where(isAdult)
      .orderBy([{ column: "id", direction: "ASC" }])
      .findMany();
    expect(adults.map((row) => row.id)).toEqual([1, 3, 4]);

    const terms = ["ada", "linus"];
    const matched = await users()
      .where((u) => or(...terms.map((term) => u.email.icontains(term))))
      .orderBy([{ column: "id", direction: "ASC" }])
      .findMany();
    expect(matched.map((row) => row.id)).toEqual([1, 3]);
  });

  test("applies columnMap to lambda predicates", async () => {
    const mapped = db.table("linq_mapped_users", MappedUserSchema, {
      columnMap: { lastLogin: "last_login" },
    });

    const rows = await mapped
      .where((u) => u.lastLogin.isNull())
      .orderBy([{ column: "id", direction: "ASC" }])
      .findMany();
    expect(rows.map((row) => row.id)).toEqual([1]);
  });

  test("escapes LIKE wildcards and emits ESCAPE", () => {
    const { text, parameters } = users()
      .where((u) => u.email.contains("50%_\\"))
      .toSQL();

    expect(text).toContain("LIKE");
    expect(text).toContain("ESCAPE");
    expect(parameters).toContain("%50\\%\\_\\\\%");

    const insensitive = users()
      .where((u) => u.email.icontains("ADA"))
      .toSQL();
    expect(insensitive.text).toContain("ILIKE");
    expect(insensitive.text).toContain("ESCAPE");
  });

  test("rejects null elements in IN lists", () => {
    expect(() => users().where((u) => u.id.in([1, null as unknown as number]))).toThrow(QueryError);
  });

  describe("misuse guard", () => {
    test("catches && with a predicate on the left", () => {
      expect(() => users().where(((u) => u.age.gte(18) && u.active) as never)).toThrow(QueryError);
    });

    test("catches && with a boolean column on the left", () => {
      expect(() => users().where((u) => u.active && u.age.gte(18))).toThrow(QueryError);
    });

    test("rejects a bare boolean or || result at runtime", () => {
      expect(() => users().where(((u) => u.active) as never)).toThrow(QueryError);
      expect(() => users().where(((u) => u.active || u.age.gte(18)) as never)).toThrow(QueryError);
    });

    test("catches ! and non-predicate returns", () => {
      expect(() => users().where(((u) => !u.active) as never)).toThrow(QueryError);
    });

    test("catches stray column references", () => {
      expect(() =>
        users().where(((u) => {
          u.age;
          return u.status.eq("active");
        }) as never)
      ).toThrow(QueryError);
    });

    test("catches async callbacks", () => {
      expect(() => users().where((async (u) => u.status.eq("active")) as never)).toThrow(
        QueryError
      );
    });

    test("still validates free helpers inside a lambda", () => {
      expect(() =>
        users().where((u) => u.status.eq("active").and(eq("missing" as "id", 1)))
      ).toThrow(QueryError);
    });

    test("catches unknown columns", () => {
      expect(() =>
        users().where(((u) =>
          (u as unknown as { missing: { eq(value: number): unknown } }).missing.eq(1)) as never)
      ).toThrow(QueryError);
    });

    test("rejects mixed and/or chains", () => {
      expect(() =>
        users().where((u) => u.status.eq("active").and(u.age.gte(18)).or(u.status.eq("inactive")))
      ).toThrow(QueryError);
    });

    test("supports isTrue and isFalse", async () => {
      const active = await users()
        .where((u) => u.active.isTrue())
        .orderBy((u) => u.id)
        .findMany();
      expect(active.map((row) => row.id)).toEqual([1, 2]);

      const inactive = await users()
        .where((u) => u.active.isFalse())
        .orderBy((u) => u.id)
        .findMany();
      expect(inactive.map((row) => row.id)).toEqual([3, 4]);
    });

    test("allows predicates reused in the same lambda", async () => {
      const rows = await users()
        .where((u) => {
          const active = u.status.eq("active");
          return or(active.and(u.age.gte(18)), active.and(u.age.lt(18)));
        })
        .orderBy([{ column: "id", direction: "ASC" }])
        .findMany();

      expect(rows.map((row) => row.id)).toEqual([1, 2, 4]);
    });
  });
});
