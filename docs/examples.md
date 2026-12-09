# Examples

These examples assume `db` is a `PgBuddyClient` instance. See the [Introduction](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/introduction.md) for setup.

```typescript
import postgres from 'postgres';
import { z } from 'zod';
import { eq, PgBuddyClient } from 'pgbuddy';

const sql = postgres(process.env.DATABASE_URL!);
const db = new PgBuddyClient(sql);

const UserSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  email: z.string().email(),
  status: z.enum(['active', 'inactive']),
  last_login: z.date().nullable(),
  created_at: z.date(),
  updated_at: z.date()
});

type User = z.infer<typeof UserSchema>;
type UserInput = z.input<typeof UserSchema>;

const userTable = db.table('users', UserSchema);
```

## User management

```typescript
async function createUser(
  userData: Omit<UserInput, 'id' | 'created_at' | 'updated_at'>
) {
  // Column lists are only for write-side RETURNING projections.
  return userTable.select(['id', 'email']).create(userData);
}

async function deactivateInactiveUsers(daysInactive: number) {
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - daysInactive);

  return userTable
    .where((u) => u.last_login.lt(cutoffDate).and(u.status.eq('active')))
    .update({ status: 'inactive' });
}

async function searchUsers(query: string) {
  return userTable
    .where((u) => u.name.contains(query))
    .orderBy((u) => u.name)
    .findMany();
}
```

## Blog posts

```typescript
const PostSchema = z.object({
  id: z.number().int(),
  title: z.string(),
  content: z.string(),
  author_id: z.number().int(),
  status: z.enum(['draft', 'published', 'archived']),
  publish_date: z.date().nullable(),
  created_at: z.date()
});

type Post = z.infer<typeof PostSchema>;

const postTable = db.table('posts', PostSchema);

async function createDraft(authorId: number, title: string, content: string) {
  return postTable.create({
    author_id: authorId,
    title,
    content,
    status: 'draft',
    publish_date: null
  });
}

async function publishPost(postId: number) {
  return postTable
    .where((u) => u.id.eq(postId))
    .update({
      status: 'published',
      publish_date: new Date()
    });
}

async function getPublishedPosts(page: number, pageSize: number) {
  return postTable
    .where((u) => u.status.eq('published'))
    .orderBy((u) => u.publish_date.desc())
    .take(pageSize)
    .skip((page - 1) * pageSize)
    .findMany();
}

async function getPublishedPostsPage(page: number, pageSize: number) {
  const { rows, total } = await postTable
    .where((u) => u.status.eq('published'))
    .orderBy((u) => u.publish_date.desc())
    .take(pageSize)
    .skip((page - 1) * pageSize)
    .findManyAndCount();

  return {
    rows,
    total,
    page,
    pageSize,
    pageCount: Math.ceil(total / pageSize),
  };
}

async function getPost(id: number) {
  const findPost = postTable
    .where((u) => u.id.eq(db.param<number>('id')))
    .prepareParams<{ id: number }>();

  return findPost({ id });
}

async function getAuthorDashboard(authorId: number) {
  return db.batch([
    postTable.where((u) => u.author_id.eq(authorId)).findMany(),
    postTable.where((u) => u.author_id.eq(authorId)).count(),
  ]);
}

async function streamPublishedPosts() {
  const controller = new AbortController();
  const batches: Array<Array<Post>> = [];

  for await (const batch of postTable
    .where((u) => u.status.eq('published'))
    .signal(controller.signal)
    .stream(100)) {
    batches.push(batch);
  }

  return batches;
}

async function explainPublishedQuery() {
  return postTable.where((u) => u.status.eq('published')).explain({
    analyze: false,
    format: 'text',
  });
}
```

## Order processing

```typescript
const OrderSchema = z.object({
  id: z.number().int(),
  customer_id: z.number().int(),
  status: z.enum(['pending', 'processing', 'shipped', 'delivered', 'cancelled']),
  total_amount: z.number(),
  created_at: z.date(),
  updated_at: z.date(),
  shipping_address: z.string(),
  tracking_number: z.string().nullable()
});

type Order = z.infer<typeof OrderSchema>;

const orderTable = db.table('orders', OrderSchema);

async function createOrder(customerId: number, amount: number, shippingAddress: string) {
  return orderTable.create({
    customer_id: customerId,
    status: 'pending',
    total_amount: amount,
    shipping_address: shippingAddress,
    tracking_number: null
  });
}

async function updateOrderStatus(orderId: number, status: Order['status'], trackingNumber?: string) {
  return orderTable
    .where((o) => o.id.eq(orderId))
    .update({
      status,
      tracking_number: trackingNumber || null,
      updated_at: new Date()
    });
}

async function getCustomerOrders(customerId: number, status?: Order['status']) {
  return orderTable
    .where((o) => o.customer_id.eq(customerId))
    .whereIf(status, (o, value) => o.status.eq(value))
    .orderBy((o) => o.created_at.desc())
    .findMany();
}

async function getPendingShipments() {
  return orderTable
    .where((o) => o.status.eq('processing'))
    .orderBy((o) => o.created_at)
    .findMany();
}
```

## Inventory

```typescript
const ProductSchema = z.object({
  id: z.number().int(),
  sku: z.string(),
  name: z.string(),
  description: z.string(),
  price: z.number(),
  stock_quantity: z.number().int(),
  low_stock_threshold: z.number().int(),
  last_restock_date: z.date()
});

type Product = z.infer<typeof ProductSchema>;

const productTable = db.table('products', ProductSchema);

async function updateStock(productId: number, quantity: number) {
  return productTable
    .where((u) => u.id.eq(productId))
    .update({
      stock_quantity: quantity,
      last_restock_date: new Date()
    });
}

async function getLowStockProducts() {
  return productTable
    .whereRaw(sql`stock_quantity <= low_stock_threshold`)
    .orderBy((u) => u.stock_quantity)
    .findMany();
}

async function searchProducts(query: string) {
  return productTable
    .where((u) => u.name.icontains(query))
    .orderBy((u) => u.name)
    .findMany();
}
```

## Event logging

```typescript
const EventLogSchema = z.object({
  id: z.number().int(),
  event_type: z.string(),
  severity: z.enum(['info', 'warning', 'error']),
  message: z.string(),
  metadata: z.record(z.string(), z.any()),
  timestamp: z.date()
});

type EventLog = z.infer<typeof EventLogSchema>;

const eventLogTable = db.table('event_logs', EventLogSchema);

async function logEvent(
  eventType: string,
  severity: EventLog['severity'],
  message: string,
  metadata: Record<string, any> = {}
) {
  return eventLogTable.create({
    event_type: eventType,
    severity,
    message,
    metadata,
    timestamp: new Date()
  });
}

async function getPremiumEvents() {
  return eventLogTable
    .where((u) => u.metadata.jsonContains({ tier: 'premium' }))
    .orderBy((u) => u.timestamp.desc())
    .findMany();
}

async function getRecentErrors(hours: number = 24) {
  const cutoff = new Date();
  cutoff.setHours(cutoff.getHours() - hours);

  return eventLogTable
    .where((u) => u.severity.eq('error').and(u.timestamp.gt(cutoff)))
    .orderBy((u) => u.timestamp.desc())
    .findMany();
}

async function getEventStats(startDate: Date, endDate: Date) {
  return eventLogTable
    .where((u) => u.timestamp.gte(startDate).and(u.timestamp.lte(endDate)))
    .orderBy((u) => [u.event_type, u.severity])
    .findMany();
}
```

## Assets: arrays and JSONB

```typescript
const AssetSchema = z.object({
  id: z.number().int(),
  tags: z.array(z.string()),
  metadata: z.record(z.string(), z.unknown()),
});

const assets = db.table('assets', AssetSchema);

async function getTaggedAssets(tag: string) {
  return assets.where((u) => u.tags.arrayContains([tag])).findMany();
}

async function getPremiumAssets() {
  return assets.where((u) => u.metadata.jsonContains({ tier: 'premium' })).findMany();
}
```

## Relationships, joins, and grouped reports

```typescript
const PostSchema = z.object({
  id: z.number().int(),
  user_id: z.number().int(),
  title: z.string(),
  published: z.boolean(),
  created_at: z.date(),
});

const users = db.table('users', UserSchema, {
  relations: {
    posts: {
      table: 'posts',
      schema: PostSchema,
      localKey: 'id',
      foreignKey: 'user_id',
      relation: 'many',
    },
  },
});

// Relation refinements use the compact RelationBuilder.
const authors = await users
  .include('posts', (posts) => posts.where(eq('published', true)).take(3))
  .withCount('posts', (posts) => posts.where(eq('published', true)))
  .findMany();

// Narrow join with a typed nested row
const posts = db.table('posts', PostSchema);

const rows = await users
  .innerJoin(posts, ({ users, posts }) => users.id.eq(posts.user_id))
  .where(({ posts }) => posts.published.isTrue())
  .findMany();

// Grouped aggregate
const perAuthor = await posts
  .groupBy((p) => p.user_id)
  .select((g) => ({ user_id: g.key, count: g.count() }))
  .having((r) => r.count.gt(1))
  .findMany();
```

For error handling, see [Error types](https://github.com/kiranojhanp/pgbuddy/blob/master/docs/api-reference.md#error-types) in the API reference.
