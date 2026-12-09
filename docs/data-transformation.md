# Case transformation and column mapping

PgBuddy has two distinct mapping mechanisms. They solve different problems and
can be used together.

- **postgres.js transforms** rename keys on the connection: snake_case database
  columns become camelCase application keys (or another casing).
- **PgBuddy `columnMap`** maps individual schema fields to database columns for
  one table, relation, or join.
- **PgBuddy `columnCodecs`** encode and decode values for individual fields.

## postgres.js transforms

Configure transforms on the `Sql` instance before creating the client:

```typescript
// db.ts
import postgres from "postgres";
import { PgBuddyClient } from "pgbuddy";

const sql = postgres({
  host: "localhost",
  database: "mydb",
  transform: postgres.camel, // snake_case <-> camelCase
});

const db = new PgBuddyClient(sql);

export { sql, db };
```

Available postgres.js transforms:

```typescript
postgres({ transform: postgres.camel }); // snake_case <-> camelCase
postgres({ transform: postgres.pascal }); // snake_case <-> PascalCase
postgres({ transform: postgres.kebab }); // snake_case <-> kebab-case
postgres({ transform: postgres.toCamel }); // database -> application
postgres({ transform: postgres.fromCamel }); // application -> database
```

When a transform is enabled, the PgBuddy schema should use the transformed
casing because postgres.js rewrites keys before PgBuddy sees them:

```typescript
const UserProfileSchema = z.object({
  userId: z.number().int(),
  firstName: z.string(),
  lastName: z.string(),
});

const userProfiles = db.table("user_profiles", UserProfileSchema);
```

## PgBuddy columnMap

Use `columnMap` when the schema field and database column differ but you do not
want a connection-wide transform:

```typescript
const UserSchema = z.object({
  id: z.number().int(),
  fullName: z.string(),
  createdAt: z.date(),
});

const users = db.table("users", UserSchema, {
  columnMap: {
    fullName: "full_name",
    createdAt: "created_at",
  },
});
```

`columnMap` applies everywhere PgBuddy touches that table: reads, writes,
filters, ordering, cursors, aggregates, and grouping. Relations accept their own
`columnMap`, and join targets carry their column map with them.

## PgBuddy columnCodecs

Use `columnCodecs` for per-field serialization:

```typescript
const SettingsSchema = z.object({
  id: z.number().int(),
  preferences: z.object({ theme: z.string() }),
});

const settings = db.table("settings", SettingsSchema, {
  columnCodecs: {
    preferences: {
      encode: (value) => JSON.stringify(value),
      decode: (value) => JSON.parse(String(value)),
    },
  },
});
```

Codecs are applied after database values are read and before values are sent.

## Choosing between them

- Use a postgres.js transform when the whole connection follows one casing
  convention.
- Use `columnMap` when only some fields differ, or when one table needs a
  different mapping.
- Use `columnCodecs` when a value needs serialization, not renaming.
