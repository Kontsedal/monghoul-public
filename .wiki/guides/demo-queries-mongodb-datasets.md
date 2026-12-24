---
title: Demo queries for MongoDB: the other databases, for charts
type: guide
covers:
  - docker/docker-compose.demo.yml @20588b7afd2d
edges:
  - {type: part-of, target: demo-queries.md}
  - {type: related, target: demo-queries-mongodb.md}
last_verified: 2026-12-22
confidence: high
---

# Demo queries for MongoDB: the other databases, for charts

Finds and aggregations for `company_hr`, `analytics`, `blog_cms`, `iot_sensors`, `geo_places`,
`gaming` and `reference_data`. Select the database of the heading, then run. A comment says which
chart a result suits. The shop data is on [demo-queries-mongodb](demo-queries-mongodb.md).

The trap: the seed counts its dates back from `DEMO_REF_DATE` in `scripts/lib/demoSeeds/random.ts`,
not from today. A query for the last days answers fewer rows as that date ages, then none. Put
`DEMO_REF_DATE` in place of `Date.now()`.

## company_hr

### Basic Finds

```js
// Engineering department, sorted by salary
db.collection('employees').find({
  department: 'Engineering',
  isActive: true
}).sort({ 'salary.base': -1 })
```

```js
// Employees with a specific skill (array query)
db.collection('employees').find({ skills: 'TypeScript' }).sort({ level: 1 })
```

```js
// Active projects with critical priority
db.collection('projects').find({
  status: 'active',
  priority: 'critical'
}).sort({ budget: -1 })
```

```js
// Remote employees
db.collection('employees').find({ 'office.city': 'Remote', isActive: true })
```

### Aggregation Pipelines

```js
// Headcount and avg salary by department (great for Bar chart)
db.collection('employees').aggregate([
  { $match: { isActive: true } },
  { $group: {
    _id: '$department',
    headcount: { $sum: 1 },
    avgSalary: { $avg: '$salary.base' },
    avgPerformance: { $avg: '$performanceScore' }
  }},
  { $sort: { headcount: -1 } }
])
```

```js
// Salary distribution by level (great for Bar chart)
db.collection('employees').aggregate([
  { $match: { isActive: true } },
  { $group: {
    _id: '$level',
    count: { $sum: 1 },
    avgSalary: { $avg: '$salary.base' },
    minSalary: { $min: '$salary.base' },
    maxSalary: { $max: '$salary.base' }
  }},
  { $sort: { avgSalary: 1 } }
])
```

```js
// Skills frequency — most common skills (great for Bar chart)
db.collection('employees').aggregate([
  { $match: { isActive: true } },
  { $unwind: '$skills' },
  { $group: { _id: '$skills', count: { $sum: 1 } } },
  { $sort: { count: -1 } },
  { $limit: 15 }
])
```

```js
// Office distribution (great for Pie chart)
db.collection('employees').aggregate([
  { $match: { isActive: true } },
  { $group: {
    _id: '$office.city',
    count: { $sum: 1 },
    avgSalary: { $avg: '$salary.base' }
  }},
  { $sort: { count: -1 } }
])
```

```js
// Hires per month over time (great for Line chart)
db.collection('employees').aggregate([
  { $group: {
    _id: {
      year: { $year: '$hireDate' },
      month: { $month: '$hireDate' }
    },
    hires: { $sum: 1 }
  }},
  { $sort: { '_id.year': 1, '_id.month': 1 } },
  { $project: {
    _id: 0,
    date: { $dateFromParts: { year: '$_id.year', month: '$_id.month', day: 1 } },
    hires: 1
  }}
])
```

```js
// Average hours worked per day, last 30 days (great for Line chart)
db.collection('attendance').aggregate([
  { $match: { date: { $gte: new Date(Date.now() - 30 * 86400000) } } },
  { $group: {
    _id: '$date',
    avgHours: { $avg: '$hoursWorked' },
    totalRecords: { $sum: 1 }
  }},
  { $sort: { _id: 1 } }
])
```

```js
// Attendance status breakdown (great for Pie chart)
db.collection('attendance').aggregate([
  { $group: { _id: '$status', count: { $sum: 1 } } },
  { $sort: { count: -1 } }
])
```

```js
// Project budget utilization
db.collection('projects').aggregate([
  { $match: { status: { $in: ['active', 'completed'] } } },
  { $addFields: {
    utilizationPct: {
      $round: [{ $multiply: [{ $divide: ['$spent', '$budget'] }, 100] }, 1]
    }
  }},
  { $sort: { utilizationPct: -1 } },
  { $project: { name: 1, department: 1, budget: 1, spent: 1, utilizationPct: 1, status: 1 } }
])
```

```js
// Employee → manager lookup (demonstrates $lookup with self-referencing collection)
db.collection('employees').aggregate([
  { $match: { department: 'Engineering', isActive: true, manager: { $ne: null } } },
  { $lookup: {
    from: 'employees',
    localField: 'manager',
    foreignField: '_id',
    as: 'managerInfo'
  }},
  { $unwind: '$managerInfo' },
  { $project: {
    firstName: 1, lastName: 1, level: 1,
    'salary.base': 1,
    managerName: { $concat: ['$managerInfo.firstName', ' ', '$managerInfo.lastName'] },
    managerLevel: '$managerInfo.level'
  }},
  { $sort: { 'salary.base': -1 } }
])
```

---

## analytics

### Basic Finds

```js
// Recent page views from mobile devices
db.collection('page_views').find({
  device: 'mobile',
  timestamp: { $gte: new Date(Date.now() - 7 * 86400000) }
}).sort({ timestamp: -1 }).limit(100)
```

```js
// Error events with status codes
db.collection('events').find({
  type: 'error',
  'properties.code': { $gte: 500 }
}).sort({ timestamp: -1 })
```

```js
// Purchase events
db.collection('events').find({ type: 'purchase' }).sort({ timestamp: -1 })
```

### Aggregation Pipelines

```js
// Daily page views over time (great for Line/Area chart)
db.collection('page_views').aggregate([
  { $group: {
    _id: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp' } },
    views: { $sum: 1 },
    uniqueSessions: { $addToSet: '$sessionId' },
    avgDuration: { $avg: '$duration' }
  }},
  { $addFields: { uniqueVisitors: { $size: '$uniqueSessions' } } },
  { $project: { uniqueSessions: 0 } },
  { $sort: { _id: 1 } }
])
```

```js
// Traffic by country (great for Bar chart)
db.collection('page_views').aggregate([
  { $group: { _id: '$country', views: { $sum: 1 } } },
  { $sort: { views: -1 } }
])
```

```js
// Browser market share (great for Pie chart)
db.collection('page_views').aggregate([
  { $group: { _id: '$browser', count: { $sum: 1 } } },
  { $sort: { count: -1 } }
])
```

```js
// Device breakdown (great for Pie chart)
db.collection('page_views').aggregate([
  { $group: { _id: '$device', count: { $sum: 1 } } },
  { $sort: { count: -1 } }
])
```

```js
// Campaign performance — views and avg engagement (great for Bar chart)
db.collection('page_views').aggregate([
  { $match: { campaign: { $ne: null } } },
  { $group: {
    _id: '$campaign',
    views: { $sum: 1 },
    avgDuration: { $avg: '$duration' },
    avgScrollDepth: { $avg: '$scrollDepth' }
  }},
  { $sort: { views: -1 } }
])
```

```js
// Hourly traffic pattern (great for Line chart)
db.collection('page_views').aggregate([
  { $group: {
    _id: { $hour: '$timestamp' },
    views: { $sum: 1 }
  }},
  { $sort: { _id: 1 } },
  { $project: { _id: 0, hour: '$_id', views: 1 } }
])
```

```js
// Page popularity ranking (great for Bar chart)
db.collection('page_views').aggregate([
  { $group: {
    _id: '$page',
    views: { $sum: 1 },
    avgDuration: { $avg: '$duration' },
    avgScrollDepth: { $avg: '$scrollDepth' }
  }},
  { $sort: { views: -1 } }
])
```

```js
// Conversion funnel trend — daily conversion rate (great for Line chart)
db.collection('conversion_funnel').aggregate([
  { $sort: { date: 1 } },
  { $project: {
    _id: 0,
    date: 1,
    visits: '$steps.visit',
    signups: '$steps.signup_start',
    subscribed: '$steps.subscribed',
    conversionRate: 1,
    source: 1
  }}
])
```

```js
// Event type distribution (great for Pie chart)
db.collection('events').aggregate([
  { $group: { _id: '$type', count: { $sum: 1 } } },
  { $sort: { count: -1 } }
])
```

```js
// Error breakdown by HTTP code (great for Bar chart)
db.collection('events').aggregate([
  { $match: { type: 'error' } },
  { $group: {
    _id: '$properties.code',
    count: { $sum: 1 },
    pages: { $addToSet: '$page' }
  }},
  { $sort: { count: -1 } }
])
```

---

## blog_cms

### Basic Finds

```js
// Published articles sorted by views
db.collection('articles').find({ status: 'published' }).sort({ 'stats.views': -1 }).limit(20)
```

```js
// Articles tagged with 'React'
db.collection('articles').find({ 'tags.name': 'React', status: 'published' }).sort({ publishedAt: -1 })
```

```js
// Featured articles
db.collection('articles').find({ isFeatured: true, status: 'published' }).sort({ 'stats.views': -1 })
```

```js
// Full-text search across articles
db.collection('articles').find({ $text: { $search: 'dolor amet' } })
```

```js
// Unapproved comments (moderation queue)
db.collection('comments').find({ isApproved: false }).sort({ createdAt: -1 })
```

### Aggregation Pipelines

```js
// Top authors by total views (great for Bar chart)
db.collection('articles').aggregate([
  { $match: { status: 'published' } },
  { $group: {
    _id: '$authorName',
    articles: { $sum: 1 },
    totalViews: { $sum: '$stats.views' },
    totalLikes: { $sum: '$stats.likes' },
    avgReadTime: { $avg: '$stats.readTime' }
  }},
  { $sort: { totalViews: -1 } }
])
```

```js
// Tag popularity (great for Bar chart)
db.collection('articles').aggregate([
  { $match: { status: 'published' } },
  { $unwind: '$tags' },
  { $group: {
    _id: '$tags.name',
    articles: { $sum: 1 },
    totalViews: { $sum: '$stats.views' }
  }},
  { $sort: { articles: -1 } },
  { $limit: 15 }
])
```

```js
// Articles with comment counts ($lookup)
db.collection('articles').aggregate([
  { $match: { status: 'published' } },
  { $lookup: {
    from: 'comments',
    localField: '_id',
    foreignField: 'articleId',
    as: 'comments'
  }},
  { $addFields: {
    commentCount: { $size: '$comments' },
    approvedComments: {
      $size: { $filter: { input: '$comments', as: 'c', cond: { $eq: ['$$c.isApproved', true] } } }
    }
  }},
  { $project: { comments: 0, body: 0 } },
  { $sort: { commentCount: -1 } },
  { $limit: 20 }
])
```

```js
// Content pipeline — article status distribution (great for Pie chart)
db.collection('articles').aggregate([
  { $group: { _id: '$status', count: { $sum: 1 } } },
  { $sort: { count: -1 } }
])
```

```js
// Publishing trend by month (great for Line chart)
db.collection('articles').aggregate([
  { $match: { publishedAt: { $ne: null } } },
  { $group: {
    _id: { $dateToString: { format: '%Y-%m', date: '$publishedAt' } },
    published: { $sum: 1 },
    avgViews: { $avg: '$stats.views' }
  }},
  { $sort: { _id: 1 } }
])
```

```js
// Comment thread depth — replies per article
db.collection('comments').aggregate([
  { $group: {
    _id: '$articleId',
    total: { $sum: 1 },
    topLevel: { $sum: { $cond: [{ $eq: ['$parentId', null] }, 1, 0] } },
    replies: { $sum: { $cond: [{ $ne: ['$parentId', null] }, 1, 0] } }
  }},
  { $sort: { total: -1 } },
  { $limit: 10 }
])
```

---

## iot_sensors

### Basic Finds

```js
// All online devices sorted by battery level
db.collection('devices').find({ status: 'online' }).sort({ battery: 1 })
```

```js
// Devices with low battery
db.collection('devices').find({ battery: { $lt: 30 }, status: 'online' }).sort({ battery: 1 })
```

```js
// Recent critical alerts
db.collection('alerts').find({
  severity: 'critical',
  acknowledged: false
}).sort({ createdAt: -1 })
```

```js
// Degraded quality readings
db.collection('readings').find({ quality: { $ne: 'good' } }).sort({ timestamp: -1 })
```

### Aggregation Pipelines

```js
// Average temperature over time per hour (great for Line chart)
db.collection('readings').aggregate([
  { $match: { type: 'temperature' } },
  { $group: {
    _id: { $dateToString: { format: '%Y-%m-%d %H:00', date: '$timestamp' } },
    avgTemp: { $avg: '$value' },
    minTemp: { $min: '$value' },
    maxTemp: { $max: '$value' },
    readings: { $sum: 1 }
  }},
  { $sort: { _id: 1 } }
])
```

```js
// Sensor type distribution (great for Pie chart)
db.collection('devices').aggregate([
  { $group: {
    _id: '$type',
    count: { $sum: 1 },
    avgBattery: { $avg: '$battery' },
    onlineCount: { $sum: { $cond: [{ $eq: ['$status', 'online'] }, 1, 0] } }
  }},
  { $sort: { count: -1 } }
])
```

```js
// Current values per sensor type — latest reading
db.collection('readings').aggregate([
  { $sort: { timestamp: -1 } },
  { $group: {
    _id: '$type',
    latestValue: { $first: '$value' },
    latestUnit: { $first: '$unit' },
    latestTime: { $first: '$timestamp' },
    avgValue: { $avg: '$value' }
  }},
  { $sort: { _id: 1 } }
])
```

```js
// Alert severity distribution (great for Pie chart)
db.collection('alerts').aggregate([
  { $group: { _id: '$severity', count: { $sum: 1 } } },
  { $sort: { count: -1 } }
])
```

```js
// Alerts per device — which sensors trigger the most (great for Bar chart)
db.collection('alerts').aggregate([
  { $group: {
    _id: '$deviceName',
    alertCount: { $sum: 1 },
    critical: { $sum: { $cond: [{ $eq: ['$severity', 'critical'] }, 1, 0] } },
    unacknowledged: { $sum: { $cond: [{ $eq: ['$acknowledged', false] }, 1, 0] } }
  }},
  { $sort: { alertCount: -1 } },
  { $limit: 15 }
])
```

```js
// Readings per location (great for Bar chart)
db.collection('readings').aggregate([
  { $lookup: {
    from: 'devices',
    localField: 'deviceId',
    foreignField: '_id',
    as: 'device'
  }},
  { $unwind: '$device' },
  { $group: {
    _id: '$device.location.name',
    readings: { $sum: 1 },
    avgValue: { $avg: '$value' }
  }},
  { $sort: { readings: -1 } }
])
```

---

## geo_places

### Basic Finds

```js
// Top-rated restaurants
db.collection('places').find({
  type: 'restaurant',
  isPermanentlyClosed: false
}).sort({ rating: -1 }).limit(20)
```

```js
// Budget-friendly places
db.collection('places').find({ priceRange: '$', isVerified: true }).sort({ rating: -1 })
```

```js
// Places with wifi and pet-friendly
db.collection('places').find({
  amenities: { $all: ['wifi', 'pet_friendly'] }
}).sort({ rating: -1 })
```

```js
// Text search for places
db.collection('places').find({ $text: { $search: 'coffee brew' } })
```

### Aggregation Pipelines

```js
// Places by neighborhood (great for Bar chart)
db.collection('places').aggregate([
  { $match: { isPermanentlyClosed: false } },
  { $group: {
    _id: '$address.neighborhood',
    count: { $sum: 1 },
    avgRating: { $avg: '$rating' },
    avgReviews: { $avg: '$reviewCount' }
  }},
  { $sort: { count: -1 } }
])
```

```js
// Place type breakdown (great for Pie chart)
db.collection('places').aggregate([
  { $match: { isPermanentlyClosed: false } },
  { $group: { _id: '$type', count: { $sum: 1 }, avgRating: { $avg: '$rating' } } },
  { $sort: { count: -1 } }
])
```

```js
// Price range distribution per type (great for Stacked Bar chart)
db.collection('places').aggregate([
  { $match: { isPermanentlyClosed: false } },
  { $group: {
    _id: { type: '$type', price: '$priceRange' },
    count: { $sum: 1 }
  }},
  { $sort: { '_id.type': 1, '_id.price': 1 } }
])
```

```js
// Most common amenities (great for Bar chart)
db.collection('places').aggregate([
  { $unwind: '$amenities' },
  { $group: { _id: '$amenities', count: { $sum: 1 } } },
  { $sort: { count: -1 } }
])
```

```js
// Geospatial — find places near Union Square (lat 37.788, lng -122.407)
db.collection('places').find({
  location: {
    $near: {
      $geometry: { type: 'Point', coordinates: [-122.407, 37.788] },
      $maxDistance: 1000
    }
  }
}).limit(10)
```

---

## gaming

### Basic Finds

```js
// Top players by XP
db.collection('players').find({ isBanned: false }).sort({ xp: -1 }).limit(25)
```

```js
// Diamond+ ranked players in EU
db.collection('players').find({
  rank: { $in: ['Diamond', 'Master', 'Grandmaster'] },
  region: 'EU'
}).sort({ xp: -1 })
```

```js
// Players who main Mage with legendary items
db.collection('players').find({
  mainHero: 'Mage',
  'inventory.rarity': 'legendary'
}).sort({ level: -1 })
```

```js
// Recent tournament matches
db.collection('matches').find({ mode: 'tournament' }).sort({ startedAt: -1 }).limit(20)
```

```js
// Leaderboard — top 50
db.collection('leaderboard').find().sort({ rating: -1 }).limit(50)
```

### Aggregation Pipelines

```js
// Players per rank tier (great for Bar chart)
db.collection('players').aggregate([
  { $match: { isBanned: false } },
  { $group: { _id: '$rank', count: { $sum: 1 }, avgLevel: { $avg: '$level' } } },
  { $sort: { avgLevel: 1 } }
])
```

```js
// Hero pick rates across all matches (great for Bar chart)
db.collection('matches').aggregate([
  { $project: { allPlayers: { $concatArrays: ['$team1', '$team2'] } } },
  { $unwind: '$allPlayers' },
  { $group: { _id: '$allPlayers.hero', picks: { $sum: 1 } } },
  { $sort: { picks: -1 } }
])
```

```js
// Average match stats by hero (great for Scatter chart — damage vs healing)
db.collection('matches').aggregate([
  { $project: { allPlayers: { $concatArrays: ['$team1', '$team2'] } } },
  { $unwind: '$allPlayers' },
  { $group: {
    _id: '$allPlayers.hero',
    avgDamage: { $avg: '$allPlayers.damage' },
    avgHealing: { $avg: '$allPlayers.healing' },
    avgKills: { $avg: '$allPlayers.kills' },
    avgDeaths: { $avg: '$allPlayers.deaths' },
    matches: { $sum: 1 }
  }},
  { $sort: { avgDamage: -1 } }
])
```

```js
// Regional player distribution (great for Pie chart)
db.collection('players').aggregate([
  { $group: { _id: '$region', count: { $sum: 1 }, avgXP: { $avg: '$xp' } } },
  { $sort: { count: -1 } }
])
```

```js
// Win rate by map (great for Bar chart)
db.collection('matches').aggregate([
  { $group: {
    _id: '$map',
    total: { $sum: 1 },
    team1Wins: { $sum: { $cond: [{ $eq: ['$winner', 'team1'] }, 1, 0] } },
    team2Wins: { $sum: { $cond: [{ $eq: ['$winner', 'team2'] }, 1, 0] } },
    draws: { $sum: { $cond: [{ $eq: ['$winner', 'draw'] }, 1, 0] } },
    avgDuration: { $avg: '$duration' }
  }},
  { $sort: { total: -1 } }
])
```

```js
// Item rarity distribution across all players (great for Pie chart)
db.collection('players').aggregate([
  { $unwind: '$inventory' },
  { $group: { _id: '$inventory.rarity', count: { $sum: 1 } } },
  { $sort: { count: -1 } }
])
```

```js
// Leaderboard win-rate distribution (great for Scatter chart — rating vs winRate)
db.collection('leaderboard').find(
  {},
  { projection: { username: 1, rating: 1, winRate: 1, wins: 1, losses: 1, region: 1 } }
).sort({ rating: -1 })
```

## reference_data

```js
// All countries sorted by population
db.collection('countries').find().sort({ population: -1 })
```

```js
// Countries by continent (great for Pie chart)
db.collection('countries').aggregate([
  { $group: {
    _id: '$continent',
    countries: { $sum: 1 },
    totalPopulation: { $sum: '$population' }
  }},
  { $sort: { totalPopulation: -1 } }
])
```

```js
// Server error codes
db.collection('error_codes').find({ category: 'server' })
```

```js
// App config — all settings
db.collection('config').find().sort({ key: 1 })
```
