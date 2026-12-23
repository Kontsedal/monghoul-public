import { describe, expect, it } from 'bun:test';
import { mapIdentifier, nodeKey } from '@shared/providers/postgresql/postgresqlMapKey';
import type { ScanRow } from '@sidecar/databaseMap/databaseMapRepository';
import { buildPostgresqlMap, type MapCatalog } from '@sidecar/databaseMap/sql/postgresqlMap';
import {
  createPostgresqlMapProvider,
  type PostgresqlMapProviderDeps
} from '@sidecar/databaseMap/sql/postgresqlMapProvider';
import { RowReadDeniedError } from '@sidecar/databaseMap/sql/postgresqlMapRow';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { rejection } from '@tests/helpers/rejection';

/**
 * The PostgreSQL map from its catalog: the node keys, the exact lines with their ordered columns,
 * the gaps and the catalog findings; the provider's snapshot when the server does not answer.
 */

const col = (name: string, type = 'integer', notNull = true) => ({ name, type, notNull });

const CATALOG: MapCatalog = {
  relations: [
    {
      schema: 'sales',
      name: 'orders',
      kind: 'table',
      estimate: 10,
      partitions: 0,
      columns: [col('id'), col('customer_id'), col('region', 'text', false), col('code', 'bigint')]
    },
    {
      schema: 'sales',
      name: 'customers',
      kind: 'table',
      estimate: 5,
      partitions: 0,
      columns: [col('id'), col('region', 'text')]
    },
    {
      schema: 'Reporting',
      name: 'Monthly Sales',
      kind: 'materialized-view',
      estimate: null,
      partitions: 0,
      columns: [col('month', 'date')]
    },
    {
      schema: 'sales',
      name: 'events',
      kind: 'partitioned-table',
      estimate: 0,
      partitions: 3,
      columns: [col('at', 'date')]
    },
    {
      schema: 'sales',
      name: 'open_orders',
      kind: 'view',
      estimate: null,
      partitions: 0,
      columns: [col('id')]
    }
  ],
  foreignKeys: [
    {
      name: 'orders_customer_fk',
      schema: 'sales',
      table: 'orders',
      targetSchema: 'sales',
      targetTable: 'customers',
      columns: [
        { name: 'customer_id', type: 'integer' },
        { name: 'region', type: 'text' }
      ],
      targetColumns: [
        { name: 'id', type: 'integer' },
        { name: 'region', type: 'text' }
      ]
    },
    {
      name: 'orders_code_fk',
      schema: 'sales',
      table: 'orders',
      targetSchema: 'sales',
      targetTable: 'customers',
      columns: [{ name: 'code', type: 'bigint' }],
      targetColumns: [{ name: 'id', type: 'integer' }]
    },
    {
      name: 'orders_secret_fk',
      schema: 'sales',
      table: 'orders',
      targetSchema: 'hidden',
      targetTable: 'secrets',
      columns: [{ name: 'id', type: 'integer' }],
      targetColumns: [{ name: 'id', type: 'integer' }]
    }
  ],
  indexes: [
    {
      schema: 'sales',
      table: 'orders',
      name: 'orders_pkey',
      primary: true,
      unique: true,
      partial: false,
      columns: ['id']
    },
    // Leads with the composite key's columns in the other order: it serves the key.
    {
      schema: 'sales',
      table: 'orders',
      name: 'orders_cr',
      primary: false,
      unique: false,
      partial: false,
      columns: ['region', 'customer_id', 'id']
    },
    // A partial index on `code` does not serve every lookup of it.
    {
      schema: 'sales',
      table: 'orders',
      name: 'orders_code',
      primary: false,
      unique: false,
      partial: true,
      columns: ['code']
    },
    {
      schema: 'sales',
      table: 'customers',
      name: 'customers_pkey',
      primary: true,
      unique: true,
      partial: false,
      columns: ['id']
    }
  ],
  capped: ['foreignKeys']
};

const READ_AT = '2026-10-22T13:00:00.000Z';

describe('the node keys', () => {
  it('a plain lower-case name is bare; any other is quoted, so a dot splits schema and name', () => {
    expect(nodeKey('sales', 'orders')).toBe('sales.orders');
    expect(nodeKey('Reporting', 'Monthly Sales')).toBe('"Reporting"."Monthly Sales"');
    expect(mapIdentifier('a.b')).toBe('"a.b"');
    expect(mapIdentifier('say "hi"')).toBe('"say ""hi"""');
    expect(mapIdentifier('_x9')).toBe('_x9');
  });
});

describe('the map of a catalog', () => {
  const map = buildPostgresqlMap(CATALOG, READ_AT);

  it('a node per readable relation, grouped by schema, with its columns', () => {
    expect(map.collections.map((c) => [c.name, c.group, c.kind, c.partitions])).toEqual([
      ['sales.orders', 'sales', 'table', undefined],
      ['sales.customers', 'sales', 'table', undefined],
      ['"Reporting"."Monthly Sales"', 'Reporting', 'materialized-view', undefined],
      ['sales.events', 'sales', 'table', 3],
      ['sales.open_orders', 'sales', 'view', undefined]
    ]);
    expect(map.collections[0]).toMatchObject({
      relation: { schema: 'sales', name: 'orders' },
      status: 'done',
      fields: [
        { path: 'id', depth: 0, type: 'integer', optional: false },
        { path: 'customer_id', depth: 0, type: 'integer', optional: false },
        { path: 'region', depth: 0, type: 'text', optional: true },
        { path: 'code', depth: 0, type: 'bigint', optional: false }
      ]
    });
  });

  it('a declared foreign key is a verified catalog line with its columns in key order', () => {
    expect(map.relationships[0]).toEqual({
      id: 'catalog:sales.orders:orders_customer_fk',
      source: {
        collection: 'sales.orders',
        path: 'customer_id',
        columns: ['customer_id', 'region']
      },
      target: { collection: 'sales.customers', path: 'id', columns: ['id', 'region'] },
      tier: 'verified',
      score: 100,
      evidence: null,
      verdict: null,
      origin: 'catalog',
      updatedAt: READ_AT
    });
    expect(map.relationships).toHaveLength(2);
  });

  it('a key into an unreadable relation is a gap, and a cap is a gap', () => {
    expect(map.gaps).toEqual([
      { kind: 'fields', message: 'The map shows the first 5,000 foreign keys.' },
      {
        collection: 'sales.orders',
        kind: 'unauthorized',
        message:
          'The foreign key orders_secret_fk of sales.orders points at hidden.secrets, and this login cannot read hidden.secrets.'
      }
    ]);
    // A source the login cannot read is the one named; past the relation cap, the cap is.
    const unreadSource = buildPostgresqlMap(
      { ...CATALOG, relations: CATALOG.relations.filter((r) => r.name !== 'orders'), capped: [] },
      READ_AT
    );
    expect(unreadSource.gaps[0]?.message).toBe(
      'The foreign key orders_customer_fk of sales.orders points at sales.customers, and this login cannot read sales.orders.'
    );
    const capped = buildPostgresqlMap({ ...CATALOG, capped: ['relations'] }, READ_AT);
    expect(capped.gaps.find((gap) => gap.collection === 'sales.orders')).toEqual({
      collection: 'sales.orders',
      kind: 'fields',
      message:
        "The foreign key orders_secret_fk of sales.orders points at hidden.secrets, and hidden.secrets is past the map's relation cap."
    });
  });

  it('the catalog findings: an unindexed key, a type mismatch, a table with no primary key', () => {
    expect(map.findings).toEqual([
      {
        id: 'foreign-key-no-index:sales.orders:orders_code_fk',
        kind: 'foreign-key-no-index',
        collection: 'sales.orders',
        path: 'code',
        hidden: false,
        relationshipId: 'catalog:sales.orders:orders_code_fk',
        target: 'sales.customers',
        columns: ['code'],
        sql: 'CREATE INDEX ON "sales"."orders" ("code");'
      },
      {
        id: 'type-mismatch:sales.orders:orders_code_fk',
        kind: 'type-mismatch',
        collection: 'sales.orders',
        path: 'code',
        hidden: false,
        relationshipId: 'catalog:sales.orders:orders_code_fk',
        target: 'sales.customers',
        pairs: [{ column: 'code', type: 'bigint', targetColumn: 'id', targetType: 'integer' }],
        sql: 'ALTER TABLE "sales"."orders" ALTER COLUMN "code" TYPE integer;'
      },
      {
        id: 'no-primary-key:sales.events',
        kind: 'no-primary-key',
        collection: 'sales.events',
        hidden: false,
        sql: '-- Name the columns that identify one row.\nALTER TABLE "sales"."events" ADD PRIMARY KEY (column_name);'
      }
    ]);
  });
});

describe('the PostgreSQL map provider', () => {
  type RowRead = Parameters<PostgresqlMapProviderDeps['readRow']>[2];
  function setup(
    read: () => Promise<MapCatalog>,
    readRow: (read: RowRead) => ReturnType<PostgresqlMapProviderDeps['readRow']> = async () => ({
      columns: [],
      row: null
    })
  ) {
    const rows: ScanRow[] = [];
    const rowReads: RowRead[] = [];
    let catalogReads = 0;
    let clock = Date.parse(READ_AT);
    const provider = createPostgresqlMapProvider({
      readCatalog: () => {
        catalogReads++;
        return read();
      },
      readRow: (_id, _database, rowRead) => {
        rowReads.push(rowRead);
        clock += 4;
        return readRow(rowRead);
      },
      checkLine: async () => {
        throw new Error('No check in these cases');
      },
      repository: {
        latestScan: async () => rows.at(-1) ?? null,
        insertScan: async (row) => {
          rows.push(row as ScanRow);
        },
        updateScan: async (id, patch) => {
          const row = rows.find((r) => r.id === id);
          if (row) Object.assign(row, patch);
        },
        deleteScans: async () => {
          const n = rows.length;
          rows.length = 0;
          return n;
        },
        // This catalog has no Likely line; the stored lines have their own cases.
        listRelationships: async () => [],
        getRelationship: async () => null,
        upsertMeasured: async () => {},
        addRelationship: async () => '',
        deleteRelationship: async () => {}
      },
      hiddenFindingIds: () => new Set(['no-primary-key:sales.events']),
      operations: new OperationsModel(),
      broadcast: () => {},
      now: () => clock
    });
    return { provider, rows, rowReads, catalogReads: () => catalogReads };
  }
  const target = { connectionId: 'pg-1', dbName: 'shop' };

  it('reads the catalog, keeps one map row, and marks the hidden findings', async () => {
    const { provider, rows } = setup(async () => CATALOG);
    const map = await provider.map(target);
    expect(map).toMatchObject({
      connectionId: 'pg-1',
      dbName: 'shop',
      providerId: 'postgresql',
      scannedAt: READ_AT,
      scan: { status: 'finished', found: { verified: 2, likely: 0 }, remaining: 0 }
    });
    expect(map.findings.find((f) => f.kind === 'no-primary-key')?.hidden).toBe(true);
    expect(map.findings.find((f) => f.kind === 'type-mismatch')?.hidden).toBe(false);
    await provider.map(target);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'finished', summary: { kind: 'catalog' } });
  });

  it('a server that does not answer opens the saved map with a gap; with none it refuses', async () => {
    let answer: () => Promise<MapCatalog> = async () => CATALOG;
    const { provider } = setup(() => answer());
    await provider.map(target);
    answer = async () => {
      throw new Error('connect ECONNREFUSED');
    };
    const map = await provider.map(target);
    expect(map.relationships).toHaveLength(2);
    expect(map.scan?.gaps.at(-1)).toEqual({
      kind: 'error',
      message: `The server did not answer, so this is the map read at ${READ_AT}: connect ECONNREFUSED`
    });
    const empty = setup(async () => {
      throw new Error('connect ECONNREFUSED');
    });
    expect((await rejection<Error>(empty.provider.map(target))).message).toBe(
      'connect ECONNREFUSED'
    );
  });

  const signal = new AbortController().signal;
  const customer = {
    ...target,
    collection: 'sales.customers',
    path: 'id',
    columns: ['id', 'region'],
    value: ['7', 'eu']
  };

  it("hints are the saved map's declared lines; with no saved map, one catalog read", async () => {
    const { provider, catalogReads } = setup(async () => CATALOG);
    const hints = await provider.hints?.(target);
    expect(catalogReads()).toBe(1);
    expect(hints?.scannedAt).toBe(READ_AT);
    expect(hints?.relationships[0]).toEqual({
      id: 'catalog:sales.orders:orders_customer_fk',
      source: {
        collection: 'sales.orders',
        path: 'customer_id',
        columns: ['customer_id', 'region']
      },
      target: { collection: 'sales.customers', path: 'id', columns: ['id', 'region'] },
      shown: 'verified',
      summary: 'Declared foreign key orders_customer_fk.',
      many: false,
      as: 'customers'
    });
    expect(hints?.relationships).toHaveLength(2);
    await provider.hints?.(target);
    expect(catalogReads()).toBe(1);
  });

  it('savedOnly hints read no catalog: none with no saved map, the saved lines after one', async () => {
    const { provider, catalogReads } = setup(async () => CATALOG);
    expect(await provider.hints?.(target, { savedOnly: true })).toEqual({ relationships: [] });
    expect(catalogReads()).toBe(0);
    await provider.map(target);
    const hints = await provider.hints?.(target, { savedOnly: true });
    expect(catalogReads()).toBe(1);
    expect(hints?.relationships).toHaveLength(2);
    expect(hints?.scannedAt).toBe(READ_AT);
  });

  it('a reference reads its one row by every key column, as the peek document', async () => {
    const { provider, rowReads } = setup(
      async () => CATALOG,
      async (read) => ({
        columns: [
          { name: 'id', category: 'integer' },
          { name: 'region', category: 'text' },
          { name: 'vip', category: 'boolean' }
        ],
        row: read.values[0] === '7' ? ['7', 'eu', 't'] : null
      })
    );
    expect(await provider.follow(customer, signal)).toEqual({
      document: { id: 7, region: 'eu', vip: true },
      ms: 4
    });
    expect(rowReads).toEqual([
      {
        relation: { schema: 'sales', name: 'customers' },
        columns: ['id', 'region'],
        values: ['7', 'eu']
      }
    ]);
    // One column: `path` alone, and a single value.
    const one = await provider.follow(
      { ...target, collection: 'sales.customers', path: 'id', value: '9' },
      signal
    );
    expect(one.document).toBeNull();
    expect(rowReads.at(-1)?.columns).toEqual(['id']);
  });

  it('a peek names the values it cut', async () => {
    const { provider } = setup(
      async () => CATALOG,
      async () => ({
        columns: [
          { name: 'id', category: 'integer' },
          { name: 'region', category: 'text' }
        ],
        row: ['7', 'r'.repeat(5000)]
      })
    );
    const answer = await provider.follow(customer, signal);
    expect(answer.cut).toEqual(['region']);
    expect(String(answer.document?.['region'])).toContain('(cut: 5,000 characters)');
  });

  it('a peek names its JSON columns, and keeps their text', async () => {
    const { provider } = setup(
      async () => CATALOG,
      async () => ({
        columns: [
          { name: 'id', category: 'integer' },
          { name: 'profile', category: 'json' }
        ],
        row: ['7', '{"tier": "gold"}']
      })
    );
    expect(await provider.follow(customer, signal)).toEqual({
      document: { id: 7, profile: '{"tier": "gold"}' },
      ms: 4,
      json: ['profile']
    });
  });

  it('a reference that no saved line ends at, or with values that do not fit, reads nothing', async () => {
    const { provider, rowReads } = setup(async () => CATALOG);
    for (const input of [
      { ...customer, value: ['7'] },
      { ...customer, value: ['7', 8] },
      { ...customer, value: 7 },
      { ...customer, path: 'region' },
      { ...customer, columns: ['region', 'id'], path: 'region' },
      { ...customer, path: 'region', columns: ['region'], value: ['eu'] },
      { ...customer, collection: 'sales.orders' },
      { ...customer, collection: 'hidden.secrets' }
    ]) {
      const error = await rejection<{ code: string }>(provider.follow(input, signal));
      expect(error.code).toBe('BAD_REQUEST');
    }
    expect(rowReads).toEqual([]);
  });

  it('a login that cannot read the target is FORBIDDEN, with the relation named', async () => {
    const { provider } = setup(
      async () => CATALOG,
      async () => {
        throw new RowReadDeniedError();
      }
    );
    const error = await rejection<{ code: string; message: string }>(
      provider.follow(customer, signal)
    );
    expect(error).toMatchObject({
      code: 'FORBIDDEN',
      message: 'This login cannot read sales.customers.'
    });
    const other = setup(
      async () => CATALOG,
      async () => {
        throw new Error('canceling statement due to statement timeout');
      }
    );
    expect((await rejection<Error>(other.provider.follow(customer, signal))).message).toBe(
      'canceling statement due to statement timeout'
    );
  });
});
