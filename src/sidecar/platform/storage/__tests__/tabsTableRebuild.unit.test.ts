import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { runStages } from '@sidecar/platform/storage/migrationLedger';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { v1BaselineStage } from '@sidecar/platform/storage/stages/v1Baseline';
import { V1_TAB_TYPES } from '@sidecar/platform/storage/stages/v1BaselineShape';

/**
 * The UPGRADE path of the tabs table, which `schemaParity.unit.test.ts` cannot see: parity builds a
 * fresh database, and a fresh database never needs the rebuild.
 *
 * The v1.7.0 rebuild dropped `last_active_at`, and the v1.10.0 `ALTER` that adds the column ran
 * before it, so a database from before 1.7.0 got the column and lost it again in one pass. The
 * `v1-baseline` stage now does both through the runner, which turns foreign keys off around the
 * rebuild. Every case runs the real stage, so the order of the two steps is under test and not
 * only the rebuild primitive.
 */

const PANELS_AND_CHILDREN = `
  CREATE TABLE panels (
    id TEXT PRIMARY KEY,
    name TEXT,
    active_tab_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE tab_results (
    tab_id TEXT PRIMARY KEY,
    result TEXT,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (tab_id) REFERENCES tabs(id) ON DELETE CASCADE
  );
  CREATE TABLE detached_windows (
    id TEXT PRIMARY KEY,
    tab_id TEXT NOT NULL UNIQUE,
    bounds TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (tab_id) REFERENCES tabs(id) ON DELETE CASCADE
  );
`;

function preV170Database(): Database {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(`
    ${PANELS_AND_CHILDREN}
    CREATE TABLE tabs (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK(type IN ('query', 'markdown', 'json-viewer', 'cluster-monitor')),
      title TEXT NOT NULL,
      "order" INTEGER NOT NULL DEFAULT 0,
      panel_id TEXT REFERENCES panels(id) ON DELETE SET NULL,
      favorite_id TEXT,
      data TEXT,
      closed_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO panels (id, created_at, updated_at) VALUES ('p1', 1, 1);
    INSERT INTO tabs (id, type, title, "order", panel_id, data, closed_at, created_at, updated_at)
      VALUES ('t1', 'query', 'orders', 3, 'p1', '{"code":"db.orders.find()"}', NULL, 10, 11),
             ('t2', 'markdown', 'notes', 4, 'p1', '{"content":"x"}', 99, 20, 21);
    INSERT INTO tab_results (tab_id, result, updated_at) VALUES ('t1', '{"n":1}', 12);
    INSERT INTO detached_windows (id, tab_id, bounds, created_at, updated_at)
      VALUES ('w1', 't2', '{"x":1}', 13, 13);
  `);
  return sqlite;
}

/**
 * A tabs table the way the release before the last 1.x tab type has it: every column, recency
 * values written, and a CHECK that lacks the newest 1.14.1 type.
 */
function oneTypeBehindDatabase(): Database {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  const older = V1_TAB_TYPES.slice(0, -1)
    .map((type) => `'${type}'`)
    .join(', ');
  sqlite.exec(`
    ${PANELS_AND_CHILDREN}
    CREATE TABLE tabs (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK(type IN (${older})),
      title TEXT NOT NULL,
      "order" INTEGER NOT NULL DEFAULT 0,
      panel_id TEXT REFERENCES panels(id) ON DELETE SET NULL,
      favorite_id TEXT,
      data TEXT,
      closed_at INTEGER,
      last_active_at INTEGER,
      page_size INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO panels (id, created_at, updated_at) VALUES ('p1', 1, 1);
    INSERT INTO tabs (id, type, title, panel_id, last_active_at, page_size, created_at, updated_at)
      VALUES ('t1', 'query', 'orders', 'p1', 5000, 50, 10, 11);
    INSERT INTO tab_results (tab_id, result, updated_at) VALUES ('t1', '{"n":1}', 12);
  `);
  return sqlite;
}

const columnsOf = (sqlite: Database) =>
  (sqlite.query('PRAGMA table_info(tabs)').all() as Array<{ name: string }>).map((c) => c.name);

const run = (sqlite: Database, stages = [v1BaselineStage]) =>
  runStages(sqlite, {
    stages,
    appVersion: '2.0.0-test',
    detectedFormat: 'v1:unmatched',
    backupFile: 'monghoul.db'
  });

const acceptsEveryV1Type = (sqlite: Database) => v1BaselineStage.rebuilds(sqlite).length === 0;

describe('the tabs table rebuild', () => {
  it('keeps last_active_at on an install upgrading from before 1.7.0', () => {
    const sqlite = preV170Database();
    run(sqlite);

    expect(columnsOf(sqlite)).toContain('last_active_at');
    expect(columnsOf(sqlite)).toContain('page_size');
    // The recency column must exist after the rebuild, or this fails with "no such column".
    sqlite.query("UPDATE tabs SET last_active_at = 777 WHERE id = 't1'").run();
    expect(sqlite.query("SELECT last_active_at FROM tabs WHERE id = 't1'").get()).toEqual({
      last_active_at: 777
    });
  });

  it('keeps every row and every value the old table had', () => {
    const sqlite = preV170Database();
    run(sqlite);

    expect(
      sqlite
        .query(
          'SELECT id, type, title, "order", panel_id, data, closed_at, created_at, updated_at FROM tabs ORDER BY id'
        )
        .all()
    ).toEqual([
      {
        id: 't1',
        type: 'query',
        title: 'orders',
        order: 3,
        panel_id: 'p1',
        data: '{"code":"db.orders.find()"}',
        closed_at: null,
        created_at: 10,
        updated_at: 11
      },
      {
        id: 't2',
        type: 'markdown',
        title: 'notes',
        order: 4,
        panel_id: 'p1',
        data: '{"content":"x"}',
        closed_at: 99,
        created_at: 20,
        updated_at: 21
      }
    ]);
  });

  it('deletes no stored result and no detached window, which cascade from tabs', () => {
    const sqlite = preV170Database();
    run(sqlite);

    expect(sqlite.query('SELECT COUNT(*) AS n FROM tab_results').get()).toEqual({ n: 1 });
    expect(sqlite.query('SELECT COUNT(*) AS n FROM detached_windows').get()).toEqual({ n: 1 });
    // The cascade still works afterwards, so the foreign keys point at the new table.
    sqlite.query("DELETE FROM tabs WHERE id = 't1'").run();
    expect(sqlite.query('SELECT COUNT(*) AS n FROM tab_results').get()).toEqual({ n: 0 });
  });

  it('accepts every tab type afterwards', () => {
    const sqlite = preV170Database();
    run(sqlite);

    expect(acceptsEveryV1Type(sqlite)).toBe(true);
    for (const [i, type] of V1_TAB_TYPES.entries()) {
      sqlite
        .query('INSERT INTO tabs (id, type, title, created_at, updated_at) VALUES (?, ?, ?, 1, 1)')
        .run(`n${i}`, type, type);
    }
    expect(sqlite.query("SELECT COUNT(*) AS n FROM tabs WHERE id LIKE 'n%'").get()).toEqual({
      n: V1_TAB_TYPES.length
    });
  });

  it('keeps the recency values when a new tab type widens the CHECK', () => {
    const sqlite = oneTypeBehindDatabase();
    expect(acceptsEveryV1Type(sqlite)).toBe(false);
    run(sqlite);

    expect(acceptsEveryV1Type(sqlite)).toBe(true);
    expect(sqlite.query('SELECT last_active_at, page_size FROM tabs').get()).toEqual({
      last_active_at: 5000,
      page_size: 50
    });
    expect(sqlite.query('SELECT COUNT(*) AS n FROM tab_results').get()).toEqual({ n: 1 });
  });

  it('builds the same table a fresh install gets, after every stage', () => {
    const upgraded = preV170Database();
    run(upgraded, [...STAGES]);
    const fresh = new Database(':memory:');
    createTables(fresh);

    expect(upgraded.query('PRAGMA table_info(tabs)').all()).toEqual(
      fresh.query('PRAGMA table_info(tabs)').all()
    );
    const indexes = (sqlite: Database) =>
      (sqlite.query('PRAGMA index_list(tabs)').all() as Array<{ name: string }>)
        .map((index) => index.name)
        .sort();
    expect(indexes(upgraded)).toEqual(indexes(fresh));
  });

  it('does nothing on the next launch', () => {
    const sqlite = oneTypeBehindDatabase();
    run(sqlite);
    expect(run(sqlite)).toEqual([]);
    expect(acceptsEveryV1Type(sqlite)).toBe(true);
  });

  it('turns foreign keys on again after the stage', () => {
    const sqlite = preV170Database();
    run(sqlite);
    expect(sqlite.query('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 });
  });
});
