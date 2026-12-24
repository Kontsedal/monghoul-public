import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { catalogPageOrderStage } from '@sidecar/platform/storage/stages/catalogPageOrder';

/**
 * The stage `sa06-catalog-page-order`: the cached catalog rows get an index in the listing's order,
 * the same index a fresh store has, and no row changes.
 */

const INDEX = 'idx_provider_resources_order';

/** A store as it was before the stage: the head schema without the new index. */
function before(): Database {
  const sqlite = new Database(':memory:');
  createTables(sqlite);
  sqlite.exec(`DROP INDEX ${INDEX}`);
  return sqlite;
}

const columnsOf = (sqlite: Database) =>
  sqlite.query(`SELECT seqno, name FROM pragma_index_xinfo('${INDEX}') WHERE key = 1`).all();

describe('the stage sa06-catalog-page-order', () => {
  it('adds the index a fresh store has, and keeps every row', () => {
    const sqlite = before();
    sqlite.exec(`INSERT INTO connections (id, provider_id, config_revision, provider_config_version,
        provider_config, name, uri, created_at, updated_at)
      VALUES ('pg-1', 'postgresql', 1, 1, '{}', 'PG', NULL, 0, 0)`);
    sqlite.exec(`INSERT INTO provider_resources (id, connection_id, provider_id, config_revision,
        locator_version, locator_key, locator, parent_key, kind, name, metadata, observed_at)
      VALUES ('r1', 'pg-1', 'postgresql', 1, 1, 'k1', '{}', 'p', 'table', 'a', '{"oid":"7"}', 1)`);
    expect(catalogPageOrderStage.apply(sqlite)).toEqual({ indexes: 1 });
    const fresh = new Database(':memory:');
    createTables(fresh);
    // The key columns in order; an expression key has no name.
    expect(columnsOf(sqlite)).toEqual(columnsOf(fresh));
    expect(columnsOf(sqlite)).toEqual([
      { seqno: 0, name: 'connection_id' },
      { seqno: 1, name: 'parent_key' },
      { seqno: 2, name: 'name' },
      { seqno: 3, name: 'kind' },
      { seqno: 4, name: null }
    ]);
    expect(sqlite.query('SELECT id, name FROM provider_resources').all()).toEqual([
      { id: 'r1', name: 'a' }
    ]);
    expect(catalogPageOrderStage.rebuilds(sqlite)).toEqual([]);
    expect(catalogPageOrderStage.drops).toEqual({ columns: [], tables: [] });
  });
});
