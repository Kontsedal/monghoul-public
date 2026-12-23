export interface StageDefinition {
  operator: string;
  label: string;
  description: string;
  category: 'filter' | 'transform' | 'group' | 'join' | 'output' | 'other';
  template: string;
  destructive?: boolean;
  /** Minimum MongoDB server version required (e.g. "4.2") */
  minVersion?: string;
}

/** Compare two semver-like version strings. Returns true if `current` >= `required`. */
export function meetsMinVersion(current: string, required: string): boolean {
  const parse = (v: string) => v.split('.').map(Number);
  const c = parse(current);
  const r = parse(required);
  for (let i = 0; i < Math.max(c.length, r.length); i++) {
    const cv = c[i] ?? 0;
    const rv = r[i] ?? 0;
    if (cv > rv) return true;
    if (cv < rv) return false;
  }
  return true;
}

/**
 * The stage families, which name the stage picker's groups. A family has no colour: a dot in the
 * MongoDB value-type colours would make the string-type colour mean Filter and Sort here and a
 * string value in the result views.
 */
export const STAGE_CATEGORIES = {
  filter: { label: 'Filter & Sort' },
  transform: { label: 'Transform' },
  group: { label: 'Group & Aggregate' },
  join: { label: 'Join & Combine' },
  output: { label: 'Output' },
  other: { label: 'Other' }
} as const;

export const STAGE_DEFINITIONS: StageDefinition[] = [
  {
    operator: '$match',
    label: '$match',
    description: 'Filter documents by conditions',
    category: 'filter',
    template: '{\n  \n}'
  },
  {
    operator: '$sort',
    label: '$sort',
    description: 'Sort documents by fields',
    category: 'filter',
    template: '{\n  \n}'
  },
  {
    operator: '$limit',
    label: '$limit',
    description: 'Limit number of documents',
    category: 'filter',
    template: '20'
  },
  {
    operator: '$skip',
    label: '$skip',
    description: 'Skip a number of documents',
    category: 'filter',
    template: '0'
  },
  {
    operator: '$sample',
    label: '$sample',
    description: 'Randomly select documents',
    category: 'filter',
    template: '{ size: 10 }'
  },
  {
    operator: '$redact',
    label: '$redact',
    description: 'Restrict document content by access level',
    category: 'filter',
    template:
      '{\n  $cond: {\n    if: { $eq: ["$level", "public"] },\n    then: "$$DESCEND",\n    else: "$$PRUNE"\n  }\n}'
  },

  {
    operator: '$project',
    label: '$project',
    description: 'Include, exclude, or reshape fields',
    category: 'transform',
    template: '{\n  \n}'
  },
  {
    operator: '$addFields',
    label: '$addFields',
    description: 'Add computed fields to documents',
    category: 'transform',
    template: '{\n  \n}'
  },
  {
    operator: '$set',
    label: '$set',
    description: 'Add or update fields (alias for $addFields)',
    category: 'transform',
    template: '{\n  \n}',
    minVersion: '4.2'
  },
  {
    operator: '$unset',
    label: '$unset',
    description: 'Remove fields from documents',
    category: 'transform',
    template: '["field1", "field2"]',
    minVersion: '4.2'
  },
  {
    operator: '$unwind',
    label: '$unwind',
    description: 'Deconstruct an array into separate documents',
    category: 'transform',
    template: '{\n  path: "$arrayField",\n  preserveNullAndEmptyArrays: true\n}'
  },
  {
    operator: '$replaceRoot',
    label: '$replaceRoot',
    description: 'Replace document with a sub-document',
    category: 'transform',
    template: '{\n  newRoot: "$subdocument"\n}'
  },
  {
    operator: '$replaceWith',
    label: '$replaceWith',
    description: 'Replace document with an expression result',
    category: 'transform',
    template: '"$subdocument"',
    minVersion: '4.2'
  },

  {
    operator: '$group',
    label: '$group',
    description: 'Group documents and apply accumulators',
    category: 'group',
    template: '{\n  _id: "$field",\n  count: { $sum: 1 }\n}'
  },
  {
    operator: '$count',
    label: '$count',
    description: 'Count the number of documents',
    category: 'group',
    template: '"total"'
  },
  {
    operator: '$sortByCount',
    label: '$sortByCount',
    description: 'Group by value and sort by count descending',
    category: 'group',
    template: '"$field"'
  },
  {
    operator: '$bucket',
    label: '$bucket',
    description: 'Categorize documents into fixed buckets',
    category: 'group',
    template:
      '{\n  groupBy: "$field",\n  boundaries: [0, 50, 100, 200, 500],\n  default: "Other",\n  output: {\n    count: { $sum: 1 },\n    total: { $sum: "$amount" }\n  }\n}'
  },
  {
    operator: '$bucketAuto',
    label: '$bucketAuto',
    description: 'Auto-categorize documents into equal-sized buckets',
    category: 'group',
    template: '{\n  groupBy: "$field",\n  buckets: 5\n}'
  },
  {
    operator: '$facet',
    label: '$facet',
    description: 'Run multiple pipelines on the same data',
    category: 'group',
    template:
      '{\n  "byCategory": [\n    { $sortByCount: "$category" }\n  ],\n  "totalCount": [\n    { $count: "count" }\n  ]\n}'
  },

  {
    operator: '$lookup',
    label: '$lookup',
    description: 'Left outer join with another collection',
    category: 'join',
    template:
      '{\n  from: "collection",\n  localField: "_id",\n  foreignField: "refId",\n  as: "joined"\n}'
  },
  {
    operator: '$graphLookup',
    label: '$graphLookup',
    description: 'Recursive graph traversal (tree/hierarchy)',
    category: 'join',
    template:
      '{\n  from: "collection",\n  startWith: "$parentId",\n  connectFromField: "parentId",\n  connectToField: "_id",\n  as: "ancestors",\n  maxDepth: 5\n}'
  },
  {
    operator: '$unionWith',
    label: '$unionWith',
    description: 'Combine documents from another collection',
    category: 'join',
    template: '{\n  coll: "otherCollection"\n}',
    minVersion: '4.4'
  },

  {
    operator: '$out',
    label: '$out',
    description: 'Write results to a collection (replaces)',
    category: 'output',
    template: '"outputCollection"',
    destructive: true
  },
  {
    operator: '$merge',
    label: '$merge',
    description: 'Merge results into a collection (upsert)',
    category: 'output',
    template:
      '{\n  into: "targetCollection",\n  on: "_id",\n  whenMatched: "merge",\n  whenNotMatched: "insert"\n}',
    destructive: true,
    minVersion: '4.2'
  },

  {
    operator: '$setWindowFields',
    label: '$setWindowFields',
    description: 'Window functions (running totals, ranks, moving averages)',
    category: 'other',
    template:
      '{\n  partitionBy: "$category",\n  sortBy: { date: 1 },\n  output: {\n    runningTotal: {\n      $sum: "$amount",\n      window: { documents: ["unbounded", "current"] }\n    }\n  }\n}',
    minVersion: '5.0'
  },
  {
    operator: '$densify',
    label: '$densify',
    description: 'Fill gaps in time series or numeric sequences',
    category: 'other',
    template:
      '{\n  field: "date",\n  range: {\n    step: 1,\n    unit: "day",\n    bounds: "full"\n  }\n}',
    minVersion: '5.1'
  },
  {
    operator: '$fill',
    label: '$fill',
    description: 'Fill missing field values (interpolate or carry forward)',
    category: 'other',
    template: '{\n  sortBy: { date: 1 },\n  output: {\n    value: { method: "linear" }\n  }\n}',
    minVersion: '5.3'
  },
  {
    operator: '$geoNear',
    label: '$geoNear',
    description: 'Find documents near a geographic point',
    category: 'other',
    template:
      '{\n  near: { type: "Point", coordinates: [-73.98, 40.76] },\n  distanceField: "distance",\n  maxDistance: 5000,\n  spherical: true\n}'
  },

  {
    operator: '$search',
    label: '$search',
    description: 'Atlas full-text search with scoring and highlighting',
    category: 'filter',
    template:
      '{\n  index: "default",\n  text: {\n    query: "search term",\n    path: "fieldName"\n  }\n}'
  },
  {
    operator: '$vectorSearch',
    label: '$vectorSearch',
    description: 'Atlas vector similarity search (KNN)',
    category: 'filter',
    template:
      '{\n  index: "vector_index",\n  path: "embedding",\n  queryVector: [0.1, 0.2, 0.3],\n  numCandidates: 100,\n  limit: 10\n}'
  },
  {
    operator: '$searchMeta',
    label: '$searchMeta',
    description: 'Return Atlas Search metadata (facets, count) without documents',
    category: 'group',
    template:
      '{\n  index: "default",\n  facet: {\n    operator: { text: { query: "term", path: "field" } },\n    facets: {\n      categoryFacet: { type: "string", path: "category" }\n    }\n  }\n}'
  },
  {
    operator: '$collStats',
    label: '$collStats',
    description: 'Collection-level storage and query statistics',
    category: 'other',
    template: '{\n  storageStats: {},\n  count: {},\n  queryExecStats: {}\n}'
  },
  {
    operator: '$indexStats',
    label: '$indexStats',
    description: 'Usage statistics for each index',
    category: 'other',
    template: '{}'
  },
  {
    operator: '$documents',
    label: '$documents',
    description: 'Generate documents from literal expressions',
    category: 'other',
    template: '[\n  { field: "value" }\n]',
    minVersion: '7.0'
  },
  {
    operator: '$changeStream',
    label: '$changeStream',
    description: 'Open a change stream cursor for real-time events',
    category: 'other',
    template: '{\n  fullDocument: "updateLookup"\n}'
  },
  {
    operator: '$changeStreamSplitLargeEvent',
    label: '$changeStreamSplitLargeEvent',
    description: 'Split change events larger than 16 MB into fragments',
    category: 'other',
    template: '{}',
    minVersion: '7.0'
  },
  {
    operator: '$rankFusion',
    label: '$rankFusion',
    description: 'Combine search pipelines by reciprocal rank',
    category: 'join',
    template:
      '{\n  input: {\n    pipelines: {\n      vector: [\n        { $vectorSearch: { index: "idx", path: "embedding", queryVector: [], numCandidates: 100, limit: 20 } }\n      ],\n      text: [\n        { $search: { index: "idx", text: { query: "term", path: "title" } } },\n        { $limit: 20 }\n      ]\n    }\n  },\n  combination: { weights: { vector: 0.7, text: 0.3 } }\n}',
    minVersion: '8.0'
  },
  {
    operator: '$scoreFusion',
    label: '$scoreFusion',
    description: 'Combine search pipelines by normalized score',
    category: 'join',
    template:
      '{\n  input: {\n    pipelines: {\n      vector: [\n        { $vectorSearch: { index: "idx", path: "embedding", queryVector: [], numCandidates: 100, limit: 20 } }\n      ]\n    },\n    normalization: "sigmoid"\n  },\n  combination: { method: "avg", weights: { vector: 1 } }\n}',
    minVersion: '8.2'
  },
  {
    operator: '$score',
    label: '$score',
    description: 'Compute a score and attach it as metadata',
    category: 'transform',
    template: '{\n  score: { $multiply: ["$rating", 2] },\n  normalization: "sigmoid"\n}',
    minVersion: '8.2'
  },
  {
    operator: '$listSearchIndexes',
    label: '$listSearchIndexes',
    description: 'List the Atlas Search indexes on this collection',
    category: 'other',
    template: '{}',
    minVersion: '7.0'
  },
  {
    operator: '$planCacheStats',
    label: '$planCacheStats',
    description: 'Show cached query plans for this collection',
    category: 'other',
    template: '{}'
  }
];

/**
 * Stages this builder deliberately does NOT offer.
 *
 * Every one of them is a `db.aggregate()` stage — they run against a DATABASE, and several only
 * against `admin`. The builder assembles a `db.collection(...).aggregate()` pipeline, so dropping
 * one of these in would produce a pipeline that cannot run at all. They are still offered in the
 * query editor, where the user writes the call themselves and can write `db.aggregate(...)`.
 *
 * `src/renderer/editor/mongodb/__tests__/operatorCoverage.client.test.ts` reads this list, so a stage listed here
 * is an exclusion on the record rather than an omission nobody noticed.
 */
export const DATABASE_LEVEL_STAGES = new Set([
  '$currentOp',
  '$listClusterCatalog',
  '$listLocalSessions',
  '$listSampledQueries',
  '$listSessions',
  '$querySettings',
  '$queryStats',
  '$shardedDataDistribution'
]);

export const getStageDefinition = (operator: string): StageDefinition | undefined => {
  return STAGE_DEFINITIONS.find((s) => s.operator === operator);
};

export interface QuickStartTemplate {
  label: string;
  description: string;
  stages: { operator: string; body: string }[];
}

export const QUICK_START_TEMPLATES: QuickStartTemplate[] = [
  {
    label: 'Filter & Sort',
    description: 'Match documents, sort, and paginate',
    stages: [
      { operator: '$match', body: '{\n  \n}' },
      { operator: '$sort', body: '{\n  createdAt: -1\n}' },
      { operator: '$skip', body: '0' },
      { operator: '$limit', body: '20' }
    ]
  },
  {
    label: 'Group & Count',
    description: 'Count documents by category with totals',
    stages: [
      {
        operator: '$group',
        body: '{\n  _id: "$status",\n  count: { $sum: 1 },\n  total: { $sum: "$amount" },\n  avg: { $avg: "$amount" }\n}'
      },
      { operator: '$sort', body: '{\n  count: -1\n}' }
    ]
  },
  {
    label: 'Join Collections',
    description: 'Lookup related documents and flatten',
    stages: [
      {
        operator: '$lookup',
        body: '{\n  from: "collection",\n  localField: "_id",\n  foreignField: "refId",\n  as: "related"\n}'
      },
      {
        operator: '$unwind',
        body: '{\n  path: "$related",\n  preserveNullAndEmptyArrays: true\n}'
      }
    ]
  },
  {
    label: 'Top N per Group',
    description: 'Pick the top items within each category',
    stages: [
      { operator: '$sort', body: '{\n  score: -1\n}' },
      {
        operator: '$group',
        body: '{\n  _id: "$category",\n  topItems: { $push: "$$ROOT" }\n}'
      },
      {
        operator: '$project',
        body: '{\n  _id: 1,\n  topItems: { $slice: ["$topItems", 3] }\n}'
      }
    ]
  },
  {
    label: 'Time Series',
    description: 'Group by date interval with running totals',
    stages: [
      {
        operator: '$group',
        body: '{\n  _id: {\n    $dateTrunc: { date: "$createdAt", unit: "day" }\n  },\n  count: { $sum: 1 },\n  total: { $sum: "$amount" }\n}'
      },
      { operator: '$sort', body: '{\n  _id: 1\n}' },
      {
        operator: '$setWindowFields',
        body: '{\n  sortBy: { _id: 1 },\n  output: {\n    runningTotal: {\n      $sum: "$total",\n      window: { documents: ["unbounded", "current"] }\n    }\n  }\n}'
      }
    ]
  },
  {
    label: 'Distinct Values',
    description: 'Get unique values with counts, sorted by frequency',
    stages: [
      { operator: '$sortByCount', body: '"$field"' },
      { operator: '$limit', body: '50' }
    ]
  },
  {
    label: 'Reshape & Clean',
    description: 'Project fields, add computed values, remove sensitive data',
    stages: [
      {
        operator: '$addFields',
        body: '{\n  fullName: { $concat: ["$firstName", " ", "$lastName"] }\n}'
      },
      { operator: '$unset', body: '["password", "secret", "__v"]' },
      {
        operator: '$sort',
        body: '{\n  fullName: 1\n}'
      }
    ]
  },
  {
    label: 'Multi-Facet Report',
    description: 'Run category breakdown and total count in parallel',
    stages: [
      {
        operator: '$facet',
        body: '{\n  "byStatus": [\n    { $sortByCount: "$status" }\n  ],\n  "byDate": [\n    { $group: {\n      _id: { $dateTrunc: { date: "$createdAt", unit: "month" } },\n      count: { $sum: 1 }\n    }},\n    { $sort: { _id: 1 } }\n  ],\n  "summary": [\n    { $count: "total" }\n  ]\n}'
      }
    ]
  }
];
