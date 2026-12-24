import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseCatalogItem } from '@shared/providers/clickhouse/clickhouseCatalog';
import {
  type ClickhouseLocator,
  clickhouseLocatorKeyText
} from '@shared/providers/clickhouse/clickhouseLocator';
import type { PostgresqlItemMetadata } from '@shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import { DEFAULT_POSTGRESQL_TREE } from '@shared/providers/providerUiState';
import { listedKindsOf } from '@sidecar/providers/catalog/providerCatalogCached';
import { ClickhouseCatalogCache } from '@sidecar/providers/clickhouse/catalog/clickhouseCatalogCache';
import {
  type CachedRow,
  type CatalogScope,
  PostgresqlCatalogCache
} from '@sidecar/providers/postgresql/contract/postgresqlCatalogCache';
import {
  locatorKey,
  parentKey,
  providerResourceId
} from '@sidecar/providers/postgresql/contract/postgresqlLocator';
import type { CachedRow as SqlCachedRow } from '@sidecar/providers/sql/catalog/sqlCatalogCache';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * The palette's read of a SQL engine's cache: the coverage of each known parent, the system
 * objects a profile hides, the kinds asked for, and the snapshot that tells a reader a listing
 * wrote between two pages.
 */

let store: ReturnType<typeof createTestDatabase>;
let pg: PostgresqlCatalogCache;
let ch: ClickhouseCatalogCache;
let clock = 1000;

function addProfile(id: string, providerId: string, revision = 1) {
  store.sqlite
    .query(
      `INSERT INTO connections (id, provider_id, config_revision, provider_config_version, provider_config, name, uri, created_at, updated_at) VALUES ('${id}', '${providerId}', ${revision}, 1, '{}', 'Profile ${id}', NULL, 0, 0)`
    )
    .run();
}

beforeEach(() => {
  store = createTestDatabase('sql-cached-coverage');
  clock = 1000;
  addProfile('pg-1', 'postgresql');
  addProfile('ch-1', 'clickhouse');
  pg = new PostgresqlCatalogCache(store.db, () => clock);
  ch = new ClickhouseCatalogCache(store.db, () => clock);
});
afterEach(() => {
  store.sqlite.close();
  cleanupTestDatabase(store.path);
});

const database = (name: string): PostgresqlLocator => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'database',
  database: name
});
const schema = (name: string, db = 'shop'): PostgresqlLocator => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'schema',
  database: db,
  schema: name
});

function pgRow(locator: PostgresqlLocator, oid = '1'): CachedRow {
  const key = locatorKey(locator);
  const name =
    locator.kind === 'database'
      ? locator.database
      : locator.kind === 'schema'
        ? locator.schema
        : locator.name;
  const metadata: PostgresqlItemMetadata =
    locator.kind === 'schema'
      ? { kind: 'schema', system: name === 'information_schema' || name.startsWith('pg_') }
      : locator.kind === 'table'
        ? { kind: 'table', estimatedRows: 10, partitioned: false, canSelectTable: true }
        : locator.kind === 'function'
          ? { kind: 'function', signature: 'integer' }
          : ({ kind: locator.kind } as PostgresqlItemMetadata);
  return {
    item: {
      id: providerResourceId('pg-1', key),
      locator,
      kind: locator.kind,
      name,
      parentKey: parentKey(locator),
      hasChildren: locator.kind === 'database' || locator.kind === 'schema',
      metadata
    },
    locatorKey: key,
    oid
  };
}

const table = (name: string, inSchema = 'sales'): PostgresqlLocator => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: inSchema,
  name
});

function pgScope(parent: PostgresqlLocator | null, kinds: string[], showSystem = false) {
  const scope: CatalogScope = {
    connectionId: 'pg-1',
    parentKey: parent === null ? 'root' : locatorKey(parent),
    kinds,
    showSystem
  };
  return scope;
}

/** One complete listing at revision 1. */
function listPg(scope: CatalogScope, rows: CachedRow[], revision = 1) {
  clock += 10;
  const listing = pg.beginListing(scope, revision);
  return pg.writePage(scope, revision, listing, rows, true);
}

/** The profile's root, its database and two schemas with a table in `sales`. */
function seedShop() {
  listPg(pgScope(null, ['database']), [pgRow(database('shop'))]);
  listPg(pgScope(database('shop'), ['schema'], true), [
    pgRow(schema('sales')),
    pgRow(schema('pg_catalog')),
    pgRow(schema('empty_one'))
  ]);
  listPg(pgScope(schema('sales'), ['table']), [pgRow(table('orders'))]);
}

const stateOf = (entries: { parentKey: string; state: string }[], key: string) =>
  entries.find((entry) => entry.parentKey === key)?.state;

describe('cachedCoverage', () => {
  it('tells never, complete and empty apart, and a profile with no listing is never at its root', () => {
    expect(pg.cachedCoverage(['pg-1']).entries).toEqual([
      { connectionId: 'pg-1', parentKey: 'root', state: 'never', listedAt: null }
    ]);
    seedShop();
    listPg(pgScope(schema('empty_one'), ['table']), []);
    const { entries, truncated } = pg.cachedCoverage(['pg-1']);
    expect(truncated).toBe(false);
    expect(stateOf(entries, 'root')).toBe('complete');
    expect(stateOf(entries, locatorKey(database('shop')))).toBe('complete');
    expect(stateOf(entries, locatorKey(schema('sales')))).toBe('complete');
    expect(stateOf(entries, locatorKey(schema('empty_one')))).toBe('empty');
    // A cached schema that was never listed is `never`: its rows are not inferred from zero.
    expect(stateOf(entries, locatorKey(schema('pg_catalog')))).toBe('never');
    expect(entries.find((e) => e.parentKey === 'root')?.listedAt).toBeGreaterThan(1000);
  });

  it('is partial while a listing runs, and stale after a failed one or a DDL mark', () => {
    seedShop();
    const tables = pgScope(schema('sales'), ['table']);
    clock += 10;
    const listing = pg.beginListing(tables, 1);
    expect(stateOf(pg.cachedCoverage(['pg-1']).entries, tables.parentKey)).toBe('partial');
    pg.failListing(tables, listing);
    expect(stateOf(pg.cachedCoverage(['pg-1']).entries, tables.parentKey)).toBe('stale');
    listPg(tables, [pgRow(table('orders'))]);
    expect(stateOf(pg.cachedCoverage(['pg-1']).entries, tables.parentKey)).toBe('complete');
    pg.markProfileStale('pg-1');
    expect(stateOf(pg.cachedCoverage(['pg-1']).entries, tables.parentKey)).toBe('stale');
  });

  it("takes a parent's worst scope: one partial kind filter makes the schema partial", () => {
    seedShop();
    const routines = pgScope(schema('sales'), ['function', 'procedure']);
    clock += 10;
    pg.beginListing(routines, 1);
    expect(stateOf(pg.cachedCoverage(['pg-1']).entries, routines.parentKey)).toBe('partial');
  });

  it('is complete, not empty, when one scope of a parent holds rows and another none', () => {
    seedShop();
    listPg(pgScope(schema('sales'), ['function', 'procedure']), []);
    expect(stateOf(pg.cachedCoverage(['pg-1']).entries, locatorKey(schema('sales')))).toBe(
      'complete'
    );
  });

  it('reports nothing of an older revision, and a revision bump leaves the root never', () => {
    seedShop();
    store.sqlite.query("UPDATE connections SET config_revision = 2 WHERE id = 'pg-1'").run();
    expect(pg.cachedCoverage(['pg-1']).entries).toEqual([
      { connectionId: 'pg-1', parentKey: 'root', state: 'never', listedAt: null }
    ]);
    expect(pg.cachedResources(['pg-1'], 0, 50)).toEqual([]);
  });

  it("leaves out a system schema's coverage and objects for a profile that hides them", () => {
    seedShop();
    listPg(pgScope(schema('pg_catalog'), ['table'], true), [
      pgRow(table('pg_class', 'pg_catalog'), '2')
    ]);
    const hidden = { hideSystemFor: new Set(['pg-1']) };
    const systemKey = locatorKey(schema('pg_catalog'));
    expect(stateOf(pg.cachedCoverage(['pg-1'], hidden).entries, systemKey)).toBeUndefined();
    expect(stateOf(pg.cachedCoverage(['pg-1']).entries, systemKey)).toBe('complete');
    const names = (options = {}) =>
      pg.cachedResources(['pg-1'], 0, 50, { kinds: ['table'], ...options }).map((r) => r.item.name);
    expect(names(hidden)).toEqual(['orders']);
    expect(names()).toEqual(['orders', 'pg_class']);
  });

  it("is complete per kind the profile's tree lists, and names the kinds no listing covered", () => {
    seedShop();
    const tree = (over = {}) => ({
      listedKinds: new Map([
        ['pg-1', listedKindsOf('postgresql', { ...DEFAULT_POSTGRESQL_TREE, ...over })!]
      ])
    });
    const sales = (options: ReturnType<typeof tree>) =>
      pg
        .cachedCoverage(['pg-1'], options)
        .entries.find((e) => e.parentKey === locatorKey(schema('sales')));
    // Only the tables of `sales` were listed: its views are not known.
    expect(sales(tree())).toMatchObject({
      state: 'never',
      missing: ['view', 'materialized-view', 'foreign-table']
    });
    for (const kind of ['view', 'materialized-view', 'foreign-table']) {
      listPg(pgScope(schema('sales'), [kind]), []);
    }
    expect(sales(tree())).toEqual({
      connectionId: 'pg-1',
      parentKey: locatorKey(schema('sales')),
      state: 'complete',
      listedAt: expect.any(Number)
    });
    // A partial listing of a kind the tree does not list counts for nothing.
    clock += 10;
    pg.beginListing(pgScope(schema('sales'), ['function']), 1);
    expect(sales(tree())?.state).toBe('complete');
    expect(sales(tree({ showAllKinds: true }))).toMatchObject({
      state: 'partial',
      missing: ['sequence', 'procedure', 'type']
    });
    // A schema whose every listed kind is empty is empty.
    for (const kind of ['table', 'view', 'materialized-view', 'foreign-table']) {
      listPg(pgScope(schema('empty_one'), [kind]), []);
    }
    const empty = pg
      .cachedCoverage(['pg-1'], tree())
      .entries.find((e) => e.parentKey === locatorKey(schema('empty_one')));
    expect(empty?.state).toBe('empty');
  });

  it('does not count a listing without the system places when the tree shows them', () => {
    seedShop();
    const shown = {
      listedKinds: new Map([
        [
          'pg-1',
          listedKindsOf('postgresql', { ...DEFAULT_POSTGRESQL_TREE, showSystemSchemas: true })!
        ]
      ])
    };
    // The root was listed without system places; the database's schemas with them.
    expect(stateOf(pg.cachedCoverage(['pg-1'], shown).entries, 'root')).toBe('never');
    expect(stateOf(pg.cachedCoverage(['pg-1'], shown).entries, locatorKey(database('shop')))).toBe(
      'complete'
    );
    listPg(pgScope(null, ['database'], true), [pgRow(database('shop'))]);
    expect(stateOf(pg.cachedCoverage(['pg-1'], shown).entries, 'root')).toBe('complete');
    // A schema's listing holds no system row, so its system choice does not matter.
    for (const kind of ['view', 'materialized-view', 'foreign-table']) {
      listPg(pgScope(schema('sales'), [kind]), []);
    }
    expect(stateOf(pg.cachedCoverage(['pg-1'], shown).entries, locatorKey(schema('sales')))).toBe(
      'complete'
    );
  });

  it('cuts the list at the limit and says so', () => {
    seedShop();
    const cut = pg.cachedCoverage(['pg-1'], {}, 2);
    expect(cut.entries).toHaveLength(2);
    expect(cut.truncated).toBe(true);
  });

  it("hides a ClickHouse system database's objects by the database name", () => {
    const db = (name: string): ClickhouseLocator => ({
      version: 1,
      providerId: 'clickhouse',
      kind: 'database',
      database: name
    });
    const object = (dbName: string, name: string): ClickhouseLocator => ({
      version: 1,
      providerId: 'clickhouse',
      kind: 'table',
      database: dbName,
      name
    });
    const chRow = (locator: ClickhouseLocator): SqlCachedRow<ClickhouseCatalogItem> => {
      const key = clickhouseLocatorKeyText(locator);
      return {
        item: {
          id: `ch:${key}`,
          locator,
          kind: locator.kind,
          name: 'name' in locator ? locator.name : locator.database,
          parentKey: 'name' in locator ? clickhouseLocatorKeyText(db(locator.database)) : 'root',
          hasChildren: locator.kind === 'database',
          metadata:
            locator.kind === 'database'
              ? { kind: 'database', engine: 'Atomic', comment: '', system: false }
              : ({ kind: 'table' } as ClickhouseCatalogItem['metadata'])
        },
        locatorKey: key,
        oid: '0'
      };
    };
    const list = (scope: CatalogScope, rows: SqlCachedRow<ClickhouseCatalogItem>[]) => {
      clock += 10;
      const listing = ch.beginListing(scope, 1);
      ch.writePage(scope, 1, listing, rows, true);
    };
    const scopeOf = (parent: string, kinds: string[]): CatalogScope => ({
      connectionId: 'ch-1',
      parentKey: parent,
      kinds,
      showSystem: true
    });
    list(scopeOf('root', ['database']), [chRow(db('app')), chRow(db('system'))]);
    list(scopeOf(clickhouseLocatorKeyText(db('app')), ['table']), [chRow(object('app', 'events'))]);
    list(scopeOf(clickhouseLocatorKeyText(db('system')), ['table']), [
      chRow(object('system', 'parts'))
    ]);
    const hidden = { hideSystemFor: new Set(['ch-1']) };
    const names = (options = {}) =>
      ch.cachedResources(['ch-1'], 0, 50, { kinds: ['table'], ...options }).map((r) => r.item.name);
    expect(names(hidden)).toEqual(['events']);
    expect(names()).toEqual(['events', 'parts']);
    const keys = ch.cachedCoverage(['ch-1'], hidden).entries.map((e) => e.parentKey);
    expect(keys).not.toContain(clickhouseLocatorKeyText(db('system')));
    expect(keys).toContain(clickhouseLocatorKeyText(db('app')));
  });
});

describe('cachedResources and kinds', () => {
  it('reads only the kinds asked for; an empty list reads none', () => {
    seedShop();
    const kinds = (list?: string[]) =>
      pg
        .cachedResources(['pg-1'], 0, 50, list ? { kinds: list } : {})
        .map((r) => r.item.kind)
        .sort();
    expect(kinds(['table'])).toEqual(['table']);
    expect(kinds(['database', 'schema'])).toEqual(['database', 'schema', 'schema', 'schema']);
    expect(kinds([])).toEqual([]);
    expect(kinds()).toHaveLength(5);
  });
});

describe('the snapshot', () => {
  it('moves on a listing start, a changing page, a last page, a failure and a DDL mark', () => {
    const tables = pgScope(schema('sales'), ['table']);
    const moved = (write: () => void) => {
      const before = pg.snapshot();
      write();
      return pg.snapshot() !== before;
    };
    let listing = pg.beginListing(tables, 1);
    expect(moved(() => (listing = pg.beginListing(tables, 1)))).toBe(true);
    expect(moved(() => pg.writePage(tables, 1, listing, [pgRow(table('a'))], false))).toBe(true);
    // The same row again, not the last page: nothing changed, so the snapshot stays.
    expect(moved(() => pg.writePage(tables, 1, listing, [pgRow(table('a'))], false))).toBe(false);
    expect(moved(() => pg.writePage(tables, 1, listing, [], true))).toBe(true);
    clock += 10;
    const failing = pg.beginListing(tables, 1);
    expect(moved(() => pg.failListing(tables, failing))).toBe(true);
    expect(moved(() => pg.markProfileStale('pg-1'))).toBe(true);
  });

  it("is each engine's own: a PostgreSQL write leaves ClickHouse's snapshot as it was", () => {
    const before = ch.snapshot();
    pg.beginListing(pgScope(null, ['database']), 1);
    expect(ch.snapshot()).toBe(before);
  });

  it('is shared by every instance of an engine, so a write through another one counts', () => {
    const other = new PostgresqlCatalogCache(store.db, () => clock);
    const before = pg.snapshot();
    other.markProfileStale('pg-1');
    expect(pg.snapshot()).not.toBe(before);
  });
});

describe('a large cache', () => {
  it('reads 10,000 rows in pages of 500 with one statement a page, and the coverage of 2,000 parents with two', () => {
    // The 2,001 listings are setup, not the claim: with no sync to disk on each commit they run
    // much faster under load.
    store.sqlite.exec('PRAGMA synchronous = OFF');
    const rows: CachedRow[] = [];
    // 2,000 schemas with five tables each: 10,000 objects, each schema a listed parent.
    const schemas: PostgresqlLocator[] = [];
    for (let s = 0; s < 2000; s++) schemas.push(schema(`s${String(s).padStart(4, '0')}`));
    listPg(
      pgScope(database('shop'), ['schema']),
      schemas.map((locator, i) => pgRow(locator, String(i + 1)))
    );
    for (const [i, parent] of schemas.entries()) {
      rows.length = 0;
      for (let t = 0; t < 5; t++) {
        rows.push(
          pgRow(table(`t${t}`, (parent as { schema: string }).schema), String(10000 + i * 5 + t))
        );
      }
      listPg(pgScope(parent, ['table']), rows);
    }
    /*
     * The work, not the wall time: a page or a coverage read that asked SQLite once per row or per
     * parent would run thousands of statements. A time bound is flaky under the load of parallel
     * runs, while the work stays the same. Each page sorts the profile's rows again, in its one
     * statement.
     */
    let statements = 0;
    const count = <T extends (...args: never[]) => unknown>(run: T): T =>
      ((...args: Parameters<T>) => {
        statements += 1;
        return run(...args);
      }) as T;
    store.sqlite.prepare = count(store.sqlite.prepare.bind(store.sqlite));
    store.sqlite.query = count(store.sqlite.query.bind(store.sqlite));
    let read = 0;
    for (let offset = 0; offset < 10000; offset += 500) {
      read += pg.cachedResources(['pg-1'], offset, 501, { kinds: ['table'] }).slice(0, 500).length;
    }
    expect(read).toBe(10000);
    expect(statements).toBe(20);
    statements = 0;
    const coverage = pg.cachedCoverage(['pg-1'], {}, 2000);
    expect(coverage.entries).toHaveLength(2000);
    expect(coverage.truncated).toBe(true);
    expect(statements).toBe(2);
  }, 60000);
});
