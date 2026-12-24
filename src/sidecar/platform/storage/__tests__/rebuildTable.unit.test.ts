import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { readLedger, runStages } from '@sidecar/platform/storage/migrationLedger';
import { type RebuildSpec, rebuildTable } from '@sidecar/platform/storage/rebuildTable';
import type { MigrationStage } from '@sidecar/platform/storage/stages/stage';
import type { StoreStartupError } from '@sidecar/platform/storage/storeErrors';

/**
 * The shared table rebuild and the runner around it. The primitive copies, swaps and indexes inside
 * the caller's transaction; the runner turns foreign keys off before the transaction and checks
 * them before commit.
 */

/** A parent with two children that cascade from it, as `tabs` has `tab_results` and windows. */
function store(): Database {
  const sqlite = new Database(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(`
    CREATE TABLE parent (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('a', 'b')), note TEXT);
    CREATE INDEX idx_parent_kind ON parent(kind);
    CREATE TABLE child (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parent(id) ON DELETE CASCADE);
    CREATE TABLE window (id TEXT PRIMARY KEY, parent_id TEXT UNIQUE REFERENCES parent(id) ON DELETE CASCADE);
    INSERT INTO parent VALUES ('p1', 'a', 'first'), ('p2', 'b', NULL);
    INSERT INTO child VALUES ('c1', 'p1'), ('c2', 'p2');
    INSERT INTO window VALUES ('w1', 'p2');
  `);
  return sqlite;
}

/** The parent with a wider CHECK and one more column. */
const widened: RebuildSpec = {
  table: 'parent',
  columnsSql: `id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('a', 'b', 'c')), note TEXT, added INTEGER`,
  indexes: ['CREATE INDEX idx_parent_kind ON parent(kind)']
};

function rebuildStage(spec: RebuildSpec, after?: (sqlite: Database) => void): MigrationStage {
  return {
    id: 'm01-test-rebuild',
    rebuilds: () => [spec.table],
    drops: { columns: [], tables: [] },
    apply(sqlite) {
      const { rows } = rebuildTable(sqlite, spec);
      after?.(sqlite);
      return { rows };
    }
  };
}

const run = (sqlite: Database, stage: MigrationStage) =>
  runStages(sqlite, {
    stages: [stage],
    appVersion: '2.0.0-test',
    detectedFormat: 'v2:v1-baseline',
    backupFile: 'backups/before.db'
  });

const all = (sqlite: Database, sql: string) => sqlite.query(sql).all();
const foreignKeysOn = (sqlite: Database) =>
  (sqlite.query('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys === 1;

function stopOf(action: () => unknown): StoreStartupError | null {
  try {
    action();
  } catch (error) {
    return error as StoreStartupError;
  }
  return null;
}

describe('the rebuild primitive', () => {
  it('copies every shared column and row', () => {
    const sqlite = store();
    expect(run(sqlite, rebuildStage(widened))).toEqual(['m01-test-rebuild']);

    expect(all(sqlite, 'SELECT id, kind, note, added FROM parent ORDER BY id')).toEqual([
      { id: 'p1', kind: 'a', note: 'first', added: null },
      { id: 'p2', kind: 'b', note: null, added: null }
    ]);
    // The new CHECK, the index again, and the row count in the ledger row.
    sqlite.query("INSERT INTO parent (id, kind) VALUES ('p3', 'c')").run();
    expect(
      all(
        sqlite,
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_parent_kind'"
      )
    ).toHaveLength(1);
    expect(readLedger(sqlite)?.[0]?.details).toBe(JSON.stringify({ rows: 2 }));
  });

  it('fills a new column from an expression over the old row', () => {
    const sqlite = store();
    run(
      sqlite,
      rebuildStage({ ...widened, expressions: { added: "CASE kind WHEN 'a' THEN 1 ELSE 2 END" } })
    );
    expect(all(sqlite, 'SELECT id, added FROM parent ORDER BY id')).toEqual([
      { id: 'p1', added: 1 },
      { id: 'p2', added: 2 }
    ]);
  });

  it('keeps the children when the parent is rebuilt, as tab_results and detached_windows under tabs', () => {
    const sqlite = store();
    run(sqlite, rebuildStage(widened));

    expect(all(sqlite, 'SELECT id, parent_id FROM child ORDER BY id')).toEqual([
      { id: 'c1', parent_id: 'p1' },
      { id: 'c2', parent_id: 'p2' }
    ]);
    expect(all(sqlite, 'SELECT id FROM window')).toEqual([{ id: 'w1' }]);
    // The cascade still works, so the children point at the new table.
    sqlite.query("DELETE FROM parent WHERE id = 'p2'").run();
    expect(all(sqlite, 'SELECT id FROM child ORDER BY id')).toEqual([{ id: 'c1' }]);
    expect(all(sqlite, 'SELECT id FROM window')).toEqual([]);
  });

  it('a failure after the drop rolls back', () => {
    const sqlite = store();
    const before = all(sqlite, "SELECT sql FROM sqlite_master WHERE name = 'parent'");
    // The index statement fails after the old table was dropped and the new one renamed.
    const failing = rebuildStage({
      ...widened,
      indexes: ['CREATE INDEX idx_parent_kind ON parent(missing)']
    });

    const stop = stopOf(() => run(sqlite, failing));

    expect(stop?.code).toBe('STORE_STAGE_FAILED');
    expect(stop?.backupFile).toBe('backups/before.db');
    expect(all(sqlite, "SELECT sql FROM sqlite_master WHERE name = 'parent'")).toEqual(before);
    expect(all(sqlite, 'SELECT count(*) AS n FROM child')).toEqual([{ n: 2 }]);
    expect(all(sqlite, "SELECT name FROM sqlite_master WHERE name LIKE '%_rebuild'")).toEqual([]);
    // The ledger table came in the same transaction, so it is gone too.
    expect(readLedger(sqlite)).toBeNull();
  });

  it('foreign keys are on again after success and failure', () => {
    const ok = store();
    run(ok, rebuildStage(widened));
    expect(foreignKeysOn(ok)).toBe(true);

    const failed = store();
    stopOf(() =>
      run(
        failed,
        rebuildStage(widened, () => {
          throw new Error('injected');
        })
      )
    );
    expect(foreignKeysOn(failed)).toBe(true);
    expect(failed.inTransaction).toBe(false);
  });

  it('a violation the rebuild adds rolls back; one that existed before is reported and ignored', () => {
    // A child whose parent is gone already: the store had it before the stage.
    const kept = store();
    kept.exec(
      "PRAGMA foreign_keys = OFF; INSERT INTO child VALUES ('c9', 'gone'); PRAGMA foreign_keys = ON"
    );
    expect(run(kept, rebuildStage(widened))).toEqual(['m01-test-rebuild']);
    expect(JSON.parse(readLedger(kept)?.[0]?.details ?? '{}')).toEqual({
      rows: 2,
      keptForeignKeyViolations: { 'child -> parent (key 0)': 1 }
    });

    // A rebuild that changes the parent keys leaves every child pointing at nothing.
    const broken = store();
    const stop = stopOf(() =>
      run(broken, rebuildStage({ ...widened, expressions: { id: "id || '-moved'" } }))
    );
    expect(stop?.code).toBe('STORE_STAGE_FAILED');
    expect(stop?.message).toContain('the rebuild adds foreign key violations');
    expect(all(broken, 'SELECT id FROM parent ORDER BY id')).toEqual([{ id: 'p1' }, { id: 'p2' }]);
  });

  it('a source column the stage does not name stops the stage', () => {
    const sqlite = store();
    sqlite.exec('ALTER TABLE parent ADD COLUMN user_kept TEXT');
    sqlite.query("UPDATE parent SET user_kept = 'mine'").run();

    const stop = stopOf(() => run(sqlite, rebuildStage(widened)));
    expect(stop?.code).toBe('STORE_STAGE_FAILED');
    expect(stop?.message).toContain('has the column user_kept, which the rebuild does not keep');
    expect(all(sqlite, 'SELECT user_kept FROM parent')).toEqual([
      { user_kept: 'mine' },
      { user_kept: 'mine' }
    ]);

    // Named in `consumes`, the stage drops it on purpose.
    expect(run(sqlite, rebuildStage({ ...widened, consumes: ['user_kept'] }))).toEqual([
      'm01-test-rebuild'
    ]);
  });

  it('a carrying rebuild keeps an unknown column with its type, NOT NULL and default', () => {
    const sqlite = store();
    sqlite.exec("ALTER TABLE parent ADD COLUMN user_kept TEXT NOT NULL DEFAULT 'none'");
    sqlite.exec('ALTER TABLE parent ADD COLUMN user_count INTEGER');
    sqlite.exec('CREATE INDEX idx_parent_user ON parent(user_kept)');
    sqlite.query("UPDATE parent SET user_kept = 'mine', user_count = 7 WHERE id = 'p1'").run();
    let carried: string[] = [];
    const stage: MigrationStage = {
      ...rebuildStage(widened),
      apply(inner) {
        const result = rebuildTable(inner, { ...widened, carryUnknown: true });
        carried = result.carried;
        return { rows: result.rows };
      }
    };

    expect(run(sqlite, stage)).toEqual(['m01-test-rebuild']);

    expect(carried).toEqual(['user_kept', 'user_count']);
    expect(all(sqlite, 'SELECT id, user_kept, user_count FROM parent ORDER BY id')).toEqual([
      { id: 'p1', user_kept: 'mine', user_count: 7 },
      { id: 'p2', user_kept: 'none', user_count: null }
    ]);
    const info = all(sqlite, 'PRAGMA table_info(parent)') as {
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
    }[];
    expect(info.find((column) => column.name === 'user_kept')).toMatchObject({
      type: 'TEXT',
      notnull: 1,
      dflt_value: "'none'"
    });
    // The widened CHECK holds, and the old index on the carried column is back.
    expect(all(sqlite, "SELECT name FROM sqlite_master WHERE name = 'idx_parent_user'")).toEqual([
      { name: 'idx_parent_user' }
    ]);
    sqlite.exec("INSERT INTO parent (id, kind) VALUES ('p3', 'c')");
    expect(all(sqlite, "SELECT user_kept FROM parent WHERE id = 'p3'")).toEqual([
      { user_kept: 'none' }
    ]);
  });

  it('a carrying rebuild takes an expression default, which PRAGMA reports without brackets', () => {
    const sqlite = new Database(':memory:');
    sqlite.exec(`
      CREATE TABLE parent (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, note TEXT,
        user_sum INTEGER DEFAULT (1 + 2), user_text TEXT DEFAULT ('a' || 'b'), user_neg INTEGER DEFAULT -1
      );
      INSERT INTO parent (id, kind) VALUES ('p1', 'a');
    `);
    const stage: MigrationStage = {
      ...rebuildStage(widened),
      apply(inner) {
        return { rows: rebuildTable(inner, { ...widened, carryUnknown: true }).rows };
      }
    };

    expect(run(sqlite, stage)).toEqual(['m01-test-rebuild']);

    sqlite.exec("INSERT INTO parent (id, kind) VALUES ('p2', 'c')");
    expect(all(sqlite, 'SELECT id, user_sum, user_text, user_neg FROM parent ORDER BY id')).toEqual(
      [
        { id: 'p1', user_sum: 3, user_text: 'ab', user_neg: -1 },
        { id: 'p2', user_sum: 3, user_text: 'ab', user_neg: -1 }
      ]
    );
  });

  it('a carrying rebuild stops on a generated column or a column named like the rowid', () => {
    for (const extra of [
      'user_twice INTEGER GENERATED ALWAYS AS (length(id) * 2) VIRTUAL',
      'user_stored INTEGER GENERATED ALWAYS AS (length(id)) STORED',
      'rowid INTEGER',
      'OID TEXT',
      '_rowid_ TEXT'
    ]) {
      const sqlite = new Database(':memory:');
      sqlite.exec(`CREATE TABLE parent (id TEXT PRIMARY KEY, kind TEXT NOT NULL, ${extra})`);
      sqlite.exec("INSERT INTO parent (id, kind) VALUES ('p1', 'a')");
      const stage: MigrationStage = {
        ...rebuildStage(widened),
        apply(inner) {
          return { rows: rebuildTable(inner, { ...widened, carryUnknown: true }).rows };
        }
      };

      const stop = stopOf(() => run(sqlite, stage));

      expect({ extra, code: stop?.code }).toEqual({ extra, code: 'STORE_STAGE_FAILED' });
      expect(stop?.message).toContain('which the rebuild cannot carry');
    }
  });

  it('a carrying rebuild takes NOT NULL with no default and a default ADD COLUMN refuses on rows', () => {
    const sqlite = new Database(':memory:');
    sqlite.exec(`
      CREATE TABLE parent (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, note TEXT,
        user_strict TEXT NOT NULL, user_seen TEXT DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO parent VALUES ('p1', 'a', NULL, 'x', 'then');
    `);
    const stage: MigrationStage = {
      ...rebuildStage(widened),
      apply(inner) {
        return { rows: rebuildTable(inner, { ...widened, carryUnknown: true }).rows };
      }
    };

    expect(run(sqlite, stage)).toEqual(['m01-test-rebuild']);

    expect(all(sqlite, 'SELECT id, user_strict, user_seen FROM parent')).toEqual([
      { id: 'p1', user_strict: 'x', user_seen: 'then' }
    ]);
    const info = all(sqlite, 'PRAGMA table_info(parent)') as {
      name: string;
      notnull: number;
      dflt_value: string | null;
    }[];
    expect(info.filter((column) => column.name.startsWith('user_'))).toMatchObject([
      { name: 'user_strict', notnull: 1, dflt_value: null },
      { name: 'user_seen', notnull: 0, dflt_value: 'CURRENT_TIMESTAMP' }
    ]);
  });

  it('refuses to run with foreign keys on or outside a transaction', () => {
    const sqlite = store();
    sqlite.exec('BEGIN');
    expect(() => rebuildTable(sqlite, widened)).toThrow('needs foreign keys off');
    sqlite.exec('ROLLBACK');
    sqlite.exec('PRAGMA foreign_keys = OFF');
    expect(() => rebuildTable(sqlite, widened)).toThrow("needs the caller's transaction");
    expect(all(sqlite, 'SELECT count(*) AS n FROM child')).toEqual([{ n: 2 }]);
  });

  it('a copy that loses a row stops the stage', () => {
    // A conflict clause in the new DDL drops a row in silence; the count catches it.
    const sqlite = store();
    const stop = stopOf(() =>
      run(
        sqlite,
        rebuildStage({
          ...widened,
          columnsSql: widened.columnsSql.replace(
            'id TEXT PRIMARY KEY',
            'id TEXT PRIMARY KEY ON CONFLICT IGNORE'
          ),
          expressions: { id: "'same'" }
        })
      )
    );
    expect(stop?.code).toBe('STORE_STAGE_FAILED');
    expect(stop?.message).toContain('The rebuild of parent copied 1 of 2 rows');
    expect(all(sqlite, 'SELECT id FROM parent ORDER BY id')).toEqual([{ id: 'p1' }, { id: 'p2' }]);
  });

  it('keeps every rowid, so a new violation cannot hide behind one the rebuild repairs', () => {
    // c9 points at 'gone' before the stage. The rebuild renames p1 to 'gone': c9 is repaired and
    // c1 breaks. The count per key stays 1; the violating row does not.
    const sqlite = store();
    sqlite.exec(
      "PRAGMA foreign_keys = OFF; INSERT INTO child VALUES ('c9', 'gone'); PRAGMA foreign_keys = ON"
    );
    const rowids = all(sqlite, 'SELECT rowid, id FROM parent ORDER BY rowid');

    const stop = stopOf(() =>
      run(
        sqlite,
        rebuildStage({
          ...widened,
          expressions: { id: "CASE id WHEN 'p1' THEN 'gone' ELSE id END" }
        })
      )
    );
    expect(stop?.code).toBe('STORE_STAGE_FAILED');
    expect(stop?.message).toContain('the rebuild adds foreign key violations');

    // A rebuild that changes nothing keeps the rowids of a table with a hidden rowid.
    run(sqlite, rebuildStage(widened));
    expect(all(sqlite, 'SELECT rowid, id FROM parent ORDER BY rowid')).toEqual(rowids);
  });

  it('a violation in the rebuilt table itself keeps its key, because every rowid is kept', () => {
    // window rows at rowid 1 and 3; the one at 3 already points at nothing. A copy that renumbered
    // the rowids would show it at 2, a new key, and stop the stage.
    const sqlite = store();
    sqlite.exec(`
      PRAGMA foreign_keys = OFF;
      INSERT INTO window VALUES ('w2', 'p1'), ('w3', 'gone');
      DELETE FROM window WHERE id = 'w2';
      PRAGMA foreign_keys = ON;
    `);
    const rowids = all(sqlite, 'SELECT rowid, id FROM window ORDER BY rowid');
    const windowSpec: RebuildSpec = {
      table: 'window',
      columnsSql:
        'id TEXT PRIMARY KEY, parent_id TEXT UNIQUE REFERENCES parent(id) ON DELETE CASCADE',
      indexes: []
    };

    expect(run(sqlite, rebuildStage(windowSpec))).toEqual(['m01-test-rebuild']);
    expect(all(sqlite, 'SELECT rowid, id FROM window ORDER BY rowid')).toEqual(rowids);
    expect(JSON.parse(readLedger(sqlite)?.[0]?.details ?? '{}').keptForeignKeyViolations).toEqual({
      'window -> parent (key 0)': 1
    });
  });

  it('a new violation in a WITHOUT ROWID child table rolls back, though its rows have no rowid', () => {
    const sqlite = store();
    sqlite.exec(`
      CREATE TABLE note (id TEXT PRIMARY KEY, parent_id TEXT REFERENCES parent(id)) WITHOUT ROWID;
      PRAGMA foreign_keys = OFF;
      INSERT INTO note VALUES ('n1', 'p1'), ('n9', 'gone');
      PRAGMA foreign_keys = ON;
    `);
    // The rebuild renames p1, so n1 breaks too: one violating row before, two after.
    const stop = stopOf(() =>
      run(
        sqlite,
        rebuildStage({
          ...widened,
          expressions: { id: "CASE id WHEN 'p1' THEN 'p1-moved' ELSE id END" }
        })
      )
    );
    expect(stop?.code).toBe('STORE_STAGE_FAILED');
    expect(stop?.message).toContain('note -> parent (key 0): 1');
  });

  it('keeps every rowid when the old table held it in an INTEGER PRIMARY KEY, and for a DESC key', () => {
    for (const columnsSql of [
      'id INTEGER NOT NULL, v TEXT',
      'id INTEGER PRIMARY KEY DESC, v TEXT'
    ]) {
      const sqlite = new Database(':memory:');
      sqlite.exec(`
        CREATE TABLE numbered (id INTEGER PRIMARY KEY, v TEXT);
        INSERT INTO numbered VALUES (5, 'a'), (9, 'b');
      `);
      run(sqlite, rebuildStage({ table: 'numbered', columnsSql, indexes: [] }));
      expect({
        columnsSql,
        rows: all(sqlite, 'SELECT rowid, id, v FROM numbered ORDER BY rowid')
      }).toEqual({
        columnsSql,
        rows: [
          { id: 5, rowid: 5, v: 'a' },
          { id: 9, rowid: 9, v: 'b' }
        ]
      });
    }
  });

  it('keeps a violation the store had when the rebuild changes the case of the table name', () => {
    // A stored `Window` comes back as `window`, the name the stage gives, and its row that already
    // pointed at nothing is the same row: foreign_key_check names the child table with its case.
    const sqlite = new Database(':memory:');
    sqlite.exec(`
      CREATE TABLE parent (id TEXT PRIMARY KEY);
      CREATE TABLE Window (id TEXT PRIMARY KEY, parent_id TEXT REFERENCES parent(id));
      INSERT INTO parent VALUES ('p1');
      INSERT INTO Window VALUES ('w1', 'p1'), ('w9', 'gone');
    `);
    const windowSpec: RebuildSpec = {
      table: 'window',
      columnsSql: 'id TEXT PRIMARY KEY, parent_id TEXT REFERENCES parent(id)',
      indexes: []
    };
    expect(run(sqlite, rebuildStage(windowSpec))).toEqual(['m01-test-rebuild']);
    expect(
      all(sqlite, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'window'")
    ).toEqual([{ name: 'window' }]);
  });

  it("keeps the table's other indexes, and stops when one names a column the rebuild drops", () => {
    const sqlite = store();
    sqlite.exec('CREATE INDEX user_parent_note ON parent(note)');
    run(sqlite, rebuildStage(widened));
    expect(
      all(
        sqlite,
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'parent' AND sql IS NOT NULL ORDER BY name"
      )
    ).toEqual([{ name: 'idx_parent_kind' }, { name: 'user_parent_note' }]);

    const dropping = store();
    dropping.exec('CREATE INDEX user_parent_note ON parent(note)');
    const stop = stopOf(() =>
      run(
        dropping,
        rebuildStage({
          ...widened,
          columnsSql: `id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('a', 'b', 'c'))`,
          consumes: ['note']
        })
      )
    );
    expect(stop?.code).toBe('STORE_STAGE_FAILED');
    expect(all(dropping, 'SELECT note FROM parent ORDER BY id')).toEqual([
      { note: 'first' },
      { note: null }
    ]);
  });

  it('a table with the temporary name stops the stage instead of being reused', () => {
    const sqlite = store();
    sqlite.exec('CREATE TABLE __monghoul_rebuild_parent (id TEXT)');
    const stop = stopOf(() => run(sqlite, rebuildStage(widened)));
    expect(stop?.message).toContain('holds a table __monghoul_rebuild_parent');
  });

  it('matches expressions to columns without case, and stops on one that names no column', () => {
    const sqlite = store();
    run(sqlite, rebuildStage({ ...widened, expressions: { Added: '7' } }));
    expect(all(sqlite, 'SELECT DISTINCT added FROM parent')).toEqual([{ added: 7 }]);

    const typo = store();
    const stop = stopOf(() =>
      run(typo, rebuildStage({ ...widened, expressions: { addded: '7' } }))
    );
    expect(stop?.message).toContain('has an expression for no column: addded');
  });
});

describe('the runner around a stage', () => {
  it('a stage that ends the transaction itself stops the run', () => {
    const sqlite = store();
    const committing: MigrationStage = {
      id: 'm01-test-commits',
      rebuilds: () => [],
      drops: { columns: [], tables: [] },
      apply(db) {
        db.exec('COMMIT');
        return undefined;
      }
    };
    const stop = stopOf(() => run(sqlite, committing));
    expect(stop?.message).toContain('m01-test-commits ended the transaction itself');
    // Its own COMMIT kept its work, so the stop must not say that nothing changed.
    expect(stop?.message).not.toContain('changed nothing');
    expect(sqlite.inTransaction).toBe(false);
  });
});
