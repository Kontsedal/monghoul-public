import {
  boxHeight,
  edgePath,
  MAP_GEOMETRY
} from '@renderer/features/databaseMap/canvas/mapGeometry';
import { layoutMap } from '@renderer/features/databaseMap/canvas/mapLayout';
import {
  BOX_ROWS,
  buildBoxes,
  buildRail,
  fieldFindings,
  neighbourhood,
  shownTier,
  visibleRelationships
} from '@renderer/features/databaseMap/mapModel';
import type {
  DatabaseMap,
  DatabaseMapCollection,
  DatabaseMapFinding,
  DatabaseMapRelationship,
  RelationshipEvidence
} from '@shared/databaseMap/databaseMap';
import { describe, expect, it } from 'vitest';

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
  from: string,
  to: string,
  over: Partial<DatabaseMapRelationship> = {}
): DatabaseMapRelationship => {
  const [sc = '', ...sp] = from.split('.');
  const [tc = '', ...tp] = to.split('.');
  return {
    id,
    source: { collection: sc, path: sp.join('.') },
    target: { collection: tc, path: tp.join('.') },
    tier: 'verified',
    score: 90,
    evidence: evidence(),
    verdict: null,
    origin: 'scan',
    updatedAt: 'x',
    ...over
  };
};

const col = (name: string, fields: [string, string][]): DatabaseMapCollection => ({
  name,
  kind: 'collection',
  status: 'done',
  fields: fields.map(([path, type]) => ({
    path,
    depth: path.split('.').length - 1,
    type,
    optional: false
  }))
});

const ORDERS = col('orders', [
  ['_id', 'ObjectId'],
  ['total', 'mixed'],
  ['status', 'string'],
  ['items', 'object[]'],
  ['items.productId', 'ObjectId'],
  ['customerId', 'ObjectId'],
  ...Array.from({ length: 12 }, (_, i): [string, string] => [`f${i}`, 'string'])
]);
const CUSTOMERS = col('customers', [
  ['_id', 'ObjectId'],
  ['email', 'string']
]);
const PRODUCTS = col('products', [['_id', 'ObjectId']]);
const LOGS = col('logs', [['_id', 'ObjectId']]);

const RELS = [
  rel('r1', 'orders.customerId', 'customers._id'),
  rel('r2', 'orders.items.productId', 'products._id', {
    evidence: evidence({ sourceIndexed: false })
  }),
  rel('r3', 'orders.status', 'customers.email', { tier: 'possible' }),
  rel('r4', 'products._id', 'customers._id', { verdict: 'dismissed' })
];

const FINDINGS: DatabaseMapFinding[] = [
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
    id: 'no-index:orders:items.productId',
    kind: 'no-index',
    collection: 'orders',
    path: 'items.productId',
    relationshipId: 'r2',
    target: 'products',
    hidden: false
  },
  {
    id: 'mixed-types:orders:status',
    kind: 'mixed-types',
    collection: 'orders',
    path: 'status',
    types: { string: 90, number: 10 },
    sampled: 100,
    hidden: true
  }
];

const MAP: DatabaseMap = {
  connectionId: 'c',
  dbName: 'shop',
  collections: [ORDERS, CUSTOMERS, PRODUCTS, LOGS],
  relationships: RELS,
  findings: FINDINGS,
  scan: null
};

describe('which relationships show', () => {
  it('shows Verified and Likely by default, and hides Possible and Dismissed', () => {
    expect(visibleRelationships(RELS, 'default').map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(visibleRelationships(RELS, 'possible').map((r) => r.id)).toEqual(['r1', 'r2', 'r3']);
    expect(visibleRelationships(RELS, 'dismissed').map((r) => r.id)).toEqual(['r4']);
  });

  it('lets a verdict outrank the measurement, and keeps an assistant edge at Likely', () => {
    expect(shownTier(rel('a', 'x.y', 'z._id', { tier: 'likely', verdict: 'confirmed' }))).toBe(
      'confirmed'
    );
    expect(shownTier(rel('b', 'x.y', 'z._id', { origin: 'mcp' }))).toBe('likely');
  });
});

describe('the boxes', () => {
  const shown = visibleRelationships(RELS, 'default');

  it('draws only collections a shown relationship touches', () => {
    expect(buildBoxes(MAP, shown, 'all', new Set()).map((b) => b.name)).toEqual([
      'orders',
      'customers',
      'products'
    ]);
  });

  it('lists _id first, then the reference fields with their nested parents, then the rest', () => {
    const [orders] = buildBoxes(MAP, shown, 'all', new Set());
    expect(orders?.rows.slice(0, 4).map((r) => r.path)).toEqual([
      '_id',
      'items',
      'items.productId',
      'customerId'
    ]);
    expect(orders?.rows.find((r) => r.path === 'items.productId')).toMatchObject({
      label: 'productId',
      depth: 1,
      relationshipId: 'r2'
    });
  });

  it(`shows ${BOX_ROWS} rows and a "more" row, and every row once expanded`, () => {
    const [folded] = buildBoxes(MAP, shown, 'all', new Set());
    expect(folded?.rows).toHaveLength(BOX_ROWS);
    expect(folded?.hidden).toBe(ORDERS.fields.length - BOX_ROWS);
    const [open] = buildBoxes(MAP, shown, 'all', new Set(['orders']));
    expect(open?.rows).toHaveLength(ORDERS.fields.length);
    expect(open?.collapsible).toBe(true);
  });

  it('shows only _id and the reference fields in Keys', () => {
    const [orders, customers] = buildBoxes(MAP, shown, 'keys', new Set());
    expect(orders?.rows.map((r) => r.path)).toEqual(['_id', 'items.productId', 'customerId']);
    expect(orders?.rows.every((r) => r.depth === 0)).toBe(true);
    expect(customers?.rows.map((r) => r.path)).toEqual(['_id']);
  });

  it('marks the fields the findings name, and not a hidden finding', () => {
    const findings = fieldFindings(MAP.findings);
    expect(findings.get('orders\u0000total')).toEqual(['mixed-types']);
    expect(findings.get('orders\u0000items.productId')).toEqual(['no-index']);
    expect(findings.has('orders\u0000status')).toBe(false);
  });

  it('adds up a box height from the geometry the drawing uses', () => {
    const [orders] = buildBoxes(MAP, shown, 'all', new Set());
    const g = MAP_GEOMETRY;
    expect(boxHeight(orders!)).toBe(
      g.headerHeight + g.rowHeight * BOX_ROWS + g.moreRowHeight + g.bottomPad
    );
  });
});

describe('the rail and the neighbours', () => {
  const shown = visibleRelationships(RELS, 'default');

  it('splits connected from not connected, and filters by name', () => {
    const rail = buildRail(MAP.collections, shown, '');
    expect(rail.connected.map((e) => [e.name, e.references])).toEqual([
      ['orders', 2],
      ['customers', 1],
      ['products', 1]
    ]);
    expect(rail.notConnected.map((e) => e.name)).toEqual(['logs']);
    expect(buildRail(MAP.collections, shown, 'CUST').connected.map((e) => e.name)).toEqual([
      'customers'
    ]);
  });

  it('walks the neighbours both ways', () => {
    expect([...neighbourhood(shown, 'customers', 1)].sort()).toEqual(['customers', 'orders']);
    expect([...neighbourhood(shown, 'customers', 2)].sort()).toEqual([
      'customers',
      'orders',
      'products'
    ]);
  });
});

describe('the layout', () => {
  it('puts a collection left of what it references', () => {
    const layout = layoutMap({
      boxes: [
        { name: 'payments', height: 100 },
        { name: 'orders', height: 200 },
        { name: 'customers', height: 100 },
        { name: 'sessions', height: 100 }
      ],
      edges: [
        { source: 'payments', target: 'orders' },
        { source: 'orders', target: 'customers' },
        { source: 'sessions', target: 'customers' }
      ]
    });
    const x = (name: string) => layout.positions[name]?.x ?? -1;
    expect(x('payments')).toBeLessThan(x('orders'));
    expect(x('orders')).toBeLessThan(x('customers'));
    // Only a reference, so it moves right to sit beside its target.
    expect(x('sessions')).toBe(x('orders'));
  });

  it('survives a cycle and a self-reference', () => {
    const layout = layoutMap({
      boxes: [
        { name: 'a', height: 50 },
        { name: 'b', height: 50 }
      ],
      edges: [
        { source: 'a', target: 'b' },
        { source: 'b', target: 'a' },
        { source: 'a', target: 'a' }
      ]
    });
    expect(Object.keys(layout.positions).sort()).toEqual(['a', 'b']);
    expect(layout.width).toBeGreaterThan(0);
  });

  it('never stacks two boxes of one column on top of each other', () => {
    const boxes = Array.from({ length: 6 }, (_, i) => ({ name: `c${i}`, height: 80 + i * 10 }));
    const layout = layoutMap({
      boxes: [...boxes, { name: 'hub', height: 100 }],
      edges: boxes.map((b) => ({ source: b.name, target: 'hub' }))
    });
    const column = boxes.map((b) => layout.positions[b.name]!).sort((p, q) => p.y - q.y);
    for (let i = 1; i < column.length; i++) {
      expect(column[i]!.y).toBeGreaterThanOrEqual(column[i - 1]!.y + column[i - 1]!.height);
    }
  });

  it('draws an edge from the source row to the target row, and loops a self-reference', () => {
    const a = { x: 0, y: 0, width: 100, height: 100 };
    const b = { x: 300, y: 0, width: 100, height: 100 };
    expect(edgePath(a, 0, b, 0, false).d.startsWith('M100 ')).toBe(true);
    expect(edgePath(a, 1, a, 0, true).d).toContain('C140');
  });
});
