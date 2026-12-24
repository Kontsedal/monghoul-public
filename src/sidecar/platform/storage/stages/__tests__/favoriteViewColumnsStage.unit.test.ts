import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, it } from 'bun:test';
import * as schema from '@sidecar/platform/storage/schema';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { favoriteViewColumnsStage } from '@sidecar/platform/storage/stages/favoriteViewColumns';
import { FavoriteQueriesRepository } from '@sidecar/sidebar/favoriteQueriesRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { drizzle } from 'drizzle-orm/bun-sqlite';

/**
 * The stage `bl01-favorite-view-columns`: a favorite's view columns could hold a JSON string whose
 * text was the JSON, because the repository stringified a value that `jsonColumn` encodes again.
 * The stage unwraps each such value once.
 */

const COLUMNS = ['pinned_columns', 'chart_config', 'table_config', 'tree_config'] as const;

function store(): Database {
  const sqlite = new Database(':memory:');
  createTables(sqlite);
  return sqlite;
}

function favorite(sqlite: Database, id: string, values: Partial<Record<string, string | null>>) {
  sqlite
    .query(
      `INSERT INTO favorite_queries (id, type, name, code, created_at, updated_at)
       VALUES (?, 'query', ?, 'db.x.find()', 1, 1)`
    )
    .run(id, id);
  for (const [column, value] of Object.entries(values)) {
    sqlite.query(`UPDATE favorite_queries SET ${column} = ? WHERE id = ?`).run(value ?? null, id);
  }
}

const storedOf = (sqlite: Database, id: string, column: string) =>
  (
    sqlite.query(`SELECT ${column} AS v FROM favorite_queries WHERE id = ?`).get(id) as {
      v: string | null;
    }
  ).v;

/** The legacy shape: the value's JSON, encoded as a JSON string again. */
const twice = (value: unknown) => JSON.stringify(JSON.stringify(value));

describe('the stage bl01-favorite-view-columns', () => {
  it('unwraps each view column once, and only a string that holds an array or an object', () => {
    const sqlite = store();
    favorite(sqlite, 'old', {
      pinned_columns: twice(['status', 'total']),
      chart_config: twice({ chartType: 'bar', xAxisField: 'status', aggregation: 'count' }),
      table_config: twice({ sortColumn: 'total', sortDirection: 'desc' }),
      tree_config: twice({ keyColWidth: 180 })
    });
    favorite(sqlite, 'new', {
      pinned_columns: JSON.stringify(['a']),
      table_config: JSON.stringify({ sortColumn: 'a' })
    });
    favorite(sqlite, 'odd', {
      pinned_columns: 'not json',
      chart_config: JSON.stringify('plain text'),
      table_config: JSON.stringify('{broken'),
      tree_config: JSON.stringify('42')
    });
    favorite(sqlite, 'empty', {});

    expect(favoriteViewColumnsStage.apply(sqlite)).toEqual({
      pinnedColumns: 1,
      chartConfig: 1,
      tableConfig: 1,
      treeConfig: 1
    });
    expect(COLUMNS.map((column) => storedOf(sqlite, 'old', column))).toEqual([
      '["status","total"]',
      '{"chartType":"bar","xAxisField":"status","aggregation":"count"}',
      '{"sortColumn":"total","sortDirection":"desc"}',
      '{"keyColWidth":180}'
    ]);
    expect(storedOf(sqlite, 'new', 'pinned_columns')).toBe('["a"]');
    expect(storedOf(sqlite, 'new', 'table_config')).toBe('{"sortColumn":"a"}');
    expect(COLUMNS.map((column) => storedOf(sqlite, 'odd', column))).toEqual([
      'not json',
      '"plain text"',
      '"{broken"',
      '"42"'
    ]);
    expect(COLUMNS.map((column) => storedOf(sqlite, 'empty', column))).toEqual([
      null,
      null,
      null,
      null
    ]);
    // A second run changes nothing: an unwrapped value is no string any more.
    expect(favoriteViewColumnsStage.apply(sqlite)).toEqual({
      pinnedColumns: 0,
      chartConfig: 0,
      tableConfig: 0,
      treeConfig: 0
    });
  });

  it('an unwrapped row reads back through the repository with every view setting', async () => {
    const sqlite = store();
    favorite(sqlite, 'old', {
      pinned_columns: twice(['status']),
      table_config: twice({ sortColumn: 'total', sortDirection: 'desc' }),
      tree_config: twice({ keyColWidth: 180 })
    });
    favoriteViewColumnsStage.apply(sqlite);
    const read = await new FavoriteQueriesRepository(drizzle(sqlite, { schema })).getById('old');
    expect(read).toMatchObject({
      pinnedColumns: ['status'],
      tableConfig: { sortColumn: 'total', sortDirection: 'desc' },
      treeConfig: { keyColWidth: 180 }
    });
  });
});

describe('the favorites repository writes each view column once', () => {
  let path: string | undefined;
  afterEach(() => {
    if (path) cleanupTestDatabase(path);
    path = undefined;
  });

  it('an add and an update store the JSON of the value, not a JSON string', async () => {
    const opened = createTestDatabase('favorite-view-columns');
    path = opened.path;
    const repo = new FavoriteQueriesRepository(opened.db);
    const added = await repo.add({
      name: 'Orders',
      code: 'db.orders.find()',
      dbName: 'shop',
      pinnedColumns: ['status'],
      chartConfig: { chartType: 'bar', xAxisField: 'status', aggregation: 'count' },
      tableConfig: { sortColumn: 'total', sortDirection: 'desc' },
      treeConfig: { keyColWidth: 180 }
    } as never);
    expect(storedOf(opened.sqlite, added.id, 'pinned_columns')).toBe('["status"]');
    expect(storedOf(opened.sqlite, added.id, 'tree_config')).toBe('{"keyColWidth":180}');

    await repo.update(added.id, {
      pinnedColumns: ['total'],
      tableConfig: { sortColumn: 'status', sortDirection: 'asc' },
      chartConfig: { chartType: 'pie', xAxisField: 'status', aggregation: 'count' },
      treeConfig: { keyColWidth: 200 }
    } as never);
    expect(COLUMNS.map((column) => storedOf(opened.sqlite, added.id, column))).toEqual([
      '["total"]',
      '{"chartType":"pie","xAxisField":"status","aggregation":"count"}',
      '{"sortColumn":"status","sortDirection":"asc"}',
      '{"keyColWidth":200}'
    ]);
    expect(await repo.getById(added.id)).toMatchObject({
      pinnedColumns: ['total'],
      treeConfig: { keyColWidth: 200 }
    });
  });
});
