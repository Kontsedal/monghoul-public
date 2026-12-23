---
title: Demo queries for MongoDB: the shop data, scripts and explain plans
type: guide
covers:
  - docker/docker-compose.demo.yml @20588b7afd2d
  - scripts/lib/demoSeeds/shop.ts @4a4ea2136564
edges:
  - {type: part-of, target: demo-queries.md}
  - {type: related, target: demo-queries-mongodb-datasets.md}
  - {type: related, target: ../flows/query-execution.md}
last_verified: 2026-12-22
confidence: high
---

# Demo queries for MongoDB: the shop data, scripts and explain plans

Queries against `ecommerce` and `shop`, script examples and explain plan demos, on
`mongodb://localhost:27099`. Each is ready to paste into a query tab: select the database that the
heading or the comment names, then run. The other databases are on
[demo-queries-mongodb-datasets](demo-queries-mongodb-datasets.md).

The trap: the seed counts its dates back from `DEMO_REF_DATE` in `scripts/lib/demoSeeds/random.ts`,
not from today. A query for the last days or months answers fewer rows as that date ages, then
none. Put `DEMO_REF_DATE` in place of today.

## ecommerce

### Basic Finds

```js
// All active products sorted by rating (shows sorting, nested fields, type badges)
db.collection('products').find({ isActive: true }).sort({ 'rating.average': -1 }).limit(50)
```

```js
// Low-stock products using the partial index
db.collection('products').find({ stock: { $lt: 10 } }).sort({ stock: 1 })
```

```js
// Platinum customers who spent over $5,000
db.collection('customers').find({
  tier: 'platinum',
  totalSpent: { $gt: 5000 }
}).sort({ totalSpent: -1 })
```

```js
// Orders by status with date range (last 6 months)
db.collection('orders').find({
  status: 'delivered',
  createdAt: { $gte: new Date(Date.now() - 180 * 86400000) }
}).sort({ createdAt: -1 }).limit(100)
```

```js
// Text search across product names and descriptions
db.collection('products').find({ $text: { $search: 'handmade premium' } })
```

```js
// Products with a specific tag (array query)
db.collection('products').find({ tags: 'bestseller', isActive: true }).sort({ 'rating.average': -1 })
```

```js
// Reviews — 5 stars, verified purchases, most helpful first
db.collection('reviews').find({
  rating: 5,
  isVerifiedPurchase: true
}).sort({ helpfulVotes: -1 }).limit(25)
```

### Aggregation Pipelines

```js
// Revenue by payment method (great for Pie chart)
db.collection('orders').aggregate([
  { $match: { status: { $in: ['confirmed', 'shipped', 'delivered'] } } },
  { $group: {
    _id: '$payment.method',
    totalRevenue: { $sum: '$total' },
    orderCount: { $sum: 1 },
    avgOrderValue: { $avg: '$total' }
  }},
  { $sort: { totalRevenue: -1 } }
])
```

```js
// Monthly revenue trend (great for Line/Area chart)
db.collection('orders').aggregate([
  { $match: { status: { $ne: 'cancelled' } } },
  { $group: {
    _id: {
      year: { $year: '$createdAt' },
      month: { $month: '$createdAt' }
    },
    revenue: { $sum: '$total' },
    orders: { $sum: 1 },
    avgOrder: { $avg: '$total' }
  }},
  { $sort: { '_id.year': 1, '_id.month': 1 } },
  { $project: {
    _id: 0,
    date: { $dateFromParts: { year: '$_id.year', month: '$_id.month', day: 1 } },
    revenue: { $round: ['$revenue', 2] },
    orders: 1,
    avgOrder: { $round: ['$avgOrder', 2] }
  }}
])
```

```js
// Top 10 products by total units sold ($lookup + $unwind)
db.collection('orders').aggregate([
  { $unwind: '$items' },
  { $group: {
    _id: '$items.productId',
    productName: { $first: '$items.productName' },
    totalSold: { $sum: '$items.quantity' },
    revenue: { $sum: '$items.total' }
  }},
  { $sort: { totalSold: -1 } },
  { $limit: 10 }
])
```

```js
// Customer order history with $lookup
db.collection('customers').aggregate([
  { $match: { tier: 'platinum' } },
  { $lookup: {
    from: 'orders',
    localField: '_id',
    foreignField: 'customerId',
    as: 'orders'
  }},
  { $addFields: {
    recentOrders: { $size: '$orders' },
    lifetimeRevenue: { $sum: '$orders.total' }
  }},
  { $project: { orders: 0 } },
  { $sort: { lifetimeRevenue: -1 } },
  { $limit: 20 }
])
```

```js
// Category performance breakdown (great for Bar chart)
db.collection('products').aggregate([
  { $match: { isActive: true } },
  { $group: {
    _id: '$categoryName',
    productCount: { $sum: 1 },
    avgPrice: { $avg: '$finalPrice' },
    avgRating: { $avg: '$rating.average' },
    totalStock: { $sum: '$stock' }
  }},
  { $sort: { productCount: -1 } }
])
```

```js
// Order status distribution (great for Pie chart)
db.collection('orders').aggregate([
  { $group: { _id: '$status', count: { $sum: 1 } } },
  { $sort: { count: -1 } }
])
```

```js
// Price distribution buckets (great for Bar chart)
db.collection('products').aggregate([
  { $match: { isActive: true } },
  { $bucket: {
    groupBy: '$finalPrice',
    boundaries: [0, 25, 50, 100, 200, 500],
    default: '500+',
    output: {
      count: { $sum: 1 },
      avgRating: { $avg: '$rating.average' },
      products: { $push: '$name' }
    }
  }}
])
```

```js
// Inventory movements by warehouse (great for Stacked Bar chart)
db.collection('inventory_logs').aggregate([
  { $group: {
    _id: { warehouse: '$warehouse', type: '$type' },
    totalChange: { $sum: '$quantityChange' },
    count: { $sum: 1 }
  }},
  { $sort: { '_id.warehouse': 1 } }
])
```

```js
// Customer tier breakdown with spend stats (great for Bar chart)
db.collection('customers').aggregate([
  { $group: {
    _id: '$tier',
    count: { $sum: 1 },
    avgSpent: { $avg: '$totalSpent' },
    maxSpent: { $max: '$totalSpent' },
    totalSpent: { $sum: '$totalSpent' }
  }},
  { $sort: { totalSpent: -1 } }
])
```

```js
// $facet — multiple summaries in one query
db.collection('orders').aggregate([
  { $facet: {
    byStatus: [
      { $group: { _id: '$status', count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ],
    byPayment: [
      { $group: { _id: '$payment.method', total: { $sum: '$total' } } },
      { $sort: { total: -1 } }
    ],
    recentLargeOrders: [
      { $match: { total: { $gt: 500 } } },
      { $sort: { createdAt: -1 } },
      { $limit: 5 },
      { $project: { orderNumber: 1, total: 1, status: 1, createdAt: 1 } }
    ]
  }}
])
```

### Write Operations

```js
// Insert a new product (triggers $jsonSchema validation — moderate/warn)
db.collection('products').insertOne({
  name: 'Demo Widget',
  sku: 'DEMO1234',
  description: 'A test product inserted from Monghoul',
  categoryId: ObjectId(),
  price: 29.99,
  finalPrice: 29.99,
  discountPercent: 0,
  currency: 'USD',
  stock: 100,
  tags: ['new'],
  rating: { average: 0, count: 0 },
  isActive: true,
  isFeatured: false,
  createdAt: new Date(),
  updatedAt: new Date()
})
```

```js
// Bulk update — mark all zero-stock products as inactive
db.collection('products').updateMany(
  { stock: 0, isActive: true },
  { $set: { isActive: false, updatedAt: new Date() } }
)
```

```js
// Delete cancelled orders older than 6 months
db.collection('orders').deleteMany({
  status: 'cancelled',
  createdAt: { $lt: new Date(Date.now() - 180 * 86400000) }
})
```

## shop

The showcase film's database: 8 collections and 12 references, every one Verified by a Database
Map scan. Scan it first (right-click `shop`, then Database Map), and the ids in these results link.

### Following the featured chain

```js
// The newest order. Its customerId links to Maya Lindqvist, whose referral.customerId links to
// Tomás Reyes, whose referral.customerId links to Aiko Tanaka.
db.collection('orders').find({ orderNumber: 'SH-24817' })
```

```js
// A product, its leaf category, the category's parent and the root (Headphones, Audio, Electronics)
db.collection('products').aggregate([
  { $match: { name: 'Studio monitor headphones' } },
  { $graphLookup: { from: 'categories', startWith: '$categoryId', connectFromField: 'parentId',
    connectToField: '_id', as: 'path', depthField: 'depth' } }
])
```

### The references the map finds

```js
// Who referred whom: customers with a referral, and the customer behind it
db.collection('customers').aggregate([
  { $match: { referral: { $exists: true } } },
  { $lookup: { from: 'customers', localField: 'referral.customerId', foreignField: '_id', as: 'referrer' } },
  { $unwind: '$referrer' },
  { $project: { name: 1, 'referral.code': 1, referrer: '$referrer.name' } },
  { $limit: 20 }
])
```

```js
// An embedded reference: each shipment carries its customer's _id and name
db.collection('shipments').find({ status: 'in_transit' }, { projection: { orderId: 1, customer: 1, carrier: 1 } })
```

## Multi-Line Scripts (sandbox)

These use `return` for multi-statement scripts. The comment at the top of each script names its database.

```js
// sandbox database: generate and insert documents using Faker
const docs = Array.from({ length: 20 }, () => ({
  name: faker.person.fullName(),
  email: faker.internet.email(),
  company: faker.company.name(),
  phone: faker.phone.number(),
  address: {
    street: faker.location.streetAddress(),
    city: faker.location.city(),
    country: faker.location.country()
  },
  registeredAt: faker.date.past(),
  score: Math.floor(Math.random() * 100)
}))
return db.collection('scratch_pad').insertMany(docs)
```

```js
// ecommerce database: use Lodash to transform query results
const orders = await db.collection('orders').find({ status: 'delivered' }).limit(500).toArray()
const grouped = _.groupBy(orders, 'payment.method')
return _.mapValues(grouped, (items) => ({
  count: items.length,
  totalRevenue: _.sumBy(items, 'total'),
  avgOrder: _.meanBy(items, 'total')
}))
```

```js
// ecommerce database: use dayjs for date calculations
const thirtyDaysAgo = dayjs().subtract(30, 'day').toDate()
const recentOrders = await db.collection('orders')
  .find({ createdAt: { $gte: thirtyDaysAgo } })
  .sort({ createdAt: -1 })
  .limit(50)
  .toArray()
return recentOrders.map(o => ({
  orderNumber: o.orderNumber,
  total: o.total,
  daysAgo: dayjs().diff(dayjs(o.createdAt), 'day'),
  status: o.status
}))
```

```js
// analytics database: use luxon for timezone-aware date formatting
const now = luxon.DateTime.now()
const events = await db.collection('events')
  .find({ type: 'purchase' })
  .sort({ timestamp: -1 })
  .limit(20)
  .toArray()
return events.map(e => ({
  amount: e.properties.amount,
  plan: e.properties.plan,
  time: luxon.DateTime.fromJSDate(e.timestamp).toRelative(),
  localTime: luxon.DateTime.fromJSDate(e.timestamp).setZone('America/New_York').toFormat('ff')
}))
```

## Explain Plan Demos

Run these and click the **Explain** button to see execution plan details.

### Indexed query (should show IXSCAN)

```js
// ecommerce database — uses the { sku: 1 } unique index
db.collection('products').find({ sku: 'DEMO1234' })
```

```js
// ecommerce database — uses the { tags: 1 } index
db.collection('products').find({ tags: 'bestseller' }).sort({ 'rating.average': -1 })
```

### Collection scan (should show COLLSCAN)

```js
// ecommerce database — no index on description field
db.collection('products').find({ description: { $regex: /premium/i } })
```

```js
// company_hr database — no index on title field
db.collection('employees').find({ title: { $regex: /engineer/i } })
```
