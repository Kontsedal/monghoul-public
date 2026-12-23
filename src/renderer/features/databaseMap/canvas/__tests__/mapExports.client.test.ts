import {
  exportName,
  markdownDataDictionary,
  mermaidErDiagram,
  referencesJson
} from '@renderer/features/databaseMap/canvas/mapExports';
import { buildMapImage } from '@renderer/features/databaseMap/canvas/mapImage';
import { layoutMap } from '@renderer/features/databaseMap/canvas/mapLayout';
import type {
  DatabaseMap,
  DatabaseMapCollection,
  DatabaseMapRelationship
} from '@shared/databaseMap/databaseMap';
import { getBuiltInThemes } from '@shared/theme/defaults';
import { describe, expect, it } from 'vitest';

const col = (name: string, fields: [string, string, boolean?][]): DatabaseMapCollection => ({
  name,
  kind: 'collection',
  status: 'done',
  documents: 1200,
  fields: fields.map(([path, type, optional]) => ({
    path,
    depth: path.split('.').length - 1,
    type,
    optional: optional ?? false
  }))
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
    evidence: {
      values: { tested: 32, matched: 31, valueType: 'ObjectId', checkedAt: 'x' },
      rivals: [],
      rivalsChecked: 0,
      nameMatch: 'exact',
      sourceTypes: { ObjectId: 32 },
      queryUses: 0,
      querySources: [],
      dbRef: false,
      presence: { documents: 100, sampled: 100 }
    },
    verdict: null,
    origin: 'scan',
    updatedAt: 'x',
    ...over
  };
};

const RELS = [
  rel('r1', 'orders.customerId', 'customers._id'),
  rel('r2', 'orders.items.productId', 'products._id', {
    evidence: { ...rel('x', 'a.b', 'c._id').evidence!, arrayShape: { median: 3, max: 9 } }
  }),
  rel('r3', 'orders.couponCode', 'coupons.code', { tier: 'likely' })
];

const MAP: DatabaseMap = {
  connectionId: 'c',
  dbName: 'shop',
  collections: [
    col('orders', [
      ['_id', 'ObjectId'],
      ['customerId', 'ObjectId'],
      ['couponCode', 'string', true],
      ['items', 'object[]'],
      ['items.productId', 'ObjectId'],
      ['total', 'mixed']
    ]),
    col('customers', [
      ['_id', 'ObjectId'],
      ['email', 'string']
    ]),
    col('products', [['_id', 'ObjectId']]),
    col('coupons', [
      ['_id', 'ObjectId'],
      ['code', 'string']
    ]),
    col('audit.log', [['_id', 'ObjectId']])
  ],
  relationships: RELS,
  findings: [],
  scan: null,
  scannedAt: '2026-09-28T10:00:00.000Z'
};

describe('Mermaid', () => {
  it('writes an erDiagram with every field, keys marked, and Mermaid-safe words', () => {
    const text = mermaidErDiagram(MAP, RELS);
    expect(text.startsWith('erDiagram\n')).toBe(true);
    expect(text).toContain('    ObjectId _id PK');
    expect(text).toContain('    ObjectId customerId FK');
    expect(text).toContain('    string couponCode FK "couponCode, optional"');
    expect(text).toContain('    object_array items');
    expect(text).toContain('    ObjectId items_productId FK "items.productId"');
    expect(text).toContain('  orders }o--|| customers : "customerId"');
    expect(text).toContain('  orders }o--o{ products : "items.productId"');
    // Likely is dashed, the way the map draws it.
    expect(text).toContain('  orders }o..|| coupons : "couponCode"');
    expect(text).not.toContain('audit');
  });

  it('aliases a collection whose name Mermaid cannot take', () => {
    const text = mermaidErDiagram(MAP, RELS, { allCollections: true });
    expect(text).toContain('  audit_log["audit.log"] {');
  });
});

describe('the data dictionary and the JSON', () => {
  it('lists each collection with its fields and its references both ways', () => {
    const text = markdownDataDictionary(MAP, RELS, {
      connectionName: 'prod',
      now: new Date('2026-09-29T00:00:00Z')
    });
    expect(text).toContain('# shop: data dictionary');
    expect(text).toContain('Database Map scan of 2026-09-28');
    expect(text).toContain('| `customerId` | ObjectId |  | customers (verified) |');
    expect(text).toContain('| `couponCode` | string | yes | coupons.code (likely) |');
    expect(text).toContain('- `orders.customerId` (verified)');
  });

  it('gives each reference with its $lookup', () => {
    const parsed = JSON.parse(referencesJson(MAP, RELS));
    expect(parsed.relationships[0]).toMatchObject({
      from: 'orders.customerId',
      to: 'customers._id',
      shown: 'verified',
      checked: { tested: 32, matched: 31 },
      lookup: { from: 'customers', localField: 'customerId', foreignField: '_id', as: 'customer' }
    });
    expect(exportName('shop', 'map', new Date('2026-09-29T00:00:00Z'))).toBe('shop-map-2026-09-29');
  });
});

describe('the image', () => {
  const theme = getBuiltInThemes().find((t) => t.id === 'monghoul-light')!;
  const choices = {
    scope: 'whole' as const,
    fieldsMode: 'all' as const,
    everyField: false,
    types: true,
    title: true,
    legend: true,
    likely: true,
    findingMarks: false
  };

  it("draws a standalone SVG in the theme's colours, with the title and the legend", () => {
    const image = buildMapImage({
      map: MAP,
      shown: RELS,
      screen: { fieldsMode: 'all', expanded: [] },
      choices,
      layout: layoutMap,
      theme,
      title: 'shop on prod · 29 Sep 2026'
    });
    expect(image?.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    expect(image?.svg).toContain('shop on prod · 29 Sep 2026');
    expect(image?.svg).toContain('>Verified</text>');
    expect(image?.svg).toContain('stroke-dasharray="5 4"');
    expect(image?.svg).not.toContain('var(--');
  });

  it('leaves the likely lines out when asked, and draws one collection and its neighbours', () => {
    const verifiedOnly = buildMapImage({
      map: MAP,
      shown: RELS,
      screen: { fieldsMode: 'all', expanded: [], selectedCollection: 'customers' },
      choices: { ...choices, likely: false, scope: 'neighbours', legend: false, title: false },
      layout: layoutMap,
      theme,
      title: ''
    });
    expect(verifiedOnly?.svg).not.toContain('stroke-dasharray');
    expect(verifiedOnly?.svg).toContain('>customers</text>');
    expect(verifiedOnly?.svg).not.toContain('>products</text>');
  });
});
