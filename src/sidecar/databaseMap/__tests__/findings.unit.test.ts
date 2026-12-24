import { describe, expect, it } from 'bun:test';
import type {
  DatabaseMapCollection,
  DatabaseMapFinding,
  DatabaseMapRelationship,
  RelationshipEvidence
} from '@shared/databaseMap/databaseMap';
import {
  FINDING_KIND_LABEL,
  findingSubject,
  findingText
} from '@shared/databaseMap/databaseMapFindings';
import { buildFindings } from '@sidecar/databaseMap/findings';
import {
  LARGE_DOCUMENT_BYTES,
  observeDocuments,
  unusedIndexes
} from '@sidecar/databaseMap/scan/observations';
import type { CollectionFacts } from '@sidecar/databaseMap/scan/scanRunner';
import { Decimal128, Double, Int32, ObjectId } from 'mongodb';

describe('observeDocuments', () => {
  it('counts documents per type, and counts every number type as one', () => {
    const documents = [
      ...Array.from({ length: 94 }, () => ({ total: Decimal128.fromString('1.5') })),
      ...Array.from({ length: 6 }, () => ({ total: '1.5' })),
      { qty: new Int32(1) },
      { qty: new Double(1.5) },
      { qty: 3 }
    ];
    const seen = observeDocuments(documents);
    expect(seen.mixed).toEqual([{ path: 'total', types: { Decimal128: 94, string: 6 } }]);
  });

  it('does not call a sometimes-null field mixed', () => {
    const seen = observeDocuments([{ note: 'a' }, { note: null }, {}]);
    expect(seen.mixed).toBeUndefined();
  });

  it('finds hex strings where ObjectIds are, and long arrays with a short median', () => {
    const documents = [
      ...Array.from({ length: 8 }, () => ({ orderId: new ObjectId(), items: [1, 2, 3] })),
      { orderId: new ObjectId().toHexString(), items: Array.from({ length: 412 }, (_, i) => i) }
    ];
    const seen = observeDocuments(documents);
    expect(seen.hexStrings).toEqual([{ path: 'orderId', strings: 1, objectIds: 8 }]);
    expect(seen.arrays).toEqual([{ path: 'items', max: 412, median: 3 }]);
  });

  it('groups names that differ only by case, under the same parent', () => {
    const documents = [
      { createdAt: new Date(), meta: { Tag: 1 } },
      { createdAt: new Date() },
      { createdat: new Date(), meta: { tag: 2 } }
    ];
    const seen = observeDocuments(documents);
    expect(seen.caseVariants).toEqual([
      [
        { path: 'createdAt', documents: 2 },
        { path: 'createdat', documents: 1 }
      ],
      [
        { path: 'meta.Tag', documents: 1 },
        { path: 'meta.tag', documents: 1 }
      ]
    ]);
  });

  it('keeps the largest document only when it is large', () => {
    expect(observeDocuments([{ a: 'x' }]).largestDocument).toBeUndefined();
    const big = { blob: 'x'.repeat(LARGE_DOCUMENT_BYTES) };
    expect(observeDocuments([big]).largestDocument).toBeGreaterThanOrEqual(LARGE_DOCUMENT_BYTES);
  });
});

describe('unusedIndexes', () => {
  const now = Date.parse('2026-09-29T00:00:00Z');
  const daysAgo = (n: number) => new Date(now - n * 86_400_000);

  it('lists an index nothing used after a week of counting, and never _id_', () => {
    expect(
      unusedIndexes(
        [
          { name: '_id_', accesses: { ops: 0, since: daysAgo(30) } },
          { name: 'legacy_1', accesses: { ops: 0, since: daysAgo(12) } },
          { name: 'fresh_1', accesses: { ops: 0, since: daysAgo(2) } },
          { name: 'used_1', accesses: { ops: 5, since: daysAgo(12) } }
        ],
        now
      )
    ).toEqual([{ name: 'legacy_1', since: daysAgo(12).toISOString() }]);
  });

  it('counts an index one shard used as used', () => {
    expect(
      unusedIndexes(
        [
          { name: 'a_1', accesses: { ops: 0, since: daysAgo(12) } },
          { name: 'a_1', accesses: { ops: 3, since: daysAgo(12) } }
        ],
        now
      )
    ).toEqual([]);
  });
});

const evidence = (over: Partial<RelationshipEvidence> = {}): RelationshipEvidence => ({
  values: { tested: 32, matched: 32, valueType: 'ObjectId', checkedAt: 'x' },
  rivals: [],
  rivalsChecked: 0,
  nameMatch: 'exact',
  sourceTypes: { ObjectId: 32 },
  queryUses: 0,
  querySources: [],
  dbRef: false,
  sourceIndexed: true,
  presence: { documents: 100, sampled: 100 },
  ...over
});

const rel = (
  id: string,
  source: string,
  target: string,
  over: Partial<DatabaseMapRelationship> = {}
): DatabaseMapRelationship => {
  const [sc = '', sp = ''] = source.split('.');
  return {
    id,
    source: { collection: sc, path: sp },
    target: { collection: target, path: '_id' },
    tier: 'verified',
    score: 90,
    evidence: evidence(),
    verdict: null,
    origin: 'scan',
    updatedAt: 'x',
    ...over
  };
};

const col = (name: string, idType = 'ObjectId'): DatabaseMapCollection => ({
  name,
  kind: 'collection',
  status: 'done',
  fields: [{ path: '_id', depth: 0, type: idType, optional: false }]
});

describe('buildFindings', () => {
  const collections = [col('orders'), col('customers'), col('reviews'), col('products')];

  it('finds a reference with no index and one with unmatched values, and skips dismissed ones', () => {
    const findings = buildFindings({
      collections,
      facts: {},
      relationships: [
        rel('r1', 'reviews.productId', 'products', {
          evidence: evidence({ sourceIndexed: false })
        }),
        rel('r2', 'orders.customerId', 'customers', {
          evidence: evidence({
            values: { tested: 32, matched: 31, valueType: 'ObjectId', checkedAt: 'x' }
          })
        }),
        rel('r3', 'orders.sellerId', 'customers', {
          verdict: 'dismissed',
          evidence: evidence({ sourceIndexed: false })
        }),
        rel('r4', 'orders.giftId', 'products', {
          tier: 'possible',
          evidence: evidence({ sourceIndexed: false })
        })
      ],
      hidden: new Set()
    });
    expect(findings.map((f) => f.id)).toEqual([
      'no-index:reviews:productId',
      'unmatched:orders:customerId:customers'
    ]);
    expect(findingText(findings[1]!)).toBe(
      '1 of 32 checked values has no match in customers. The documents may have been deleted. Only 32 values were checked, not the collection.'
    );
  });

  it('turns observations into findings, sorted attention first, and marks hidden ones', () => {
    const facts: Record<string, CollectionFacts> = {
      orders: {
        kind: 'collection',
        status: 'done',
        sampled: 100,
        observations: {
          mixed: [{ path: 'total', types: { Decimal128: 94, string: 6 } }],
          arrays: [{ path: 'items', max: 412, median: 3 }],
          // A field of hex strings that points at an ObjectId `_id` by its name.
          hexStrings: [{ path: 'customerId', strings: 12, objectIds: 0 }]
        },
        unusedIndexes: [{ name: 'legacy_1', since: '2026-09-17T00:00:00.000Z' }]
      },
      products: {
        kind: 'collection',
        status: 'done',
        sampled: 100,
        // A field of hex strings nothing expects to be an ObjectId is a design choice.
        observations: { hexStrings: [{ path: 'sku', strings: 100, objectIds: 0 }] }
      }
    };
    const findings = buildFindings({
      collections,
      facts,
      relationships: [],
      hidden: new Set(['large-arrays:orders:items'])
    });
    expect(findings.map((f) => [f.id, f.hidden])).toEqual([
      ['mixed-types:orders:total', false],
      ['string-object-id:orders:customerId', false],
      ['large-arrays:orders:items', true],
      ['unused-index:orders:legacy_1', false]
    ]);
    const [mixed, strings] = findings;
    expect(findingText(mixed!)).toBe(
      'Decimal128 in 94 of 100 sampled orders, string in 6. A match on one type misses the others, and a sort orders each type apart.'
    );
    expect(findingText(strings!)).toContain('A $lookup on customers._id will not match them.');
    expect(findingSubject(findings[3]!)).toBe('orders · legacy_1');
  });

  it('finds names that differ by case and a large document, each once and with a stable id', () => {
    const facts: Record<string, CollectionFacts> = {
      orders: {
        kind: 'collection',
        status: 'done',
        sampled: 50,
        observations: {
          caseVariants: [
            [
              { path: 'createdAt', documents: 40 },
              { path: 'createdat', documents: 10 }
            ],
            []
          ],
          largestDocument: 9_000_000
        }
      }
    };
    const findings = buildFindings({ collections, facts, relationships: [], hidden: new Set() });

    expect(findings).toEqual([
      expect.objectContaining({
        id: 'case-variants:orders:createdat',
        kind: 'case-variants',
        path: 'createdAt',
        sampled: 50
      }),
      expect.objectContaining({
        id: 'large-documents:orders',
        kind: 'large-documents',
        largest: 9_000_000,
        sampled: 50
      })
    ]);
    expect(findings.every((f) => f.hidden === false)).toBe(true);
  });
});

describe("a PostgreSQL catalog's findings in words", () => {
  it('names the columns, the table and the types, with no MongoDB word', () => {
    const base = { collection: 'sales.orders', hidden: false } as const;
    const key = {
      ...base,
      id: 'f1',
      kind: 'foreign-key-no-index',
      relationshipId: 'r1',
      target: 'sales.customers',
      columns: ['customer_id', 'region'],
      sql: ''
    } as DatabaseMapFinding;
    expect(findingSubject(key)).toBe('sales.orders (customer_id, region) → sales.customers');
    expect(findingText(key)).toBe(
      'No index leads with customer_id, region, so a delete or a key change in sales.customers reads all of sales.orders to check this foreign key, and a join on these columns has to scan it.'
    );
    expect(findingText({ ...base, id: 'f2', kind: 'no-primary-key', sql: '' })).toBe(
      'sales.orders has no primary key, so a row has no identity the database keeps unique, and a tool cannot change one row safely.'
    );
    const mismatch = {
      ...base,
      id: 'f3',
      kind: 'type-mismatch',
      relationshipId: 'r1',
      target: 'sales.customers',
      pairs: [{ column: 'code', type: 'bigint', targetColumn: 'id', targetType: 'integer' }],
      sql: ''
    } as DatabaseMapFinding;
    expect(findingSubject(mismatch)).toBe('sales.orders (code) → sales.customers');
    expect(findingText(mismatch)).toBe(
      'code is bigint and id is integer. A join compares them through a cast, which can keep an index from being used.'
    );
    for (const text of [findingText(key), findingText(mismatch)]) {
      expect(text).not.toMatch(/\$lookup|document/);
    }
    expect(FINDING_KIND_LABEL['foreign-key-no-index']).toBe('Foreign key without an index');
  });
});
