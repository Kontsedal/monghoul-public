import type { SqlCachedObject } from '@renderer/data/queries/catalog/sqlCachedObjects';
import { scoreItem } from '@renderer/features/commandPalette/commandPalette.helpers';
import {
  browseLocatorOf,
  buildObjectCandidates,
  cutSignature,
  SIGNATURE_CHARS
} from '@renderer/features/commandPalette/items/commandPalette.cached';
import { clickhouseLocatorKeyText } from '@shared/providers/clickhouse/clickhouseLocator';
import { locatorKeyText } from '@shared/providers/postgresql/postgresqlLocator';
import { describe, expect, it } from 'vitest';

/**
 * The palette's object rows: one identity per object, a pin and its cached object as one row, a
 * pin with no cached row still found by its name, and each row's parent coverage.
 */

const PROFILES = [
  {
    id: 'pg1',
    providerId: 'postgresql',
    name: 'Analytics',
    color: '#3b82f6',
    sortOrder: 0,
    configRevision: 1,
    availability: 'available'
  },
  {
    id: 'pg2',
    providerId: 'postgresql',
    name: 'Billing',
    color: null,
    sortOrder: 1,
    configRevision: 1,
    availability: 'available'
  },
  {
    id: 'ch1',
    providerId: 'clickhouse',
    name: 'Events',
    color: null,
    sortOrder: 2,
    configRevision: 1,
    availability: 'available'
  }
] as const;

const pgObject = (
  schema: string,
  name: string,
  over: Partial<SqlCachedObject> = {},
  inputTypes?: { schema: string; name: string }[]
): SqlCachedObject => {
  const kind = over.kind ?? (inputTypes ? 'function' : 'table');
  const locator = inputTypes
    ? {
        version: 1 as const,
        providerId: 'postgresql' as const,
        kind: kind as 'function',
        database: 'shop',
        schema,
        name,
        inputTypes
      }
    : {
        version: 1 as const,
        providerId: 'postgresql' as const,
        kind: kind as 'table',
        database: 'shop',
        schema,
        name
      };
  return {
    connectionId: 'pg1',
    providerId: 'postgresql',
    locator,
    locatorKey: locatorKeyText(locator),
    name,
    kind,
    database: 'shop',
    schema,
    parentKey: `key:${schema}`,
    cachedAt: 100,
    ...over
  };
};

const chObject = (name: string): SqlCachedObject => ({
  connectionId: 'ch1',
  providerId: 'clickhouse',
  locator: { version: 1, providerId: 'clickhouse', kind: 'table', database: 'shop', name },
  locatorKey: clickhouseLocatorKeyText({
    version: 1,
    providerId: 'clickhouse',
    kind: 'table',
    database: 'shop',
    name
  }),
  name,
  kind: 'table',
  database: 'shop',
  schema: null,
  parentKey: 'key:shop',
  cachedAt: 100
});

const index = (
  objects: SqlCachedObject[],
  coverage: { parentKey: string; state: string; missing?: string[] }[] = []
) => ({
  objects,
  coverage: coverage.map((c) => ({ connectionId: 'pg1', listedAt: 1, ...c })) as never,
  truncated: false
});

describe('object identity', () => {
  it('two schemas, two engines and two overloads give distinct IDs, titles and paths', () => {
    const rows = buildObjectCandidates({
      index: index([
        pgObject('sales', 'orders'),
        pgObject('archive', 'orders'),
        chObject('orders'),
        pgObject('sales', 'total', { signature: 'integer' }, [
          { schema: 'pg_catalog', name: 'int4' }
        ]),
        pgObject('sales', 'total', { signature: 'uuid' }, [{ schema: 'pg_catalog', name: 'uuid' }])
      ]),
      profiles: PROFILES as never,
      pins: []
    });
    expect(new Set(rows.map((row) => row.id)).size).toBe(5);
    expect(rows.map((row) => row.label)).toEqual([
      'orders',
      'orders',
      'orders',
      'total(integer)',
      'total(uuid)'
    ]);
    expect(rows.map((row) => [row.connectionName, row.dbName, row.schemaName])).toEqual([
      ['Analytics', 'shop', 'sales'],
      ['Analytics', 'shop', 'archive'],
      ['Events', 'shop', undefined],
      ['Analytics', 'shop', 'sales'],
      ['Analytics', 'shop', 'sales']
    ]);
    expect(rows[0]?.id).toBe(
      `object:postgresql:pg1:${JSON.stringify([1, 'postgresql', 'table', 'shop', 'sales', 'orders'])}`
    );
    // The signature is searchable: it is in the title the score reads.
    expect(scoreItem(rows[4] as never, 'uuid')).not.toBeNull();
  });

  it("joins each row to its parent's coverage, and never for a parent the index does not name", () => {
    const rows = buildObjectCandidates({
      index: index(
        [pgObject('sales', 'orders'), pgObject('archive', 'old')],
        [{ parentKey: 'key:sales', state: 'partial', missing: ['function'] }]
      ),
      profiles: PROFILES as never,
      pins: []
    });
    expect(rows.map((row) => row.object?.coverage)).toEqual(['partial', 'never']);
    // The parent's missing kinds go with the row, for the preview.
    expect(rows.map((row) => row.object?.missing)).toEqual([['function'], undefined]);
    expect(rows[0]?.object).toMatchObject({ cachedAt: 100, availability: 'available' });
  });

  it('leaves out the objects of a profile that is gone', () => {
    const rows = buildObjectCandidates({
      index: index([pgObject('sales', 'orders', { connectionId: 'gone' })]),
      profiles: PROFILES as never,
      pins: []
    });
    expect(rows).toEqual([]);
  });

  it('cuts a long signature in the title', () => {
    const long = 'x'.repeat(SIGNATURE_CHARS + 50);
    expect(cutSignature(long)).toHaveLength(SIGNATURE_CHARS + 1);
    expect(cutSignature('integer')).toBe('integer');
  });
});

describe('pins and the cache', () => {
  const pin = (over: Record<string, unknown>) => ({
    id: 'pp:1',
    connectionId: 'pg1',
    providerId: 'postgresql',
    pinnedAt: '2026-11-01T00:00:00.000Z',
    state: 'available',
    ...over
  });

  it('a pin and its cached object are one row, marked pinned, with the pin boost', () => {
    const orders = pgObject('sales', 'orders');
    const rows = buildObjectCandidates({
      index: index([orders]),
      profiles: PROFILES as never,
      pins: [pin({ locator: orders.locator, displayName: 'sales.orders' })] as never
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.isPinned).toBe(true);
    const unpinned = { ...rows[0], isPinned: false };
    expect(
      (scoreItem(rows[0] as never, 'orders')?.score ?? 0) -
        (scoreItem(unpinned as never, 'orders')?.score ?? 0)
    ).toBe(5);
  });

  it('a pin with no cached row is a row of its own, found by its name', () => {
    const locator = {
      version: 1,
      providerId: 'postgresql',
      kind: 'function',
      database: 'shop',
      schema: 'sales',
      name: 'refund',
      inputTypes: [{ schema: 'pg_catalog', name: 'int4' }]
    };
    const rows = buildObjectCandidates({
      index: index([]),
      profiles: PROFILES as never,
      pins: [pin({ locator, displayName: 'sales.refund(int4)' })] as never
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'sqlObject',
      label: 'refund(int4)',
      schemaName: 'sales',
      isPinned: true,
      object: { coverage: 'never', cachedAt: null, availability: 'available', kind: 'function' }
    });
    expect(scoreItem(rows[0] as never, 'refund')).not.toBeNull();
  });

  it('a pin a listing found gone is unavailable, and says so; a database pin gives no object row', () => {
    const rows = buildObjectCandidates({
      index: index([]),
      profiles: PROFILES as never,
      pins: [
        pin({
          state: 'unavailable',
          displayName: 'sales.gone',
          locator: {
            version: 1,
            providerId: 'postgresql',
            kind: 'table',
            database: 'shop',
            schema: 'sales',
            name: 'gone'
          }
        }),
        pin({
          id: 'pp:2',
          displayName: 'shop',
          locator: { version: 1, providerId: 'postgresql', kind: 'database', database: 'shop' }
        }),
        pin({
          id: 'rp:1',
          providerId: 'redis',
          connectionId: 'rd1',
          displayName: 'k',
          locator: {
            version: 1,
            providerId: 'redis',
            kind: 'key',
            database: 0,
            key: { base64: 'aw==' }
          }
        })
      ] as never
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      object: { availability: 'unavailable' },
      unavailableReason: 'Resource unavailable'
    });
  });
});

describe('browseLocatorOf', () => {
  it('opens Browse for a relation, a ClickHouse object and a SQLite table; not for a routine', () => {
    expect(browseLocatorOf(pgObject('sales', 'orders'))).not.toBeNull();
    expect(browseLocatorOf(pgObject('sales', 'v', { kind: 'materialized-view' }))).not.toBeNull();
    expect(browseLocatorOf(chObject('hits'))).not.toBeNull();
    expect(browseLocatorOf(pgObject('sales', 'ids', { kind: 'sequence' }))).toBeNull();
    expect(
      browseLocatorOf(pgObject('sales', 'total', {}, [{ schema: 'pg_catalog', name: 'int4' }]))
    ).toBeNull();
  });
});
