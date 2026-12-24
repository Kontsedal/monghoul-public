export interface SnippetDefault {
  id: string;
  name: string;
  description: string;
  code: string;
  order: number;
  isDefaultQuery: boolean;
}

const defaultSnippets: SnippetDefault[] = [
  {
    id: 'find-all',
    name: 'Find All',
    description: 'Find all documents with limit',
    code: `db.collection('{{collectionName}}')
  .find({})
  .project({})
  .sort({ _id: -1 })
  .limit(100)`,
    order: 0,
    isDefaultQuery: true
  },
  {
    id: 'insert-one',
    name: 'Insert Document',
    description: 'Insert a single document with faker data',
    code: `db.collection('{{collectionName}}')
  .insertOne({
    name: faker.person.fullName(),
    email: faker.internet.email(),
    createdAt: dayjs().toDate()
  })`,
    order: 1,
    isDefaultQuery: false
  },
  {
    id: 'insert-many',
    name: 'Insert Many',
    description: 'Insert multiple documents with faker data',
    code: `db.collection('{{collectionName}}')
  .insertMany([
    { name: faker.person.fullName(), email: faker.internet.email(), createdAt: dayjs().toDate() },
    { name: faker.person.fullName(), email: faker.internet.email(), createdAt: dayjs().toDate() }
  ])`,
    order: 2,
    isDefaultQuery: false
  },
  {
    id: 'update-many',
    name: 'Update Many',
    description: 'Update multiple documents',
    code: `db.collection('{{collectionName}}')
  .updateMany(
    { status: 'pending' },
    { $set: { status: 'processed', processedAt: dayjs().toDate() } }
  )`,
    order: 3,
    isDefaultQuery: false
  },
  {
    id: 'delete-many',
    name: 'Delete Many',
    description: 'Delete documents older than 90 days',
    code: `db.collection('{{collectionName}}')
  .deleteMany({ createdAt: { $lt: dayjs().subtract(90, 'day').toDate() } })`,
    order: 4,
    isDefaultQuery: false
  },
  {
    id: 'find-one-and-update',
    name: 'Find and Update',
    description: 'Find one document and update it atomically',
    code: `db.collection('{{collectionName}}')
  .findOneAndUpdate(
    { email: 'user@example.com' },
    { $set: { lastLogin: dayjs().toDate() } },
    { returnDocument: 'after' }
  )`,
    order: 5,
    isDefaultQuery: false
  },
  {
    id: 'date-range',
    name: 'Date Range',
    description: 'Filter by date range using luxon',
    code: `db.collection('{{collectionName}}')
  .find({
    createdAt: {
      $gte: luxon.DateTime.now().minus({ days: 7 }).toJSDate(),
      $lte: luxon.DateTime.now().toJSDate()
    }
  })
  .sort({ createdAt: -1 })
  .limit(100)`,
    order: 6,
    isDefaultQuery: false
  },
  {
    id: 'text-search',
    name: 'Text Search',
    description: 'Full-text search (requires text index)',
    code: `db.collection('{{collectionName}}')
  .find({ $text: { $search: 'search terms' } })
  .project({ score: { $meta: 'textScore' } })
  .sort({ score: { $meta: 'textScore' } })
  .limit(20)`,
    order: 7,
    isDefaultQuery: false
  },
  {
    id: 'regex-search',
    name: 'Regex Search',
    description: 'Search with regular expression',
    code: `db.collection('{{collectionName}}')
  .find({ name: { $regex: 'pattern', $options: 'i' } })
  .project({ name: 1 })
  .limit(100)`,
    order: 8,
    isDefaultQuery: false
  },
  {
    id: 'exists-check',
    name: 'Field Exists',
    description: 'Find documents where field exists or is missing',
    code: `db.collection('{{collectionName}}')
  .find({ email: { $exists: true } })
  .limit(100)`,
    order: 9,
    isDefaultQuery: false
  },
  {
    id: 'group-by',
    name: 'Group By',
    description: 'Group and count by field',
    code: `db.collection('{{collectionName}}')
  .aggregate([
    { $match: {} },
    { $group: { _id: '$status', count: { $sum: 1 } } },
    { $sort: { count: -1 } },
    { $limit: 100 }
  ])`,
    order: 10,
    isDefaultQuery: false
  },
  {
    id: 'lookup',
    name: 'Lookup (Join)',
    description: 'Join with another collection',
    code: `db.collection('{{collectionName}}')
  .aggregate([
    { $match: {} },
    { $lookup: { from: 'related', localField: 'userId', foreignField: '_id', as: 'user' } },
    { $limit: 50 }
  ])`,
    order: 11,
    isDefaultQuery: false
  },
  {
    id: 'unwind',
    name: 'Unwind Array',
    description: 'Flatten array field and group',
    code: `db.collection('{{collectionName}}')
  .aggregate([
    { $match: {} },
    { $unwind: '$tags' },
    { $group: { _id: '$tags', count: { $sum: 1 } } },
    { $sort: { count: -1 } },
    { $limit: 100 }
  ])`,
    order: 12,
    isDefaultQuery: false
  },
  {
    id: 'facet',
    name: 'Facet',
    description: 'Multiple aggregation pipelines in one',
    code: `db.collection('{{collectionName}}')
  .aggregate([
    { $match: {} },
    {
      $facet: {
        byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
        total: [{ $count: 'count' }]
      }
    }
  ])`,
    order: 13,
    isDefaultQuery: false
  },
  {
    id: 'bucket',
    name: 'Bucket',
    description: 'Group values into ranges',
    code: `db.collection('{{collectionName}}')
  .aggregate([
    { $match: {} },
    {
      $bucket: {
        groupBy: '$price',
        boundaries: [0, 10, 50, 100, 500],
        default: 'other',
        output: { count: { $sum: 1 } }
      }
    }
  ])`,
    order: 14,
    isDefaultQuery: false
  },
  {
    id: 'sample',
    name: 'Random Sample',
    description: 'Get random documents',
    code: `db.collection('{{collectionName}}')
  .aggregate([
    { $match: {} },
    { $sample: { size: 10 } }
  ])`,
    order: 15,
    isDefaultQuery: false
  },
  {
    id: 'aggregate-project',
    name: 'Aggregate with Project',
    description: 'Aggregation with field projection',
    code: `db.collection('{{collectionName}}')
  .aggregate([
    { $match: {} },
    { $project: { name: 1, email: 1, _id: 0 } },
    { $limit: 100 }
  ])`,
    order: 16,
    isDefaultQuery: false
  }
];

export function getDefaultSnippets(): SnippetDefault[] {
  return defaultSnippets.map((s) => ({ ...s }));
}
