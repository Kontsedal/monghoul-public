import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  type CachedRow,
  type CatalogScope,
  SqlCatalogCache,
  type SqlCatalogEngine,
  type SqlCatalogItem
} from '@sidecar/providers/sql/catalog/sqlCatalogCache';
import {
  type SqlPinEngine,
  SqlPinsRepository
} from '@sidecar/providers/sql/catalog/sqlPinsRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import z from 'zod';

/**
 * The scope rules of the SQL catalog cache and the pin rules of the SQL pins repository on a real
 * SQLite store: what one profile or one engine does to the rows of another.
 */

let store: ReturnType<typeof createTestDatabase>;
let clock = 1000;

const engineOf = (providerId: string): SqlCatalogEngine<SqlCatalogItem> => ({
  providerId,
  itemOf: (row) => ({ ...row, hasChildren: false })
});

function addProfile(id: string, revision = 1) {
  store.sqlite
    .query(
      `INSERT INTO connections (id, provider_id, config_revision, provider_config_version, provider_config, name, uri, created_at, updated_at) VALUES ('${id}', 'postgresql', ${revision}, 1, '{}', 'Profile ${id}', NULL, 0, 0)`
    )
    .run();
}

beforeEach(() => {
  store = createTestDatabase('sql-catalog-scopes');
  clock = 1000;
  addProfile('a');
  addProfile('b');
});
afterEach(() => {
  store.sqlite.close();
  cleanupTestDatabase(store.path);
});

const cacheOf = (providerId = 'postgresql') =>
  new SqlCatalogCache(engineOf(providerId), store.db, () => clock);

const scopeOf = (connectionId: string, parentKey = 'parent'): CatalogScope => ({
  connectionId,
  parentKey,
  kinds: ['table'],
  showSystem: false
});

function row(connectionId: string, name: string, parentKey = 'parent'): CachedRow {
  return {
    item: {
      id: `r-${connectionId}-${parentKey}-${name}`,
      locator: { kind: 'table', name },
      kind: 'table',
      name,
      parentKey,
      hasChildren: false,
      metadata: {}
    },
    locatorKey: `lk-${connectionId}-${parentKey}-${name}`,
    oid: '0'
  };
}

/** One complete listing of `scope` at `revision`, later than the one before it. */
function listOnce(
  cache: SqlCatalogCache<SqlCatalogItem>,
  scope: CatalogScope,
  rows: CachedRow[],
  revision = 1
) {
  clock += 10;
  const listing = cache.beginListing(scope, revision);
  return cache.writePage(scope, revision, listing, rows, true);
}

const namesOf = (rows: CachedRow[]) => rows.map((r) => r.item.name);

describe('a complete listing and other profiles', () => {
  it('marks stale only the rows of its own profile', () => {
    const cache = cacheOf();
    listOnce(cache, scopeOf('b'), [row('b', 'x')]);
    listOnce(cache, scopeOf('a'), [row('a', 'y')]);
    // The listing of `a` saw no row of `b`, and must not take one.
    expect(namesOf(cache.readPage(scopeOf('b'), 1, null, 10))).toEqual(['x']);
    expect(namesOf(cache.readPage(scopeOf('a'), 1, null, 10))).toEqual(['y']);
    listOnce(cache, scopeOf('a'), []);
    expect(cache.readPage(scopeOf('a'), 1, null, 10)).toEqual([]);
    expect(namesOf(cache.readPage(scopeOf('b'), 1, null, 10))).toEqual(['x']);
  });
});

describe('a new listing of a known scope', () => {
  it('is partial again, also after a complete one', () => {
    const cache = cacheOf();
    const scope = scopeOf('a');
    listOnce(cache, scope, [row('a', 'x')]);
    expect(cache.stateOf(scope, 1).coverage).toBe('complete');
    clock += 10;
    cache.beginListing(scope, 1);
    expect(cache.stateOf(scope, 1).coverage).toBe('partial');
  });
});

describe('a complete listing and older revisions', () => {
  it('removes the rows of an older revision without marking them stale', () => {
    const cache = cacheOf();
    const scope = scopeOf('a');
    listOnce(cache, scope, [row('a', 'x')], 1);
    store.sqlite.query("UPDATE connections SET config_revision = 2 WHERE id = 'a'").run();
    const result = listOnce(cache, scope, [], 2);
    expect(result.changed).toBe(false);
    const left = store.sqlite
      .query("SELECT count(*) AS n FROM provider_resources WHERE connection_id = 'a'")
      .get() as {
      n: number;
    };
    expect(left.n).toBe(0);
  });
});

describe('markProfileStale', () => {
  it('marks the scopes of one profile and leaves the others', () => {
    const cache = cacheOf();
    listOnce(cache, scopeOf('a'), [row('a', 'x')]);
    listOnce(cache, scopeOf('b'), [row('b', 'y')]);
    cache.markProfileStale('a');
    expect(cache.stateOf(scopeOf('a'), 1).coverage).toBe('stale');
    expect(cache.stateOf(scopeOf('b'), 1).coverage).toBe('complete');
  });
});

describe('cachedResources', () => {
  it('reads only the rows of its own engine', () => {
    const postgres = cacheOf('postgresql');
    const clickhouse = cacheOf('clickhouse');
    listOnce(postgres, scopeOf('a', 'pg-parent'), [row('a', 'pg-row', 'pg-parent')]);
    listOnce(clickhouse, scopeOf('a', 'ch-parent'), [row('a', 'ch-row', 'ch-parent')]);
    expect(postgres.cachedResources(['a'], 0, 10).map((r) => r.item.name)).toEqual(['pg-row']);
    expect(clickhouse.cachedResources(['a'], 0, 10).map((r) => r.item.name)).toEqual(['ch-row']);
  });
});

describe('the pins of an engine', () => {
  const pinEngine = (providerId: string): SqlPinEngine<{ kind: string; name: string }> => ({
    providerId,
    locatorSchema: z.object({ kind: z.string(), name: z.string() }),
    locatorKey: (locator) => `${providerId}:${locator.name}`,
    parentKey: () => 'parent',
    displayName: (locator) => locator.name,
    isSystem: () => false
  });

  it('deletes one pin and keeps the others', () => {
    const pins = new SqlPinsRepository(pinEngine('postgresql'), store.db);
    const [first, second] = store.db.transaction((tx) => [
      pins.insertIn(tx, 'a', { kind: 'table', name: 'one' }, 1),
      pins.insertIn(tx, 'a', { kind: 'table', name: 'two' }, 2)
    ]);
    store.db.transaction((tx) => pins.deleteIn(tx, first?.id ?? ''));
    expect(pins.ids()).toEqual([second?.id ?? '']);
  });

  it('lists only the pins of its own engine', () => {
    const postgres = new SqlPinsRepository(pinEngine('postgresql'), store.db);
    const clickhouse = new SqlPinsRepository(pinEngine('clickhouse'), store.db);
    store.db.transaction((tx) => {
      postgres.insertIn(tx, 'a', { kind: 'table', name: 'pg-pin' }, 1);
      clickhouse.insertIn(tx, 'a', { kind: 'table', name: 'ch-pin' }, 2);
    });
    expect(postgres.list().map((pin) => pin.displayName)).toEqual(['pg-pin']);
    expect(clickhouse.list().map((pin) => pin.displayName)).toEqual(['ch-pin']);
  });
});
