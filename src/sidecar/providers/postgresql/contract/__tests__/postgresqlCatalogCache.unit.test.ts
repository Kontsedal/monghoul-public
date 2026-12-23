import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlItemMetadata } from '@shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import {
  type CachedRow,
  type CatalogScope,
  ListingSuperseded,
  PostgresqlCatalogCache
} from '@sidecar/providers/postgresql/contract/postgresqlCatalogCache';
import {
  locatorKey,
  parentKey,
  providerResourceId
} from '@sidecar/providers/postgresql/contract/postgresqlLocator';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * The PostgreSQL catalog cache: one transaction per page, the generations, the overlap guard, stale
 * marking after a complete listing only, and cached reads of the current revision.
 */

let store: ReturnType<typeof createTestDatabase>;
let cache: PostgresqlCatalogCache;
let clock = 1000;

beforeEach(() => {
  store = createTestDatabase('pg-catalog-cache');
  store.sqlite
    .query(
      "INSERT INTO connections (id, provider_id, config_revision, provider_config_version, provider_config, name, uri, created_at, updated_at) VALUES ('pg-1', 'postgresql', 1, 1, '{}', 'PG', NULL, 0, 0)"
    )
    .run();
  clock = 1000;
  cache = new PostgresqlCatalogCache(store.db, () => clock);
});
afterEach(() => {
  store.sqlite.close();
  cleanupTestDatabase(store.path);
});

const SCHEMA: PostgresqlLocator = {
  version: 1,
  providerId: 'postgresql',
  kind: 'schema',
  database: 'shop',
  schema: 'sales'
};
const DATABASE: PostgresqlLocator = {
  version: 1,
  providerId: 'postgresql',
  kind: 'database',
  database: 'shop'
};

function scope(
  kinds: string[],
  parent: PostgresqlLocator = SCHEMA,
  showSystem = false
): CatalogScope {
  return { connectionId: 'pg-1', parentKey: locatorKey(parent), kinds, showSystem };
}

function row(
  kind: string,
  name: string,
  oid: string,
  metadata?: PostgresqlItemMetadata
): CachedRow {
  const locator =
    kind === 'schema'
      ? ({ ...DATABASE, kind: 'schema', schema: name } as PostgresqlLocator)
      : kind === 'function'
        ? ({
            ...SCHEMA,
            kind,
            name,
            // An overload per OID, so equal names keep distinct locators.
            inputTypes: [{ schema: 'pg_catalog', name: `t${oid}` }]
          } as PostgresqlLocator)
        : ({ ...SCHEMA, kind, name } as PostgresqlLocator);
  const key = locatorKey(locator);
  return {
    item: {
      id: providerResourceId('pg-1', key),
      locator,
      kind: locator.kind,
      name,
      parentKey: parentKey(locator),
      hasChildren: kind === 'schema',
      metadata:
        metadata ??
        (kind === 'view' || kind === 'table'
          ? { kind, estimatedRows: null, partitioned: false, canSelectTable: true }
          : ({ kind } as PostgresqlItemMetadata))
    },
    locatorKey: key,
    oid
  };
}

const names = (rows: CachedRow[]) => rows.map((r) => `${r.item.kind}:${r.item.name}`);

/** Lists `rows` as one complete listing of `s` at revision 1. */
function listOnce(s: CatalogScope, rows: CachedRow[]) {
  clock += 10;
  const listing = cache.beginListing(s, 1);
  return cache.writePage(s, 1, listing, rows, true);
}

const setRevision = (revision: number) =>
  store.sqlite
    .query(`UPDATE connections SET config_revision = ${revision} WHERE id = 'pg-1'`)
    .run();

describe('a listing and its cached read', () => {
  it('a new scope is never listed; a listing is partial, then complete', () => {
    const tables = scope(['table']);
    expect(cache.stateOf(tables, 1)).toEqual({ coverage: 'never', listedAt: null });
    const listing = cache.beginListing(tables, 1);
    expect(cache.stateOf(tables, 1).coverage).toBe('partial');
    cache.writePage(tables, 1, listing, [row('table', 'b', '2')], false);
    cache.writePage(tables, 1, listing, [row('table', 'a', '1')], true);
    expect(cache.stateOf(tables, 1)).toEqual({ coverage: 'complete', listedAt: listing.startedAt });
  });

  it('reads in the listing order: UTF-8 bytes, the kind, then the OID as a number', () => {
    const all = scope(['function', 'table', 'view']);
    listOnce(all, [
      row('view', 'é', '5'),
      row('function', 'a', '100'),
      row('view', 'a', '3'),
      row('table', 'Z', '7'),
      row('function', 'a', '20')
    ]);
    // Equal name and kind (two overloads): the OID orders, 20 before 100.
    const read = cache.readPage(all, 1, null, 50);
    expect(names(read)).toEqual(['table:Z', 'function:a', 'function:a', 'view:a', 'view:é']);
    expect(read.map((r) => r.oid)).toEqual(['7', '20', '100', '3', '5']);
  });

  it('pages after a boundary with no repeat', () => {
    const all = scope(['table', 'view']);
    listOnce(all, [row('table', 'a', '1'), row('view', 'a', '2'), row('table', 'b', '3')]);
    const first = cache.readPage(all, 1, null, 2);
    const last = first.at(-1)!;
    const second = cache.readPage(
      all,
      1,
      { name: last.item.name, kind: last.item.kind, oid: last.oid },
      2
    );
    expect(names([...first, ...second])).toEqual(['table:a', 'view:a', 'table:b']);
  });

  it('pages between overloads by the OID as a number, with no repeat and no gap', () => {
    const all = scope(['function', 'table']);
    listOnce(all, [
      row('function', 'f', '100'),
      row('function', 'f', '9'),
      row('function', 'f', '20'),
      row('table', 'f', '1'),
      row('function', 'g', '2')
    ]);
    const read: CachedRow[] = [];
    let boundary: { name: string; kind: string; oid: string } | null = null;
    for (let page = 0; page < 5; page++) {
      const rows = cache.readPage(all, 1, boundary, 2);
      read.push(...rows);
      const last = rows.at(-1);
      if (!last) break;
      boundary = { name: last.item.name, kind: last.item.kind, oid: last.oid };
    }
    expect(read.map((r) => `${r.item.kind}:${r.item.name}:${r.oid}`)).toEqual([
      'function:f:9',
      'function:f:20',
      'function:f:100',
      'table:f:1',
      'function:g:2'
    ]);
  });

  it('a page reads idx_provider_resources_order from its boundary, with no sort', () => {
    const all = scope(['table', 'view']);
    listOnce(all, [row('table', 'a', '1'), row('view', 'b', '2')]);
    // The statement and the values readPage sends, read at the store's own prepare.
    const sent: { text: string; values: unknown[] }[] = [];
    const prepare = store.sqlite.prepare.bind(store.sqlite);
    store.sqlite.prepare = ((text: string) => {
      const statement = prepare(text);
      for (const method of ['all', 'values'] as const) {
        const run = statement[method].bind(statement) as (...values: unknown[]) => unknown;
        (statement as unknown as Record<string, unknown>)[method] = (...values: unknown[]) => {
          sent.push({ text, values });
          return run(...values);
        };
      }
      return statement;
    }) as typeof store.sqlite.prepare;
    cache.readPage(all, 1, null, 5);
    cache.readPage(all, 1, { name: 'a', kind: 'table', oid: '1' }, 5);
    store.sqlite.prepare = prepare;
    const plans = sent.map(({ text, values }) =>
      (
        store.sqlite.query(`EXPLAIN QUERY PLAN ${text}`).all(...(values as [])) as {
          detail: string;
        }[]
      )
        .map((step) => step.detail)
        .join(' | ')
    );
    expect(plans).toHaveLength(2);
    for (const plan of plans) {
      expect(plan).toContain('USING INDEX idx_provider_resources_order');
      expect(plan).not.toContain('TEMP B-TREE');
    }
    // The second page starts at its boundary in the index, not at the scope's first row.
    expect(plans[1]).toContain('(name,kind)>(?,?)');
  });

  it('keeps the item as listed, its locator and metadata, and no OID in the metadata', () => {
    const tables = scope(['table']);
    const listed = row('table', 'orders', '9', {
      kind: 'table',
      estimatedRows: 12,
      partitioned: true,
      canSelectTable: false
    });
    listOnce(tables, [listed]);
    const [read] = cache.readPage(tables, 1, null, 5);
    expect(read?.item).toEqual(listed.item);
    expect(read?.locatorKey).toBe(listed.locatorKey);
  });
});

describe('stale marking', () => {
  it('a complete listing marks unseen rows stale; a cached read leaves them out', () => {
    const tables = scope(['table']);
    listOnce(tables, [row('table', 'a', '1'), row('table', 'b', '2')]);
    const { changed } = listOnce(tables, [row('table', 'a', '1')]);
    expect(changed).toBe(true);
    expect(names(cache.readPage(tables, 1, null, 10))).toEqual(['table:a']);
  });

  it('a complete empty listing is cached-empty and stales every older row', () => {
    const tables = scope(['table']);
    listOnce(tables, [row('table', 'a', '1')]);
    listOnce(tables, []);
    expect(cache.readPage(tables, 1, null, 10)).toEqual([]);
    expect(cache.stateOf(tables, 1).coverage).toBe('complete');
  });

  it('a page that is not the last stales nothing', () => {
    const tables = scope(['table']);
    listOnce(tables, [row('table', 'a', '1'), row('table', 'b', '2')]);
    clock += 10;
    const listing = cache.beginListing(tables, 1);
    cache.writePage(tables, 1, listing, [row('table', 'a', '1')], false);
    expect(names(cache.readPage(tables, 1, null, 10))).toEqual(['table:a', 'table:b']);
  });

  it('a failed listing keeps the rows and marks the scope stale', () => {
    const tables = scope(['table']);
    listOnce(tables, [row('table', 'a', '1')]);
    clock += 10;
    const listing = cache.beginListing(tables, 1);
    cache.failListing(tables, listing);
    expect(cache.stateOf(tables, 1).coverage).toBe('stale');
    expect(names(cache.readPage(tables, 1, null, 10))).toEqual(['table:a']);
  });

  it('a complete Views listing does not stale Tables', () => {
    listOnce(scope(['table', 'view']), [row('table', 't', '1'), row('view', 'v', '2')]);
    listOnce(scope(['view']), []);
    expect(names(cache.readPage(scope(['table', 'view']), 1, null, 10))).toEqual(['table:t']);
  });

  it('a newer empty Views listing blocks an older mixed listing from bringing views back', () => {
    const mixed = scope(['table', 'view']);
    listOnce(mixed, [row('table', 't', '1'), row('view', 'v', '2')]);
    // The older mixed listing starts first and is slow.
    clock += 10;
    const older = cache.beginListing(mixed, 1);
    // A newer Views listing starts after it and completes empty: the view is gone.
    listOnce(scope(['view']), []);
    expect(names(cache.readPage(mixed, 1, null, 10))).toEqual(['table:t']);
    // The older listing still saw the view; it writes the table and not the view.
    cache.writePage(mixed, 1, older, [row('table', 't', '1'), row('view', 'v', '2')], true);
    expect(names(cache.readPage(mixed, 1, null, 10))).toEqual(['table:t']);
  });

  it('the guard does not prune a kind a newer listing covers', () => {
    const mixed = scope(['table', 'view']);
    listOnce(mixed, [row('table', 't', '1')]);
    clock += 10;
    const older = cache.beginListing(mixed, 1);
    // A newer Views listing sees a new view.
    listOnce(scope(['view']), [row('view', 'v', '2')]);
    // The older listing's own pages never saw the view: it must not stale it.
    cache.writePage(mixed, 1, older, [row('table', 't', '1')], true);
    expect(names(cache.readPage(mixed, 1, null, 10))).toEqual(['table:t', 'view:v']);
  });

  it('a newer listing that changes rows marks an older complete scope of a kind in common stale', () => {
    const mixed = scope(['table', 'view']);
    listOnce(mixed, [row('view', 'v', '2')]);
    expect(cache.stateOf(mixed, 1).coverage).toBe('complete');
    listOnce(scope(['view']), [row('view', 'v', '2'), row('view', 'w', '3')]);
    expect(cache.stateOf(mixed, 1).coverage).toBe('stale');
    // A listing of another kind leaves it alone.
    listOnce(mixed, [row('view', 'v', '2'), row('view', 'w', '3')]);
    listOnce(scope(['table']), [row('table', 'x', '4')]);
    expect(cache.stateOf(scope(['view']), 1).coverage).toBe('complete');
  });

  it('a row that comes back after it went stale counts as a change', () => {
    const tables = scope(['table']);
    listOnce(tables, [row('table', 'a', '1'), row('table', 'b', '2')]);
    listOnce(tables, [row('table', 'a', '1')]);
    expect(listOnce(tables, [row('table', 'a', '1'), row('table', 'b', '2')]).changed).toBe(true);
    expect(listOnce(tables, [row('table', 'a', '1'), row('table', 'b', '2')]).changed).toBe(false);
  });

  it('two listings in the same millisecond still order: the guard holds', () => {
    const mixed = scope(['table', 'view']);
    listOnce(mixed, [row('table', 't', '1'), row('view', 'v', '2')]);
    // The clock does not move between the two listings.
    const older = cache.beginListing(mixed, 1);
    const views = scope(['view']);
    const newer = cache.beginListing(views, 1);
    expect(newer.startedAt).toBeGreaterThan(older.startedAt);
    cache.writePage(views, 1, newer, [], true);
    cache.writePage(mixed, 1, older, [row('table', 't', '1'), row('view', 'v', '2')], true);
    expect(names(cache.readPage(mixed, 1, null, 10))).toEqual(['table:t']);
  });

  it('a listing that changes nothing stales no other scope', () => {
    listOnce(scope(['table', 'view']), [row('view', 'v', '2')]);
    listOnce(scope(['view']), [row('view', 'v', '2')]);
    expect(cache.stateOf(scope(['table', 'view']), 1).coverage).toBe('complete');
  });

  it('a schema listing without system schemas does not stale a system schema', () => {
    const withSystem = scope(['schema'], DATABASE, true);
    const userOnly = scope(['schema'], DATABASE, false);
    listOnce(withSystem, [
      row('schema', 'pg_catalog', '11', { kind: 'schema', system: true }),
      row('schema', 'sales', '12', { kind: 'schema', system: false })
    ]);
    listOnce(userOnly, [row('schema', 'sales', '12', { kind: 'schema', system: false })]);
    expect(names(cache.readPage(withSystem, 1, null, 10))).toEqual([
      'schema:pg_catalog',
      'schema:sales'
    ]);
    expect(names(cache.readPage(userOnly, 1, null, 10))).toEqual(['schema:sales']);
  });
});

describe('generations and revisions', () => {
  it('a newer listing of the same scope supersedes the older one: its pages write nothing', () => {
    const tables = scope(['table']);
    const older = cache.beginListing(tables, 1);
    clock += 10;
    cache.beginListing(tables, 1);
    expect(() => cache.writePage(tables, 1, older, [row('table', 'a', '1')], true)).toThrow(
      ListingSuperseded
    );
    expect(cache.readPage(tables, 1, null, 10)).toEqual([]);
  });

  it('a page of an older revision writes nothing', () => {
    const tables = scope(['table']);
    const listing = cache.beginListing(tables, 1);
    setRevision(2);
    expect(() => cache.writePage(tables, 1, listing, [row('table', 'a', '1')], true)).toThrow(
      StaleProfileRevisionError
    );
    setRevision(1);
    expect(cache.readPage(tables, 1, null, 10)).toEqual([]);
    expect(() => cache.beginListing(tables, 2)).toThrow(StaleProfileRevisionError);
  });

  it('a cached read shows only the current revision; the next complete listing removes old rows', () => {
    const tables = scope(['table']);
    listOnce(tables, [row('table', 'a', '1'), row('table', 'old', '2')]);
    setRevision(2);
    expect(cache.readPage(tables, 2, null, 10)).toEqual([]);
    expect(cache.stateOf(tables, 2).coverage).toBe('never');
    clock += 10;
    const listing = cache.beginListing(tables, 2);
    cache.writePage(tables, 2, listing, [row('table', 'a', '1')], true);
    expect(names(cache.readPage(tables, 2, null, 10))).toEqual(['table:a']);
    const left = store.sqlite.query('SELECT name, config_revision FROM provider_resources').all();
    expect(left).toEqual([{ name: 'a', config_revision: 2 }]);
  });

  it('the palette read answers the current revision of each profile, with no stale row', () => {
    const tables = scope(['table']);
    listOnce(tables, [row('table', 'a', '1'), row('table', 'b', '2')]);
    listOnce(tables, [row('table', 'a', '1')]);
    expect(cache.cachedResources(['pg-1'], 0, 10).map((r) => r.item.name)).toEqual(['a']);
    // The profile's revision moves on: its old rows are not current.
    setRevision(2);
    expect(cache.cachedResources(['pg-1'], 0, 10)).toEqual([]);
    expect(cache.cachedResources([], 0, 10)).toEqual([]);
  });
});

describe("the AI Access picker's databases", () => {
  /** A database row of the root listing. */
  const database = (name: string, oid: string): CachedRow => {
    const locator = { ...DATABASE, database: name } as PostgresqlLocator;
    const key = locatorKey(locator);
    return {
      item: {
        id: providerResourceId('pg-1', key),
        locator,
        kind: 'database',
        name,
        parentKey: parentKey(locator),
        hasChildren: true,
        metadata: { kind: 'database' } as PostgresqlItemMetadata
      },
      locatorKey: key,
      oid
    };
  };

  it("lists each profile's current databases by name, and no other kind", () => {
    const root = {
      connectionId: 'pg-1',
      parentKey: 'root',
      kinds: ['database'],
      showSystem: false
    };
    listOnce(root, [database('shop', '1'), database('analytics', '2')]);
    listOnce(scope(['table']), [row('table', 'orders', '3')]);
    expect(cache.cachedDatabases(['pg-1'])).toEqual([
      { connectionId: 'pg-1', name: 'analytics' },
      { connectionId: 'pg-1', name: 'shop' }
    ]);
    // Another revision of the profile: its old listing is not current.
    setRevision(2);
    expect(cache.cachedDatabases(['pg-1'])).toEqual([]);
    expect(cache.cachedDatabases([])).toEqual([]);
  });

  it("leaves out what the profile's database filter hides, never its own database", () => {
    const root = {
      connectionId: 'pg-1',
      parentKey: 'root',
      kinds: ['database'],
      showSystem: false
    };
    listOnce(root, [database('shop', '1'), database('analytics', '2'), database('postgres', '3')]);
    const allowShop = new Map([
      ['pg-1', { mode: 'allow' as const, names: ['shop'], own: 'postgres' }]
    ]);
    expect(cache.cachedDatabases(['pg-1'], { databaseFilters: allowShop })).toEqual([
      { connectionId: 'pg-1', name: 'postgres' },
      { connectionId: 'pg-1', name: 'shop' }
    ]);
    const ignorePostgres = new Map([['pg-1', { mode: 'ignore' as const, names: ['postgres'] }]]);
    expect(cache.cachedDatabases(['pg-1'], { databaseFilters: ignorePostgres })).toEqual([
      { connectionId: 'pg-1', name: 'analytics' },
      { connectionId: 'pg-1', name: 'shop' }
    ]);
  });
});

describe('older and newer listings', () => {
  it('an older listing does not set back a row a newer listing saw, so the newer prune keeps it', () => {
    const mixed = scope(['table', 'view']);
    const views = scope(['view']);
    clock += 10;
    const older = cache.beginListing(mixed, 1);
    clock += 10;
    const newer = cache.beginListing(views, 1);
    // The newer Views listing sees v on its first page.
    cache.writePage(views, 1, newer, [row('view', 'v', '2')], false);
    // The older mixed listing writes v too, after it.
    cache.writePage(mixed, 1, older, [row('view', 'v', '2')], false);
    // The newer listing's last page prunes what it did not see before it started.
    cache.writePage(views, 1, newer, [], true);
    expect(names(cache.readPage(views, 1, null, 10))).toEqual(['view:v']);
  });

  it("the other way: an older group listing does not set back a newer mixed listing's row", () => {
    const mixed = scope(['table', 'view']);
    const views = scope(['view']);
    clock += 10;
    const older = cache.beginListing(views, 1);
    clock += 10;
    const newer = cache.beginListing(mixed, 1);
    cache.writePage(mixed, 1, newer, [row('view', 'v', '2')], false);
    cache.writePage(views, 1, older, [row('view', 'v', '2')], true);
    cache.writePage(mixed, 1, newer, [row('table', 't', '1')], true);
    expect(names(cache.readPage(mixed, 1, null, 10))).toEqual(['table:t', 'view:v']);
  });

  it('a new generation of the newer scope does not let an older listing bring back a dropped row', () => {
    const mixed = scope(['table', 'view']);
    listOnce(mixed, [row('table', 't', '1'), row('view', 'v', '2')]);
    clock += 10;
    const slowViews = cache.beginListing(scope(['view']), 1);
    // A newer mixed listing completes: v is gone.
    listOnce(mixed, [row('table', 't', '1')]);
    // A second mixed refresh starts and is still partial.
    clock += 10;
    cache.beginListing(mixed, 1);
    // The slow Views listing still saw v.
    cache.writePage(scope(['view']), 1, slowViews, [row('view', 'v', '2')], true);
    expect(names(cache.readPage(mixed, 1, null, 10))).toEqual(['table:t']);
  });

  it('a newer user-only schema listing does not keep an older system listing from writing', () => {
    const withSystem = scope(['schema'], DATABASE, true);
    const userOnly = scope(['schema'], DATABASE, false);
    clock += 10;
    const older = cache.beginListing(withSystem, 1);
    listOnce(userOnly, [row('schema', 'sales', '12', { kind: 'schema', system: false })]);
    cache.writePage(
      withSystem,
      1,
      older,
      [
        row('schema', 'pg_catalog', '11', { kind: 'schema', system: true }),
        row('schema', 'sales', '12', { kind: 'schema', system: false })
      ],
      true
    );
    expect(names(cache.readPage(withSystem, 1, null, 10))).toEqual([
      'schema:pg_catalog',
      'schema:sales'
    ]);
  });

  it('after a restart with an earlier clock, a new listing still starts after every stored one', () => {
    const tables = scope(['table']);
    clock = 50_000;
    listOnce(tables, [row('table', 'a', '1'), row('table', 'b', '2')]);
    // A new process whose clock is behind.
    const restarted = new PostgresqlCatalogCache(store.db, () => 1000);
    const listing = restarted.beginListing(tables, 1);
    expect(listing.startedAt).toBeGreaterThan(50_000);
    restarted.writePage(tables, 1, listing, [row('table', 'a', '1'), row('table', 'c', '3')], true);
    expect(names(restarted.readPage(tables, 1, null, 10))).toEqual(['table:a', 'table:c']);
  });

  it('a page that changes rows marks an older overlapping scope stale, not only the last page', () => {
    const mixed = scope(['table', 'view']);
    listOnce(mixed, [row('view', 'v', '2')]);
    clock += 10;
    const views = cache.beginListing(scope(['view']), 1);
    cache.writePage(
      scope(['view']),
      1,
      views,
      [row('view', 'v', '2'), row('view', 'w', '3')],
      false
    );
    expect(cache.stateOf(mixed, 1).coverage).toBe('stale');
  });

  it('a change of metadata alone is a change', () => {
    const tables = scope(['table']);
    listOnce(tables, [row('table', 'a', '1')]);
    const again = listOnce(tables, [
      row('table', 'a', '1', {
        kind: 'table',
        estimatedRows: 99,
        partitioned: false,
        canSelectTable: true
      })
    ]);
    expect(again.changed).toBe(true);
  });

  it('a cached schema has children; a cached table does not', () => {
    const schemas = scope(['schema'], DATABASE, false);
    listOnce(schemas, [row('schema', 'sales', '12', { kind: 'schema', system: false })]);
    expect(cache.readPage(schemas, 1, null, 10)[0]?.item.hasChildren).toBe(true);
    const tables = scope(['table']);
    listOnce(tables, [row('table', 'a', '1')]);
    expect(cache.readPage(tables, 1, null, 10)[0]?.item.hasChildren).toBe(false);
  });

  it("a superseded listing's failure leaves the newer generation alone", () => {
    const tables = scope(['table']);
    const older = cache.beginListing(tables, 1);
    clock += 10;
    const newer = cache.beginListing(tables, 1);
    cache.writePage(tables, 1, newer, [row('table', 'a', '1')], true);
    cache.failListing(tables, older);
    expect(cache.stateOf(tables, 1).coverage).toBe('complete');
  });

  it('isCurrent tells a superseded listing before it reads', () => {
    const tables = scope(['table']);
    const older = cache.beginListing(tables, 1);
    expect(cache.isCurrent(tables, older)).toBe(true);
    clock += 10;
    cache.beginListing(tables, 1);
    expect(cache.isCurrent(tables, older)).toBe(false);
  });
});

describe("the palette leaves out what the tree's child rules hide", () => {
  const read = (rules: { path: string[]; mode: 'ignore' | 'allow'; names: string[] }[]) =>
    cache
      .cachedResources(['pg-1'], 0, 50, { childFilters: new Map([['pg-1', rules]]) })
      .map((r) => `${r.item.kind}:${r.item.name}`)
      .sort();

  beforeEach(() => {
    listOnce(scope(['schema'], DATABASE), [
      row('schema', 'sales', '1'),
      row('schema', 'audit', '2')
    ]);
    listOnce(scope(['function', 'table']), [
      row('table', 'orders', '3'),
      row('table', 'logs', '4'),
      row('function', 'logs', '5')
    ]);
  });

  it("a schema's rule hides its tables and views, and not a function of the same name", () => {
    expect(read([{ path: ['shop', 'sales'], mode: 'ignore', names: ['logs'] }])).toEqual([
      'function:logs',
      'schema:audit',
      'schema:sales',
      'table:orders'
    ]);
    expect(read([{ path: ['shop', 'sales'], mode: 'allow', names: ['orders'] }])).toEqual([
      'function:logs',
      'schema:audit',
      'schema:sales',
      'table:orders'
    ]);
  });

  it("a database's rule hides a schema with every row in it", () => {
    expect(read([{ path: ['shop'], mode: 'ignore', names: ['sales'] }])).toEqual(['schema:audit']);
    // Another database's rule hides nothing here.
    expect(read([{ path: ['other'], mode: 'ignore', names: ['sales'] }])).toHaveLength(5);
  });
});
