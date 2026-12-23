import { describe, expect, it } from 'bun:test';
import { scoreRelationship } from '@shared/databaseMap/databaseMapScoring';
import {
  comparesNatively,
  likelyId,
  likelyLines,
  typeFamily
} from '@sidecar/databaseMap/sql/postgresqlLikely';
import type {
  CatalogIndex,
  CatalogRelation,
  MapCatalog
} from '@sidecar/databaseMap/sql/postgresqlMap';

/**
 * The Likely lines of a PostgreSQL map: MongoDB's name rules over the columns no declared key
 * holds, ending at a key of one column, judged by MongoDB's scoring with the declared types and no
 * value read.
 */

const col = (name: string, type = 'integer') => ({ name, type, notNull: false });
const table = (
  schema: string,
  name: string,
  columns: CatalogRelation['columns'],
  kind: CatalogRelation['kind'] = 'table'
): CatalogRelation => ({ schema, name, kind, estimate: 40, partitions: 0, columns });
const pk = (schema: string, t: string, column = 'id'): CatalogIndex => ({
  schema,
  table: t,
  name: `${t}_pkey`,
  primary: true,
  unique: true,
  partial: false,
  columns: [column]
});
const index = (
  schema: string,
  t: string,
  columns: string[],
  patch: Partial<CatalogIndex> = {}
): CatalogIndex => ({
  schema,
  table: t,
  name: `${t}_${columns.join('_')}`,
  primary: false,
  unique: false,
  partial: false,
  columns,
  ...patch
});

const CATALOG: MapCatalog = {
  relations: [
    table('sales', 'customers', [col('id'), col('email', 'text')]),
    table('archive', 'customers', [col('id')]),
    table('archive', 'accounts', [col('id', 'bigint')]),
    table('sales', 'coupons', [col('id'), col('code', 'character varying(20)')]),
    table('sales', 'regions', [col('id')]),
    table('sales', 'owners', [col('id', 'uuid')]),
    table('sales', 'orders', [
      col('id'),
      col('customer_id', 'bigint'),
      col('coupon_code', 'text'),
      col('parent_id'),
      col('region_id', 'text'),
      col('billing_customer_id'),
      col('declared_customer_id'),
      col('account_id'),
      col('owner_id', 'uuid')
    ]),
    table('sales', 'open_orders', [col('customer_id')], 'view')
  ],
  foreignKeys: [
    {
      name: 'orders_declared_fk',
      schema: 'sales',
      table: 'orders',
      targetSchema: 'sales',
      targetTable: 'customers',
      columns: [{ name: 'declared_customer_id', type: 'integer' }],
      targetColumns: [{ name: 'id', type: 'integer' }]
    }
  ],
  indexes: [
    pk('sales', 'customers'),
    index('sales', 'customers', ['email'], { unique: true }),
    pk('archive', 'customers'),
    pk('archive', 'accounts'),
    pk('sales', 'coupons'),
    index('sales', 'coupons', ['code'], { unique: true }),
    pk('sales', 'regions'),
    pk('sales', 'owners'),
    pk('sales', 'orders'),
    index('sales', 'orders', ['customer_id', 'id']),
    index('sales', 'orders', ['parent_id'], { partial: true })
  ],
  capped: []
};

const READ_AT = '2026-10-22T18:00:00.000Z';

describe('the Likely lines of a catalog', () => {
  const lines = likelyLines(CATALOG, READ_AT);
  const byId = new Map(lines.map((line) => [line.id, line]));

  it('a name that names a table of the same schema ends at its primary key, Likely', () => {
    const line = byId.get(likelyId('sales.orders', 'customer_id', 'sales.customers', 'id'));
    expect(line).toMatchObject({
      source: { collection: 'sales.orders', path: 'customer_id', columns: ['customer_id'] },
      target: { collection: 'sales.customers', path: 'id', columns: ['id'] },
      tier: 'likely',
      verdict: null,
      origin: 'scan',
      updatedAt: READ_AT,
      evidence: {
        valuesUnknown: 'not-checked',
        nameMatch: 'exact',
        sourceTypes: { bigint: 1 },
        targetType: 'integer',
        targetDocuments: 40,
        sourceIndexed: true,
        presence: { documents: 0, sampled: 0 }
      }
    });
    // The other schema's table of the same name is no line when the source's schema has one.
    expect(lines.some((l) => l.target.collection === 'archive.customers')).toBe(false);
  });

  it('a key word ends at the unique column of that name; an own-table name at its own key', () => {
    expect(byId.get(likelyId('sales.orders', 'coupon_code', 'sales.coupons', 'code'))?.tier).toBe(
      'likely'
    );
    const parent = byId.get(likelyId('sales.orders', 'parent_id', 'sales.orders', 'id'));
    expect(parent).toMatchObject({ tier: 'likely', evidence: { nameMatch: 'self' } });
    // A partial index serves no lookup, so the column is not indexed.
    expect(parent?.evidence?.sourceIndexed).toBe(false);
    expect(byId.get(likelyId('sales.orders', 'owner_id', 'sales.owners', 'id'))?.tier).toBe(
      'likely'
    );
    // With no table of the name in its own schema, another schema's table is the target.
    expect(byId.get(likelyId('sales.orders', 'account_id', 'archive.accounts', 'id'))?.tier).toBe(
      'likely'
    );
  });

  it('no line for a declared column, other type families, a weak name, a view or no key', () => {
    const sources = lines.map((line) => `${line.source.collection}.${line.source.path}`);
    expect(sources).not.toContain('sales.orders.declared_customer_id');
    // text against an integer key: the declared types say no.
    expect(sources).not.toContain('sales.orders.region_id');
    // A partial name with no value checked scores under Possible.
    expect(sources).not.toContain('sales.orders.billing_customer_id');
    expect(sources).not.toContain('sales.open_orders.customer_id');
    expect(sources).not.toContain('sales.orders.id');
    expect(lines).toHaveLength(5);
  });

  it('every line is the same for the same catalog', () => {
    expect(likelyLines(CATALOG, READ_AT)).toEqual(lines);
  });

  it("lines to same-name tables of two other schemas are each other's rivals", () => {
    const catalog: MapCatalog = {
      relations: [
        table('crm', 'customers', [col('id')]),
        table('billing', 'customers', [col('id')]),
        table('sales', 'orders', [col('id'), col('customer_id')])
      ],
      foreignKeys: [],
      indexes: [pk('crm', 'customers'), pk('billing', 'customers'), pk('sales', 'orders')],
      capped: []
    };
    const two = likelyLines(catalog, READ_AT);
    const crm = two.find((line) => line.target.collection === 'crm.customers');
    const billing = two.find((line) => line.target.collection === 'billing.customers');
    expect(crm?.evidence).toMatchObject({
      rivals: ['billing.customers'],
      rivalsChecked: 1,
      rivalsByName: true
    });
    expect(billing?.evidence?.rivals).toEqual(['crm.customers']);
    // A rival takes points off, as MongoDB's does, and both stay Likely until one is confirmed.
    expect(crm?.tier).toBe('likely');
    const alone = likelyLines({ ...catalog, relations: catalog.relations.slice(1) }, READ_AT);
    expect(alone[0]?.evidence?.rivals).toEqual([]);
    expect(alone[0]?.evidence).not.toHaveProperty('rivalsByName');
    expect(crm?.score).toBeLessThan(alone[0]?.score ?? 0);
    // One line to the source's own schema has no rival: the schema's table wins.
    expect(
      byId.get(likelyId('sales.orders', 'customer_id', 'sales.customers', 'id'))?.evidence
    ).toMatchObject({ rivals: [], rivalsChecked: 0 });
  });
});

describe('the keys a line ends at', () => {
  it('a partial unique index is no key, and no column is a line to itself', () => {
    const lines = likelyLines(
      {
        relations: [
          table('sales', 'coupons', [col('id'), col('code', 'text')]),
          table('sales', 'orders', [col('id'), col('coupon_code', 'text')]),
          table('sales', 'items', [col('item_id'), col('parent_id')])
        ],
        foreignKeys: [],
        indexes: [
          pk('sales', 'coupons'),
          index('sales', 'coupons', ['code'], { unique: true, partial: true }),
          pk('sales', 'orders'),
          pk('sales', 'items', 'item_id')
        ],
        capped: []
      },
      READ_AT
    );
    expect(
      lines.map((line) => `${line.source.path} -> ${line.target.collection}.${line.target.path}`)
    ).toEqual(['parent_id -> sales.items.item_id']);
  });
});

describe('the declared types branch of the scoring', () => {
  const evidence = {
    valuesUnknown: 'not-checked' as const,
    rivals: [],
    rivalsChecked: 0,
    nameMatch: 'exact' as const,
    sourceTypes: { integer: 1 },
    queryUses: 0,
    querySources: [],
    dbRef: false,
    presence: { documents: 0, sampled: 0 }
  };

  it('an exact name between one type family is Likely with no value; without it, not', () => {
    const base = { evidence, targetPath: '_id', valueType: 'integer' };
    expect(scoreRelationship({ ...base, declaredTypesMatch: true }).tier).toBe('likely');
    expect(scoreRelationship(base).tier).toBeNull();
    expect(
      scoreRelationship({
        ...base,
        evidence: { ...evidence, nameMatch: 'partial' },
        declaredTypesMatch: true
      }).tier
    ).toBeNull();
  });

  it("a type's family ignores its modifier", () => {
    expect(typeFamily('character varying(40)')).toBe('text');
    expect(typeFamily('numeric(10,2)')).toBe('number');
    expect(typeFamily('bigint')).toBe('number');
    expect(typeFamily('public.citext')).toBe('public.citext');
    expect(typeFamily('integer[]')).toBe('integer[]');
  });

  it("a check compares with `=` only types of pg_catalog's one family", () => {
    expect(comparesNatively('bigint', 'integer')).toBe(true);
    expect(comparesNatively('character varying(40)', 'text')).toBe(true);
    expect(comparesNatively('uuid', 'text')).toBe(false);
    expect(comparesNatively('public.citext', 'text')).toBe(false);
    expect(comparesNatively('public.ltree', 'public.ltree')).toBe(false);
  });
});
