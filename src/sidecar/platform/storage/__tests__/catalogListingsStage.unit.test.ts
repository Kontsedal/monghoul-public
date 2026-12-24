import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { mongodbCatalogListingsStage } from '@sidecar/platform/storage/stages/mongodbCatalogListings';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The stage `m04-mongodb-catalog-listings` on the v1 fixtures: it adds the listings table, gives
 * each parent with cached child rows a `stale` row, and changes no cache row.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; kind: string }[];
};
const ALL = manifest.fixtures.map((f) => f.file);
const STAGE_ID = mongodbCatalogListingsStage.id;
const INDEX = STAGES.findIndex((stage) => stage.id === STAGE_ID);
const EARLIER = STAGES.slice(0, INDEX);
const THROUGH = STAGES.slice(0, INDEX + 1);

function load(fixture: string): Database {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = OFF');
  sqlite.exec(`BEGIN;\n${readFileSync(join(FIXTURES, fixture), 'utf8')}\nCOMMIT;`);
  sqlite.exec('PRAGMA foreign_keys = ON');
  return sqlite;
}

const run = (sqlite: Database, stages: readonly MigrationStage[]) =>
  runStages(sqlite, {
    stages,
    appVersion: '2.0.0-test',
    detectedFormat: 'v1:unmatched',
    backupFile: 'monghoul.db'
  });

type Row = Record<string, unknown>;
const cache = (sqlite: Database) => ({
  databases: sqlite.query('SELECT * FROM databases ORDER BY id').all() as Row[],
  collections: sqlite.query('SELECT * FROM collections ORDER BY id').all() as Row[],
  indexes: sqlite.query('SELECT * FROM indexes ORDER BY id').all() as Row[]
});
const listings = (sqlite: Database) =>
  sqlite
    .query(
      'SELECT connection_id, listing, database, collection, state, listed_at FROM mongodb_catalog_listings ORDER BY listing, connection_id, database, collection'
    )
    .all() as Row[];

/**
 * The rows the stage must write, computed from the cache by other means than its SQL. A cache row
 * whose connection is gone gets none.
 */
function expected(sqlite: Database): Row[] {
  const connectionIds = new Set(
    (sqlite.query('SELECT id FROM connections').all() as { id: string }[]).map((r) => r.id)
  );
  const all = cache(sqlite);
  const databases = all.databases.filter((d) => connectionIds.has(d['connection_id'] as string));
  const kept = new Set(databases.map((d) => d['id']));
  const collections = all.collections.filter((c) => kept.has(c['database_id']));
  const keptCollections = new Set(collections.map((c) => c['id']));
  const indexes = all.indexes.filter((i) => keptCollections.has(i['collection_id']));
  const byId = (rows: Row[]) => new Map(rows.map((row) => [row['id'], row]));
  const dbs = byId(databases);
  const colls = byId(collections);
  const newest = new Map<string, Row & { at: number }>();
  const note = (k: string, row: Row, at: number) => {
    const current = newest.get(k);
    if (!current || at > current.at) newest.set(k, { ...row, at });
  };
  for (const d of databases) {
    note(
      `databases|${d['connection_id']}`,
      { connection_id: d['connection_id'], listing: 'databases', database: '', collection: '' },
      Number(d['updated_at'])
    );
  }
  for (const c of collections) {
    const d = dbs.get(c['database_id']) as Row;
    note(
      `collections|${d['id']}`,
      {
        connection_id: d['connection_id'],
        listing: 'collections',
        database: d['name'],
        collection: ''
      },
      Number(c['updated_at'])
    );
  }
  for (const i of indexes) {
    const c = colls.get(i['collection_id']) as Row;
    const d = dbs.get(c['database_id']) as Row;
    note(
      `indexes|${c['id']}`,
      {
        connection_id: d['connection_id'],
        listing: 'indexes',
        database: d['name'],
        collection: c['name']
      },
      Number(i['updated_at'])
    );
  }
  return [...newest.values()]
    .map(({ at, ...row }): Row => ({ ...row, state: 'stale', listed_at: at * 1000 }))
    .sort((a, b) =>
      JSON.stringify([a['listing'], a['connection_id'], a['database'], a['collection']]) <
      JSON.stringify([b['listing'], b['connection_id'], b['database'], b['collection']])
        ? -1
        : 1
    );
}

describe('m04-mongodb-catalog-listings on the v1 fixtures', () => {
  it('runs right after the favoritesFormerName stage', () => {
    expect(INDEX).toBe(STAGES.findIndex((s) => s.id === 'm02-favorites-former-name') + 1);
  });

  for (const fixture of ALL) {
    it(`${fixture}: records a stale listing for each cached parent and changes no cache row`, () => {
      const sqlite = load(fixture);
      run(sqlite, EARLIER);
      const before = cache(sqlite);
      const want = expected(sqlite);

      expect(run(sqlite, THROUGH)).toEqual([STAGE_ID]);

      expect(cache(sqlite)).toEqual(before);
      expect(listings(sqlite)).toEqual(want);
      const ledger = readLedger(sqlite)?.find((entry) => entry.stageId === STAGE_ID);
      const count = (listing: string) => want.filter((row) => row['listing'] === listing).length;
      expect(JSON.parse(ledger?.details ?? '{}')).toEqual({
        databases: count('databases'),
        collections: count('collections'),
        indexes: count('indexes')
      });
      sqlite.close();
    });
  }

  it('the seeded fixtures hold cached parents, so the stage writes rows somewhere', () => {
    const sqlite = load(ALL.find((file) => file.startsWith('seeded/')) as string);
    run(sqlite, THROUGH);
    expect(listings(sqlite).length).toBeGreaterThan(0);
    sqlite.close();
  });

  it('a store with more parents and an orphan row gets one row per parent', () => {
    const sqlite = load(ALL.find((file) => file.startsWith('seeded/')) as string);
    run(sqlite, EARLIER);
    const [conn] = sqlite.query('SELECT id FROM connections ORDER BY id').all() as { id: string }[];
    // Two databases in one connection, two collections with indexes in one database, distinct
    // times, and a databases row of a connection that is gone (a foreign key violation v1 kept).
    sqlite.exec('PRAGMA foreign_keys = OFF');
    sqlite.exec(`
      INSERT INTO databases (id, connection_id, name, created_at, updated_at) VALUES
        ('xd1', '${conn?.id}', 'extra_one', 10, 1791000001),
        ('xd2', '${conn?.id}', 'extra_two', 10, 1791000002),
        ('orphan', 'gone-connection', 'lost', 10, 1791000003);
      INSERT INTO collections (id, database_id, name, type, created_at, updated_at) VALUES
        ('xc1', 'xd1', 'a', 'collection', 10, 1791000011),
        ('xc2', 'xd1', 'b', 'collection', 10, 1791000012),
        ('xc3', 'xd2', 'a', 'collection', 10, 1791000013),
        ('oc', 'orphan', 'a', 'collection', 10, 1791000014);
      INSERT INTO indexes (id, collection_id, name, keys, created_at, updated_at) VALUES
        ('xi1', 'xc1', '_id_', '{"_id":1}', 10, 1791000021),
        ('xi2', 'xc2', '_id_', '{"_id":1}', 10, 1791000022),
        ('oi', 'oc', '_id_', '{"_id":1}', 10, 1791000023);
    `);
    sqlite.exec('PRAGMA foreign_keys = ON');
    const before = cache(sqlite);
    const want = expected(sqlite);

    expect(run(sqlite, THROUGH)).toEqual([STAGE_ID]);

    expect(cache(sqlite)).toEqual(before);
    expect(listings(sqlite)).toEqual(want);
    const ours = (listing: string, database: string, collection = '') =>
      listings(sqlite).find(
        (r) =>
          r['listing'] === listing && r['database'] === database && r['collection'] === collection
      );
    expect(ours('collections', 'extra_one')?.['listed_at']).toBe(1791000012 * 1000);
    expect(ours('collections', 'extra_two')?.['listed_at']).toBe(1791000013 * 1000);
    expect(ours('indexes', 'extra_one', 'a')?.['listed_at']).toBe(1791000021 * 1000);
    expect(ours('indexes', 'extra_one', 'b')?.['listed_at']).toBe(1791000022 * 1000);
    expect(ours('collections', 'lost')).toBeUndefined();
    sqlite.close();
  });

  it('a second run applies nothing', () => {
    const sqlite = load(ALL.find((file) => file.startsWith('seeded/')) as string);
    run(sqlite, THROUGH);
    expect(run(sqlite, THROUGH)).toEqual([]);
    sqlite.close();
  });

  it('a deleted connection takes its listings with it', () => {
    const sqlite = load(ALL.find((file) => file.startsWith('seeded/')) as string);
    run(sqlite, THROUGH);
    const [first] = listings(sqlite);
    sqlite.query('DELETE FROM connections WHERE id = ?').run(first?.['connection_id'] as string);
    expect(
      listings(sqlite).filter((row) => row['connection_id'] === first?.['connection_id'])
    ).toEqual([]);
    sqlite.close();
  });
});
