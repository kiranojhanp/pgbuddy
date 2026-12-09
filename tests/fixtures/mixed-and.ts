import { z } from "zod";
import { and, eq, type PgBuddyClient } from "../../src";

const UserSchema = z.object({ id: z.number().int(), email: z.string() });
const PostSchema = z.object({ id: z.number().int(), user_id: z.number().int() });

declare const db: PgBuddyClient;
const users = db.table("users", UserSchema);
const posts = db.table("posts", PostSchema);

users.innerJoin(posts, ({ users, posts }) => and(eq("id", 1), users.id.eq(posts.user_id)));
