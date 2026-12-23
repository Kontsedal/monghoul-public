import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STAGES } from '@sidecar/platform/storage/migrationStages';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { inspectV1Store } from '@sidecar/platform/storage/storeInspection';
import { V1_COLUMNS, V1_INDEXES } from '@sidecar/platform/storage/v1Formats';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * Inspection of a store with no ledger, over the committed v1 format fixtures. Every case works on
 * an in-memory copy; no case writes a fixture.
 */

const FIXTURES = join(REPO_ROOT, 'tests/fixtures/v1Stores');
const manifest = JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')) as {
  fixtures: { file: string; tag: string; kind: string }[];
};
const formats = manifest.fixtures.filter((f) => f.kind === 'format');

/** A format fixture in memory, its SQL text changed by `transform` first. */
function load(tag: string, transform: (sql: string) => string = (sql) => sql): Database {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = OFF');
  const sql = transform(readFileSync(join(FIXTURES, 'formats', `${tag}.sql`), 'utf8'));
  sqlite.exec(`BEGIN;\n${sql}\nCOMMIT;`);
  return sqlite;
}

/** Replaces exactly one occurrence, so a case fails loudly when a fixture changes. */
const replaceOnce = (from: string, to: string) => (sql: string) => {
  expect(sql.split(from)).toHaveLength(2);
  return sql.replace(from, to);
};

const inspect = (sqlite: Database) => inspectV1Store(sqlite, STAGES);
const stopCode = (sqlite: Database) => {
  try {
    inspect(sqlite);
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return 'accepted';
};

describe('a store inside the v1 formats', () => {
  for (const format of formats) {
    it(`${format.tag} is a supported v1 source of format ${format.tag}`, () => {
      expect(inspect(load(format.tag))).toEqual({
        detectedFormat: `v1:${format.tag}`,
        details: null
      });
    });
  }

  it('a store inside the union that matches no format is a supported v1 source', () => {
    const store = load('v1.14.0');
    store.exec('DROP TABLE schema_curation');
    expect(inspect(store).detectedFormat).toBe('v1:unmatched');
  });

  it('a store of an older format misses later tables and columns and is accepted', () => {
    // `snippets` arrived in 1.4.18 and `mcp_activity` in 1.10.0; v1.4.0 has neither.
    expect(stopCode(load('v1.4.0'))).toBe('accepted');
  });
});

describe('what inspection keeps and records', () => {
  it('an unknown table is kept and recorded', () => {
    const store = load('v1.14.0');
    store.exec('CREATE TABLE user_notes (id INTEGER PRIMARY KEY, body TEXT)');
    expect(inspect(store)).toEqual({
      detectedFormat: 'v1:v1.14.0',
      details: { keptTables: ['user_notes'] }
    });
  });

  it('an internal sqlite_ table is ignored', () => {
    const store = load('v1.14.0');
    store.exec('ANALYZE');
    expect(
      store.query("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_stat1'").get()
    ).not.toBeNull();
    expect(inspect(store).details).toBeNull();
  });

  it('an unknown column in a table no stage rebuilds is kept and recorded', () => {
    const store = load('v1.14.0');
    store.exec('ALTER TABLE themes ADD COLUMN author TEXT');
    expect(inspect(store).details).toEqual({ keptColumns: ['themes.author'] });
  });

  it('a known column with another default is kept and recorded', () => {
    const store = load(
      'v1.14.0',
      replaceOnce(
        "date_display_format TEXT DEFAULT 'iso'",
        "date_display_format TEXT DEFAULT 'locale'"
      )
    );
    expect(inspect(store).details).toEqual({ changedColumns: ['ui_state.date_display_format'] });
  });

  it('an unknown index is kept and recorded', () => {
    const store = load('v1.14.0');
    store.exec('CREATE INDEX idx_user_themes_name ON themes(name)');
    expect(inspect(store).details).toEqual({ keptIndexes: ['idx_user_themes_name'] });
  });

  it('a partial or an expression index on columns no stage drops is kept and recorded', () => {
    const store = load('v1.4.0');
    store.exec('CREATE INDEX idx_user_partial ON connections(name) WHERE host IS NOT NULL');
    store.exec('CREATE INDEX idx_user_expression ON connections(lower(name))');
    expect(inspect(store).details).toEqual({
      keptIndexes: ['idx_user_partial', 'idx_user_expression']
    });
  });

  it('an unknown index on a table a pending stage drops is kept and recorded', () => {
    const store = load('v1.4.0');
    store.exec('CREATE INDEX idx_user_folder_name ON sidebar_folders(name)');
    expect(inspect(store).details).toEqual({ keptIndexes: ['idx_user_folder_name'] });
    // `DROP TABLE` drops the index with its table, so the index cannot make the stage fail.
    store.exec('DROP TABLE sidebar_folders');
  });

  it('names compare without case', () => {
    const store = load(
      'v1.14.0',
      replaceOnce(
        'CREATE TABLE themes (\n      id TEXT PRIMARY KEY,\n      name TEXT',
        'CREATE TABLE THEMES (\n      id TEXT PRIMARY KEY,\n      NAME TEXT'
      )
    );
    const columns = store.query('PRAGMA table_info(THEMES)').all() as { name: string }[];
    expect(columns.map((c) => c.name)).toContain('NAME');
    expect(inspect(store)).toEqual({ detectedFormat: 'v1:v1.14.0', details: null });
  });

  it('a store with foreign key violations is a supported v1 source and records them', () => {
    const store = load('v1.14.0');
    store.exec(
      `INSERT INTO pinned_collections (id, connection_id, db_name, collection_name, sort_order, created_at)
       VALUES ('orphan-pin', 'no-such-connection', 'db', 'c', 0, 1)`
    );
    expect(inspect(store).details).toEqual({ foreignKeyViolations: { pinned_collections: 1 } });
  });
});

describe('what stops startup before any change', () => {
  it('an unknown column in a table a pending stage rebuilds', () => {
    // v1.4.0's tabs CHECK lacks two kinds, so `v1-baseline` rebuilds `tabs` there.
    const store = load('v1.4.0');
    store.exec('ALTER TABLE tabs ADD COLUMN pinned INTEGER');
    expect(stopCode(store)).toBe('STORE_SHAPE_CONFLICT');
    // Since stage `m07-tabs-drop-page-size` every store rebuilds `tabs`, so the newest format
    // stops too. A table no stage rebuilds keeps the column.
    const newest = load('v1.14.0');
    newest.exec('ALTER TABLE tabs ADD COLUMN pinned INTEGER');
    expect(stopCode(newest)).toBe('STORE_SHAPE_CONFLICT');
    const kept = load('v1.14.0');
    kept.exec('ALTER TABLE pinned_collections ADD COLUMN starred INTEGER');
    expect(inspect(kept).details).toEqual({ keptColumns: ['pinned_collections.starred'] });
  });

  it('an unknown column in a table only carrying stages rebuild is kept', () => {
    // The stages that rebuild `connections` and `sidebar_tree_nodes` carry such a column.
    const store = load('v1.14.0');
    store.exec('ALTER TABLE connections ADD COLUMN user_note TEXT');
    store.exec('ALTER TABLE sidebar_tree_nodes ADD COLUMN user_icon TEXT');
    expect(inspect(store).details).toEqual({
      keptColumns: ['connections.user_note', 'sidebar_tree_nodes.user_icon']
    });
    // Another NOT NULL there still stops: the frozen DDL would replace it.
    const strict = load('v1.14.0', replaceOnce('    uri TEXT NOT NULL,', '    uri TEXT,'));
    expect(stopCode(strict)).toBe('STORE_SHAPE_CONFLICT');
  });

  it('another NOT NULL in a table a pending stage rebuilds', () => {
    const store = load('v1.4.0', (sql) => {
      const tabs = sql.indexOf('CREATE TABLE tabs');
      const title = sql.indexOf('title TEXT NOT NULL', tabs);
      expect(title).toBeGreaterThan(tabs);
      return `${sql.slice(0, title)}title TEXT${sql.slice(title + 'title TEXT NOT NULL'.length)}`;
    });
    expect(stopCode(store)).toBe('STORE_SHAPE_CONFLICT');
  });

  it('a known column with another type', () => {
    const store = load('v1.14.0', replaceOnce('value TEXT NOT NULL', 'value BLOB NOT NULL'));
    expect(stopCode(store)).toBe('STORE_SHAPE_CONFLICT');
  });

  it('a known column with another primary key', () => {
    const store = load('v1.14.0', replaceOnce('key TEXT PRIMARY KEY', 'key TEXT'));
    expect(stopCode(store)).toBe('STORE_SHAPE_CONFLICT');
  });

  it('a store missing a table every v1 format has', () => {
    const store = load('v1.14.0');
    store.exec('DROP TABLE themes');
    expect(stopCode(store)).toBe('STORE_SHAPE_CONFLICT');
  });

  it('a store missing a column every v1 format has', () => {
    const store = load('v1.14.0');
    store.exec('ALTER TABLE themes DROP COLUMN name');
    expect(stopCode(store)).toBe('STORE_SHAPE_CONFLICT');
  });

  it('an unknown index on a column a pending stage drops', () => {
    const store = load('v1.4.0');
    store.exec('CREATE INDEX idx_user_mode ON connections(execution_mode)');
    expect(stopCode(store)).toBe('STORE_SHAPE_CONFLICT');
  });

  it('a partial or an expression index on a column a pending stage drops', () => {
    // Neither names the column in `PRAGMA index_info`, and `DROP COLUMN` fails on both.
    for (const sql of [
      'CREATE INDEX idx_user_partial ON connections(name) WHERE execution_mode IS NOT NULL',
      'CREATE INDEX idx_user_expression ON connections(lower(execution_mode))'
    ]) {
      const store = load('v1.4.0');
      store.exec(sql);
      expect({ sql, stop: stopCode(store) }).toEqual({ sql, stop: 'STORE_SHAPE_CONFLICT' });
      expect(() => store.exec('ALTER TABLE connections DROP COLUMN execution_mode')).toThrow();
    }
  });

  it('an unknown trigger or view', () => {
    const withView = load('v1.14.0');
    withView.exec('CREATE VIEW open_tabs AS SELECT id FROM tabs WHERE closed_at IS NULL');
    expect(stopCode(withView)).toBe('STORE_UNKNOWN_OBJECT');
    const withTrigger = load('v1.14.0');
    withTrigger.exec(
      "CREATE TRIGGER touch_kv AFTER INSERT ON kv BEGIN UPDATE kv SET value = value WHERE key = 'x'; END"
    );
    expect(stopCode(withTrigger)).toBe('STORE_UNKNOWN_OBJECT');
  });

  it('a column only v2 creates, which a stage would add again after the copy', () => {
    for (const [table, column, type] of [
      ['connections', 'provider_id', 'TEXT'],
      ['connections', 'config_revision', 'INTEGER'],
      ['favorite_queries', 'provider_id', 'TEXT'],
      ['favorite_queries', 'former_connection_name', 'TEXT']
    ] as const) {
      const store = load('v1.14.0');
      store.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      let message = '';
      try {
        inspect(store);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe(
        `The ${table} table holds the column ${column}, which only v2 creates, so ` +
          'the upgrade would fail after the earlier stages.'
      );
    }
  });

  it('a table only v2 creates stops startup', () => {
    // Stage 5 adds the first head table that no v1 format has. A v1 file holding it would pass and
    // then fail at the stage's CREATE TABLE after the copy.
    const head = new Database(':memory:');
    createTables(head);
    const v1Tables = new Set(V1_COLUMNS.map((column) => column[0].toLowerCase()));
    const v2OnlyTables = (
      head
        .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as { name: string }[]
    )
      .map((row) => row.name.toLowerCase())
      .filter((table) => !v1Tables.has(table));
    // Stage 12 adds four, stage 14 the step table, stage 17 the stored descriptions.
    expect(v2OnlyTables.sort()).toEqual([
      'mongodb_catalog_listings',
      'operation_log_steps',
      'provider_catalog_scopes',
      'provider_descriptions',
      'provider_pins',
      'provider_resources',
      'provider_write_receipts'
    ]);

    for (const table of v2OnlyTables) {
      const store = load('v1.14.0');
      store.exec(`CREATE TABLE ${table} (x TEXT)`);
      let message = '';
      try {
        inspect(store);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe(
        `The store holds the table ${table}, which only v2 creates, so the upgrade would fail ` +
          'after the earlier stages.'
      );
    }
  });

  it('an index name only v2 creates stops startup', () => {
    const head = new Database(':memory:');
    createTables(head);
    const v1Names = new Set(V1_INDEXES.map(([, name]) => name.toLowerCase()));
    const v2OnlyIndexes = (
      head
        .query("SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL")
        .all() as { name: string; tbl_name: string }[]
    ).filter((index) => !v1Names.has(index.name.toLowerCase()));
    expect(v2OnlyIndexes.map((index) => index.name)).toContain('idx_operation_logs_created');

    for (const index of v2OnlyIndexes) {
      const store = load('v1.14.0');
      if (!store.query('SELECT 1 FROM sqlite_master WHERE name = ?').get(index.tbl_name)) {
        continue;
      }
      const first = (
        store.query(`PRAGMA table_info(${index.tbl_name})`).all() as { name: string }[]
      )[0]?.name;
      store.exec(`CREATE INDEX ${index.name} ON ${index.tbl_name}("${first}")`);
      let message = '';
      try {
        inspect(store);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toBe(
        `The store holds the index ${index.name}, which only v2 creates, so the upgrade would ` +
          'fail after the earlier stages.'
      );
    }
  });

  it('a table no release creates is still kept', () => {
    const store = load('v1.14.0');
    store.exec('CREATE TABLE my_notes (x TEXT)');
    expect(() => inspect(store)).not.toThrow();
  });

  it('a monghoul.db that holds a ledger', () => {
    const store = load('v1.14.0');
    store.exec('CREATE TABLE migration_ledger (stage_id TEXT PRIMARY KEY)');
    expect(stopCode(store)).toBe('STORE_SHAPE_CONFLICT');
  });
});
