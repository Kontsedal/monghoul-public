/**
 * The Database Map's world: the `shop` database of the design's Main board, sixteen collections
 * with the references a scan of them finds, the evidence behind each, and the scan in the four
 * states a tab reaches (finished, running, failed, and never run).
 *
 * The evidence is the sidecar's shape (`RelationshipEvidence`), so the inspector builds its
 * sentences from these numbers the way it does from a real scan, and a story cannot show a
 * sentence the product would not write.
 */
import type {
  DatabaseMap,
  DatabaseMapCollection,
  DatabaseMapField,
  DatabaseMapFinding,
  DatabaseMapRelationship,
  DatabaseMapScan,
  RelationshipEvidence,
  RelationshipHints
} from '@shared/databaseMap/databaseMap';
import { isSoleLikely } from '@shared/databaseMap/databaseMapScoring';
import { hintSummary, lookupStage } from '@shared/databaseMap/databaseMapText';

const NOW = Date.parse('2026-10-31T10:00:00Z');
const minutesAgo = (n: number) => new Date(NOW - n * 60_000).toISOString();

type F = [path: string, type: string, optional?: boolean];

const field = ([path, type, optional]: F): DatabaseMapField => ({
  path,
  depth: path.split('.').length - 1,
  type,
  optional: optional ?? false
});

function collection(
  name: string,
  documents: number,
  avgSize: number,
  indexCount: number,
  fields: F[],
  sampled = Math.min(100, documents)
): DatabaseMapCollection {
  return {
    name,
    kind: 'collection',
    documents,
    avgSize,
    dataSize: documents * avgSize,
    indexCount,
    indexSize: Math.round(documents * 48 * indexCount),
    sampled,
    status: 'done',
    fields: fields.map(field),
    schema: { sampleSize: sampled, analyzedAt: '2026-10-24T09:00:00Z' }
  };
}

export const SHOP_COLLECTIONS: DatabaseMapCollection[] = [
  collection(
    'audit_log',
    9_812_400,
    1_434,
    2,
    [
      ['_id', 'ObjectId'],
      ['targetId', 'ObjectId'],
      ['targetType', 'string'],
      ['action', 'string'],
      ['actor', 'string'],
      ['at', 'Date']
    ],
    20
  ),
  collection('categories', 212, 410, 2, [
    ['_id', 'ObjectId'],
    ['parentId', 'ObjectId', true],
    ['name', 'string'],
    ['slug', 'string'],
    ['sortOrder', 'number'],
    ['isActive', 'boolean']
  ]),
  collection('coupons', 1_450, 300, 2, [
    ['_id', 'ObjectId'],
    ['code', 'string'],
    ['kind', 'string'],
    ['discount', 'number'],
    ['validUntil', 'Date'],
    ['usageLimit', 'number', true],
    ['active', 'boolean'],
    ['createdAt', 'Date']
  ]),
  collection('customers', 48_210, 1_230, 3, [
    ['_id', 'ObjectId'],
    ['email', 'string'],
    ['name', 'string'],
    ['tier', 'string'],
    ['address', 'object'],
    ['address.city', 'string'],
    ['address.country', 'string'],
    ['phone', 'string', true],
    ['totalSpent', 'Decimal128'],
    ['createdAt', 'Date'],
    ['createdat', 'Date', true],
    ['lastLoginAt', 'Date', true],
    ['marketingOptIn', 'boolean'],
    ['locale', 'string'],
    ['timezone', 'string'],
    ['tags', 'string[]'],
    ['ordersCount', 'number'],
    ['status', 'string'],
    ['updatedAt', 'Date']
  ]),
  collection('email_templates', 42, 6_300, 1, [
    ['_id', 'ObjectId'],
    ['name', 'string'],
    ['subject', 'string'],
    ['body', 'string']
  ]),
  collection('feature_flags', 18, 200, 1, [
    ['_id', 'ObjectId'],
    ['key', 'string'],
    ['enabled', 'boolean']
  ]),
  collection('inventory', 26_820, 210, 3, [
    ['_id', 'ObjectId'],
    ['productId', 'ObjectId'],
    ['warehouseId', 'ObjectId'],
    ['quantity', 'number'],
    ['reserved', 'number'],
    ['sku', 'string'],
    ['updatedAt', 'Date']
  ]),
  collection('migrations', 57, 300, 1, [
    ['_id', 'ObjectId'],
    ['name', 'string'],
    ['ranAt', 'Date']
  ]),
  collection('orders', 1_240_512, 2_870, 6, [
    ['_id', 'ObjectId'],
    ['customerId', 'ObjectId'],
    ['couponCode', 'string', true],
    ['items', 'object[]'],
    ['items.productId', 'ObjectId'],
    ['items.qty', 'number'],
    ['items.price', 'Decimal128'],
    ['total', 'mixed'],
    ['status', 'string'],
    ['createdAt', 'Date'],
    ['currency', 'string'],
    ['subtotal', 'Decimal128'],
    ['tax', 'Decimal128'],
    ['shippingAddress', 'object'],
    ['notes', 'string', true],
    ['channel', 'string'],
    ['fulfilledAt', 'Date', true],
    ['updatedAt', 'Date'],
    ['tags', 'string[]'],
    ['giftMessage', 'string', true],
    ['version', 'number']
  ]),
  collection('payments', 1_193_870, 640, 3, [
    ['_id', 'ObjectId'],
    ['orderId', 'mixed'],
    ['amount', 'Decimal128'],
    ['currency', 'string'],
    ['method', 'string'],
    ['status', 'string'],
    ['provider', 'string'],
    ['capturedAt', 'Date', true],
    ['createdAt', 'Date'],
    ['failureReason', 'string', true],
    ['updatedAt', 'Date']
  ]),
  collection('products', 8_940, 3_170, 4, [
    ['_id', 'ObjectId'],
    ['categoryId', 'ObjectId'],
    ['supplierId', 'ObjectId'],
    ['sku', 'string'],
    ['name', 'string'],
    ['price', 'Decimal128'],
    ['stock', 'number'],
    ['tags', 'string[]'],
    ['rating', 'object'],
    ['description', 'string'],
    ['images', 'string[]'],
    ['weight', 'number'],
    ['isActive', 'boolean'],
    ['createdAt', 'Date'],
    ['brand', 'string'],
    ['slug', 'string']
  ]),
  collection('reviews', 310_044, 820, 2, [
    ['_id', 'ObjectId'],
    ['customerId', 'ObjectId'],
    ['productId', 'ObjectId'],
    ['rating', 'number'],
    ['title', 'string'],
    ['body', 'string'],
    ['helpful', 'number'],
    ['verified', 'boolean'],
    ['createdAt', 'Date']
  ]),
  collection('sessions', 2_604_118, 410, 3, [
    ['_id', 'ObjectId'],
    ['userId', 'ObjectId'],
    ['token', 'string'],
    ['ip', 'string'],
    ['createdAt', 'Date'],
    ['expiresAt', 'Date']
  ]),
  collection('shipments', 1_021_305, 730, 3, [
    ['_id', 'ObjectId'],
    ['orderId', 'ObjectId'],
    ['warehouseId', 'ObjectId'],
    ['carrier', 'string'],
    ['trackingNo', 'string'],
    ['status', 'string'],
    ['shippedAt', 'Date'],
    ['deliveredAt', 'Date', true],
    ['weight', 'number'],
    ['createdAt', 'Date']
  ]),
  collection('suppliers', 380, 900, 1, [
    ['_id', 'ObjectId'],
    ['name', 'string'],
    ['email', 'string'],
    ['country', 'string'],
    ['rating', 'number']
  ]),
  collection('warehouses', 14, 500, 1, [
    ['_id', 'ObjectId'],
    ['code', 'string'],
    ['name', 'string'],
    ['city', 'string'],
    ['capacity', 'number']
  ])
];

type Over = Partial<RelationshipEvidence> & {
  tested?: number;
  matched?: number;
  valueType?: string;
};

function evidence(over: Over = {}): RelationshipEvidence {
  const { tested = 32, matched = tested, valueType = 'ObjectId', ...rest } = over;
  return {
    values: { tested, matched, valueType, checkedAt: minutesAgo(4) },
    rivals: [],
    rivalsChecked: 15,
    nameMatch: 'exact',
    sourceTypes: { [valueType]: 100 },
    queryUses: 0,
    querySources: [],
    dbRef: false,
    sourceIndexed: true,
    targetUnique: true,
    presence: { documents: 100, sampled: 100 },
    ...rest
  };
}

let n = 0;
function relationship(
  from: string,
  to: string,
  tier: DatabaseMapRelationship['tier'],
  score: number,
  ev: RelationshipEvidence,
  extra: Partial<DatabaseMapRelationship> = {}
): DatabaseMapRelationship {
  const [sc, ...sp] = from.split('.');
  const [tc, ...tp] = to.split('.');
  n += 1;
  return {
    id: `rel-${n}`,
    source: { collection: sc ?? '', path: sp.join('.') },
    target: { collection: tc ?? '', path: tp.join('.') },
    tier,
    score,
    evidence: ev,
    verdict: null,
    origin: 'scan',
    updatedAt: minutesAgo(4),
    ...extra
  };
}

const SHOP_RELATIONSHIPS: DatabaseMapRelationship[] = [
  relationship(
    'orders.customerId',
    'customers._id',
    'verified',
    92,
    evidence({
      matched: 31,
      queryUses: 2,
      querySources: ['Orders with customer', 'Revenue by tier']
    })
  ),
  relationship(
    'orders.items.productId',
    'products._id',
    'verified',
    95,
    evidence({
      queryUses: 1,
      querySources: ['Order lines'],
      arrayShape: { median: 3, max: 412 }
    })
  ),
  relationship(
    'orders.couponCode',
    'coupons.code',
    'likely',
    68,
    evidence({
      tested: 7,
      valueType: 'string',
      sourceTypes: { string: 9 },
      // The scan probes rivals for ObjectIds and UUIDs only.
      rivalsChecked: 0,
      queryUses: 1,
      querySources: ['Coupon use'],
      presence: { documents: 9, sampled: 100 }
    })
  ),
  relationship('products.categoryId', 'categories._id', 'verified', 90, evidence({ tested: 29 })),
  relationship('products.supplierId', 'suppliers._id', 'verified', 88, evidence({ tested: 31 })),
  relationship(
    'categories.parentId',
    'categories._id',
    'verified',
    86,
    evidence({
      tested: 29,
      nameMatch: 'self',
      presence: { documents: 86, sampled: 100 }
    })
  ),
  relationship(
    'reviews.productId',
    'products._id',
    'verified',
    90,
    evidence({ sourceIndexed: false })
  ),
  relationship('reviews.customerId', 'customers._id', 'verified', 88, evidence({})),
  relationship(
    'payments.orderId',
    'orders._id',
    'verified',
    84,
    evidence({
      tested: 28,
      sourceTypes: { ObjectId: 28, string: 4 },
      queryUses: 1,
      querySources: ['Payments per order']
    })
  ),
  relationship('shipments.orderId', 'orders._id', 'verified', 88, evidence({})),
  relationship('shipments.warehouseId', 'warehouses._id', 'verified', 85, evidence({ tested: 14 })),
  relationship('inventory.productId', 'products._id', 'verified', 88, evidence({})),
  relationship('inventory.warehouseId', 'warehouses._id', 'verified', 85, evidence({ tested: 14 })),
  relationship(
    'sessions.userId',
    'customers._id',
    'likely',
    70,
    evidence({
      nameMatch: 'none',
      presence: { documents: 97, sampled: 100 }
    })
  ),
  relationship(
    'audit_log.targetId',
    'orders._id',
    'possible',
    34,
    evidence({
      tested: 20,
      matched: 7,
      nameMatch: 'none',
      rivals: ['products', 'customers']
    })
  )
];

const FINISHED: DatabaseMapScan = {
  id: 'scan-1',
  status: 'finished',
  options: { sampleSize: 100, deadlineSeconds: 120, verify: true },
  startedAt: minutesAgo(5),
  finishedAt: minutesAgo(4),
  elapsedMs: 60_000,
  progress: { collectionsDone: 16, collectionsTotal: 16 },
  budget: {
    valuesChecked: 412,
    valuesBudget: 2000,
    commands: 61,
    slowest: { ms: 3000, collection: 'audit_log' }
  },
  found: { verified: 12, likely: 2 },
  gaps: [],
  remaining: 0
};

/**
 * What the sidecar's `buildFindings` makes of this scan. The relationship ids are the ones above:
 * `rel-1` is `orders.customerId`, `rel-7` is `reviews.productId`.
 */
const SHOP_FINDINGS: DatabaseMapFinding[] = [
  {
    id: 'no-index:reviews:productId',
    kind: 'no-index',
    collection: 'reviews',
    path: 'productId',
    relationshipId: 'rel-7',
    target: 'products',
    hidden: false
  },
  {
    id: 'mixed-types:orders:total',
    kind: 'mixed-types',
    collection: 'orders',
    path: 'total',
    types: { Decimal128: 94, string: 6 },
    sampled: 100,
    hidden: false
  },
  {
    id: 'string-object-id:payments:orderId',
    kind: 'string-object-id',
    collection: 'payments',
    path: 'orderId',
    strings: 4,
    sampled: 100,
    target: 'orders',
    hidden: false
  },
  {
    id: 'mixed-types:sessions:device',
    kind: 'mixed-types',
    collection: 'sessions',
    path: 'device',
    types: { object: 71, string: 29 },
    sampled: 100,
    hidden: true
  },
  {
    id: 'unmatched:orders:customerId:customers',
    kind: 'unmatched',
    collection: 'orders',
    path: 'customerId',
    relationshipId: 'rel-1',
    target: 'customers',
    tested: 32,
    matched: 31,
    hidden: false
  },
  {
    id: 'case-variants:customers:createdat',
    kind: 'case-variants',
    collection: 'customers',
    path: 'createdAt',
    variants: [
      { path: 'createdAt', documents: 97 },
      { path: 'createdat', documents: 3 }
    ],
    sampled: 100,
    hidden: false
  },
  {
    id: 'large-documents:audit_log',
    kind: 'large-documents',
    collection: 'audit_log',
    largest: 11_744_051,
    sampled: 20,
    hidden: false
  },
  {
    id: 'large-arrays:orders:items',
    kind: 'large-arrays',
    collection: 'orders',
    path: 'items',
    max: 412,
    median: 3,
    sampled: 100,
    hidden: false
  },
  {
    id: 'unused-index:sessions:legacyToken_1',
    kind: 'unused-index',
    collection: 'sessions',
    index: 'legacyToken_1',
    since: new Date(NOW - 12 * 86_400_000).toISOString(),
    hidden: false
  },
  {
    id: 'unused-index:orders:status_1_createdAt_-1',
    kind: 'unused-index',
    collection: 'orders',
    index: 'status_1_createdAt_-1',
    since: new Date(NOW - 12 * 86_400_000).toISOString(),
    hidden: true
  }
];

export const SHOP_MAP: DatabaseMap = {
  connectionId: 'conn-prod',
  dbName: 'shop',
  collections: SHOP_COLLECTIONS,
  relationships: SHOP_RELATIONSHIPS,
  findings: SHOP_FINDINGS,
  scan: FINISHED,
  scannedAt: minutesAgo(4)
};

const { scannedAt: _scannedAt, ...SHOP_MAP_UNSCANNED } = SHOP_MAP;
const { finishedAt: _finishedAt, ...FINISHED_UNENDED } = FINISHED;

/** Before the first scan: the collections the tree knows, four with a stored schema. */
export const SHOP_MAP_FIRST_RUN: DatabaseMap = {
  ...SHOP_MAP_UNSCANNED,
  collections: SHOP_COLLECTIONS.map((c) =>
    ['customers', 'orders', 'products', 'reviews'].includes(c.name)
      ? { ...c, status: 'pending' }
      : { name: c.name, kind: c.kind, status: 'pending', fields: [] }
  ),
  relationships: [],
  findings: [],
  scan: null
};

/** Mid-scan: ten of sixteen done, shipments sampling, audit_log skipped for its time limit. */
export const SHOP_MAP_SCANNING: DatabaseMap = {
  ...SHOP_MAP,
  relationships: SHOP_RELATIONSHIPS.filter(
    (r) => !['shipments', 'inventory', 'audit_log'].includes(r.source.collection)
  ),
  collections: SHOP_COLLECTIONS.map((c) =>
    c.name === 'audit_log'
      ? { ...c, status: 'unknown', gap: 'It did not answer within 3 seconds.' }
      : [
            'shipments',
            'inventory',
            'warehouses',
            'email_templates',
            'feature_flags',
            'migrations'
          ].includes(c.name)
        ? { ...c, status: 'pending' }
        : c
  ),
  scan: {
    ...FINISHED_UNENDED,
    status: 'running',
    startedAt: new Date(Date.now() - 41_000).toISOString(),
    elapsedMs: 41_000,
    progress: {
      collectionsDone: 10,
      collectionsTotal: 16,
      current: { collection: 'shipments', step: 'sampling', done: 64, total: 100 }
    },
    budget: {
      valuesChecked: 214,
      valuesBudget: 2000,
      commands: 58,
      slowest: { ms: 3000, collection: 'audit_log' }
    },
    found: { verified: 7, likely: 2 },
    gaps: [
      {
        collection: 'audit_log',
        kind: 'timeout',
        command: 'aggregate',
        message:
          'It did not answer within 3 seconds. Its references are unknown until it is scanned, and nothing already known about it is removed.'
      }
    ],
    remaining: 6
  }
};

/**
 * The first scan of the database, four collections in: nothing is drawn yet, so the map's middle
 * shows every collection with where it stands.
 */
export const SHOP_MAP_FIRST_SCAN: DatabaseMap = {
  ...SHOP_MAP_SCANNING,
  relationships: [],
  findings: [],
  collections: SHOP_COLLECTIONS.map((c, i) => ({ ...c, status: i < 4 ? 'done' : 'pending' })),
  scan: SHOP_MAP_SCANNING.scan && {
    ...SHOP_MAP_SCANNING.scan,
    startedAt: new Date(Date.now() - 9_000).toISOString(),
    elapsedMs: 9_000,
    progress: {
      collectionsDone: 4,
      collectionsTotal: 16,
      current: {
        collection: SHOP_COLLECTIONS[4]?.name ?? 'orders',
        step: 'sampling',
        done: 40,
        total: 100
      }
    },
    found: { verified: 0, likely: 0 },
    gaps: []
  }
};

/** The scan could not list the collections. */
export const SHOP_MAP_FAILED: DatabaseMap = {
  ...SHOP_MAP_FIRST_RUN,
  scan: {
    ...FINISHED,
    status: 'failed',
    progress: { collectionsDone: 0, collectionsTotal: 0 },
    found: { verified: 0, likely: 0 },
    budget: { valuesChecked: 0, valuesBudget: 2000, commands: 2 },
    error: {
      command: 'listCollections',
      message: 'not authorized on shop to execute command { listCollections: 1 }'
    }
  }
};

/**
 * A finished scan of a collection with more fields that could be references than a scan checks:
 * the gap says how many, and which it checked. The words are `fieldsGap`'s own.
 */
export const SHOP_MAP_FIELDS_GAP: DatabaseMap = {
  ...SHOP_MAP,
  scan: {
    ...FINISHED,
    gaps: [
      {
        collection: 'audit_log',
        kind: 'fields',
        message:
          'It has 412 fields that could be references, and the scan checked the 256 likeliest: a name, a DBRef or a $lookup first, then ObjectId and UUID fields.'
      }
    ]
  }
};

/** A scan of a database with nothing in it. */
export const EMPTY_MAP: DatabaseMap = {
  ...SHOP_MAP,
  dbName: 'archive',
  collections: [],
  relationships: [],
  findings: [],
  scan: {
    ...FINISHED,
    progress: { collectionsDone: 0, collectionsTotal: 0 },
    found: { verified: 0, likely: 0 }
  }
};

/**
 * What `databaseMap.getHints` answers for `shop`: the relationships the map draws by default, in
 * the sidecar's words (`DatabaseMapModel.getHints` makes the same choice and the same sentences).
 */
export const SHOP_HINTS: RelationshipHints = {
  relationships: SHOP_RELATIONSHIPS.filter(
    (r) => r.verdict !== 'dismissed' && (r.verdict === 'confirmed' || r.tier !== 'possible')
  ).map((r) => ({
    id: r.id,
    source: r.source,
    target: r.target,
    shown: r.verdict === 'confirmed' ? 'confirmed' : r.tier === 'verified' ? 'verified' : 'likely',
    // `couponCode` is the only candidate of its field, so a result links it, unconfirmed.
    ...(isSoleLikely(r, SHOP_RELATIONSHIPS) ? { sole: true as const } : {}),
    summary: hintSummary(r),
    many: !!r.evidence?.arrayShape,
    as: lookupStage(r).as
  })),
  scannedAt: minutesAgo(4)
};

/**
 * The shop's hints with two more that the fixture documents hold: a customer's `referredBy` names
 * another customer, and an order's `items.sku` names a product. A peek at a customer then links to
 * the next peek, and the table's expanded `items` links to the products.
 */
export const SHOP_HINTS_DEEP: RelationshipHints = {
  ...SHOP_HINTS,
  relationships: [
    ...SHOP_HINTS.relationships,
    {
      id: 'rel-referred-by',
      source: { collection: 'customers', path: 'referredBy' },
      target: { collection: 'customers', path: '_id' },
      shown: 'verified',
      summary: 'Every referredBy matched a customer',
      many: false,
      as: 'referrer'
    },
    {
      id: 'rel-items-sku',
      source: { collection: 'orders', path: 'items.sku' },
      target: { collection: 'products', path: 'sku' },
      shown: 'verified',
      summary: 'Every items.sku matched a product',
      many: true,
      as: 'products'
    }
  ]
};

/**
 * `sessions.userId` as an assistant added it over MCP, with its note: the inspector names the
 * assistant and offers Confirm, Remove and AI activity.
 */
export const SHOP_MAP_WITH_ASSISTANT: DatabaseMap = {
  ...SHOP_MAP,
  relationships: SHOP_RELATIONSHIPS.map((r) =>
    r.source.collection === 'sessions' && r.source.path === 'userId'
      ? {
          ...r,
          origin: 'mcp',
          mcpClient: 'Claude Code',
          note: 'userId holds the customer who opened the session. See SessionSchema in models/session.ts.'
        }
      : r
  )
};

const DAY = 86_400_000;
/** The scan the "Newly seen" group compares with: a week before the newest. */
const BASELINE_AT = new Date(NOW - 7 * DAY).toISOString();

/**
 * Three scans kept: what the newest shows that the one a week before did not. The numbers
 * are the design's Findings board.
 */
export const SHOP_MAP_WITH_HISTORY: DatabaseMap = {
  ...SHOP_MAP,
  findings: [
    ...SHOP_FINDINGS,
    {
      id: 'new-collection:feature_flags',
      kind: 'new-collection',
      collection: 'feature_flags',
      documents: 18,
      baseline: BASELINE_AT,
      hidden: false
    },
    {
      id: 'new-field:orders:giftMessage',
      kind: 'new-field',
      collection: 'orders',
      path: 'giftMessage',
      documents: 4,
      sampled: 100,
      baselineSampled: 100,
      baseline: BASELINE_AT,
      hidden: false
    },
    {
      id: 'new-type:products:price:Decimal128',
      kind: 'new-type',
      collection: 'products',
      path: 'price',
      type: 'Decimal128',
      documents: 61,
      sampled: 100,
      baselineTypes: ['number'],
      baseline: BASELINE_AT,
      hidden: false
    }
  ],
  history: {
    snapshots: [
      { scanId: 'scan-1', takenAt: minutesAgo(4) },
      { scanId: 'scan-0', takenAt: BASELINE_AT },
      { scanId: 'scan-00', takenAt: new Date(NOW - 14 * DAY).toISOString() }
    ],
    baseline: { scanId: 'scan-0', takenAt: BASELINE_AT }
  }
};
