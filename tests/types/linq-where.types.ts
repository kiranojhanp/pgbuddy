import { z } from "zod";
import type { PgBuddyClient, Predicate, RowProxy } from "../../src";

const UserSchema = z.object({
  id: z.number().int(),
  email: z.string(),
  status: z.enum(["active", "inactive"]),
  age: z.number().int(),
  active: z.boolean(),
  flag: z.boolean().nullable(),
  last_login: z.date().nullable(),
  created_at: z.date(),
});

type User = z.output<typeof UserSchema>;

declare const db: PgBuddyClient;
const users = db.table("users", UserSchema);

const q1 = users.where((u) => u.status.eq("active").and(u.age.gte(18)));
const q2 = users.where((u) => u.email.contains("ada").or(u.email.icontains("ADA")));
const q3 = users.where((u) => u.id.in([1, 2, 3]));
const q4 = users.where((u) => u.last_login.isNull());
const q5 = users.where((u) => u.active.eq(true));
const q6 = users.where((u) => u.active.eq(false));
const q7 = users.where((u) => u.active.not());
const q8 = users.where((u) => u.age.between(18, 65).not());
const q9 = users.where({ status: "active" });
const _all = [q1, q2, q3, q4, q5, q6, q7, q8, q9];

const isAdult = (u: RowProxy<User>): Predicate<User> => u.age.gte(18);
users.where(isAdult);

// Wrong operators and column kinds are rejected.
// @ts-expect-error - email is text, not ordered
users.where((u) => u.email.gt(5));
// @ts-expect-error - age is numeric, not text
users.where((u) => u.age.contains("1"));
// @ts-expect-error - last_login is nullable, but id is not
users.where((u) => u.id.isNull());
// @ts-expect-error - unknown column
users.where((u) => u.nope.eq(1));
// @ts-expect-error - in values must match the column type
users.where((u) => u.id.in(["one"]));
// @ts-expect-error - nullable boolean needs .eq(true)
users.where((u) => u.flag);
// @ts-expect-error - boolean columns are not bare predicates
users.where((u) => u.active);
// @ts-expect-error - || returns a boolean column, not a predicate
users.where((u) => u.active || u.age.gte(18));
// @ts-expect-error - nullable date is not a predicate
users.where((u) => u.last_login);
// @ts-expect-error - numeric column is not a predicate
users.where((u) => u.age);
// @ts-expect-error - callback must return a predicate
users.where((u) => u.email);

const ordered = users.orderBy((u) => u.age).thenByDescending((u) => u.id);
const _ordered = ordered;

const selected = users
  .select((u) => ({ id: u.id, signedUp: u.created_at, isActive: u.active }))
  .findMany();
const _selected: Promise<Array<{ id: number; signedUp: Date; isActive: boolean }>> = selected;

const anyResult: Promise<boolean> = users.any((u) => u.age.gte(18));
const _any = anyResult;

// @ts-expect-error - selectors must return a column, not a computed number
users.orderBy((u) => u.age + 1);
// @ts-expect-error - projection values must be columns
users.select((u) => ({ value: u.age + 1 }));

const PostSchema = z.object({
  id: z.number().int(),
  user_id: z.number().int(),
  published: z.boolean(),
});

const usersWithPosts = db.table("users", UserSchema, {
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

usersWithPosts.where((u) => u.posts.some((p) => p.published.eq(true)));
usersWithPosts.where((u) => u.posts.none());
usersWithPosts.where((u) => u.posts.every((p) => p.published.eq(true)));

// @ts-expect-error - comments is not a declared relation
usersWithPosts.where((u) => u.comments.some());
// @ts-expect-error - relation predicate must match the related row
usersWithPosts.where((u) => u.posts.some((p) => p.email.eq("x")));

const posts = db.table("posts", PostSchema);

usersWithPosts.innerJoin(posts.as("posts"), (u, p) => u.id.eq(p.user_id));
usersWithPosts.innerJoin(
  posts.as("posts"),
  (u) => u.id,
  (p) => p.user_id
);
const joined = usersWithPosts.leftJoin(posts.as("posts"), (u, p) => u.id.eq(p.user_id)).findMany();
const _joined: Promise<Array<User & { posts: z.output<typeof PostSchema> | null }>> = joined;

// @ts-expect-error - key selectors must have comparable types
usersWithPosts.innerJoin(
  posts.as("posts"),
  (u) => u.email,
  (p) => p.user_id
);
usersWithPosts.innerJoin(
  posts.as("posts"),
  // @ts-expect-error - unknown source column
  (u) => u.missing,
  (p) => p.user_id
);

const selectedJoin = usersWithPosts
  .innerJoin(posts.as("posts"), (u, p) => u.id.eq(p.user_id))
  .select((u, p) => ({ id: u.id, published: p.published }))
  .findMany();
const _selectedJoin: Promise<Array<{ id: number; published: boolean }>> = selectedJoin;

const rightJoined = usersWithPosts
  .rightJoin(posts.as("posts"), (u, p) => u.id.eq(p.user_id))
  .findMany();
declare const rightRow: Awaited<typeof rightJoined>[number];
const _rightEmail: string | null = rightRow.email;
const _rightPost: z.output<typeof PostSchema> = rightRow.posts;

const fullJoined = usersWithPosts
  .fullJoin(posts.as("posts"), (u, p) => u.id.eq(p.user_id))
  .findMany();
declare const fullRow: Awaited<typeof fullJoined>[number];
const _fullEmail: string | null = fullRow.email;
const _fullPost: z.output<typeof PostSchema> | null = fullRow.posts;

const groupedStatus = users
  .groupBy((u) => u.status)
  .having((g) => g.count().gt(1))
  .select((g) => ({ status: g.key, count: g.count(), totalAge: g.sum((u) => u.age) }))
  .findMany();
const _groupedStatus: Promise<Array<{ status: string; count: number; totalAge: string }>> =
  groupedStatus;

const groupedComposite = users
  .groupBy((u) => ({ status: u.status, active: u.active }))
  .select((g) => ({ status: g.key.status, active: g.key.active, count: g.count() }))
  .findMany();
const _groupedComposite: Promise<Array<{ status: string; active: boolean; count: number }>> =
  groupedComposite;

// @ts-expect-error - unknown aggregate alias in HAVING
users.groupBy((u) => u.status).having((g) => g.missing().gt(1));
