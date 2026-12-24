import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LEDGER_TABLE_SQL } from '@sidecar/platform/storage/migrationLedger';
import * as schema from '@sidecar/platform/storage/schema';
import { createTables } from '@sidecar/platform/storage/schemaSql';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { extractChecks, pragmas, structure } from '@tests/helpers/store/sqliteSchema';
import { is } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';

/**
 * One schema source for tests. `createTestDatabase` runs the head `createTables()`, so the helper
 * keeps no copy of the schema. This suite checks the three things that can still differ:
 *
 * - The test database against a fresh store of the real app. The store comes from `AppDatabase`
 *   in a child process, so it covers what a fresh install writes: `prepareStore`, the ledger table
 *   and `upgradeStore`. A change to the head schema itself does not fail this case, because both
 *   sides run `createTables()`. `freshSchema.unit.test.ts` catches that change against the v1 fixtures.
 * - The pragmas. They belong to the connection, not to the file, so only a real `AppDatabase`
 *   connection can show them. This is why the child process stays.
 * - The Drizzle tables in `schema.ts` against the head columns. A column in one and not the other
 *   makes a Drizzle query throw "no such column", or leaves a column no query can reach.
 */

/**
 * Head columns that no Drizzle table declares. There are none today; an entry must name a column
 * the head still has.
 */
const HEAD_ONLY_COLUMNS = new Set<string>();

/**
 * Head tables with no Drizzle table. The ledger is raw SQL in `migrationLedger.ts`. `license` is a
 * leftover of the paid versions, and only the secrets sweep reads it.
 */
const HEAD_ONLY_TABLES = new Set(['migration_ledger', 'license']);

let appStructure: Record<string, unknown>;
let appPragmas: Record<string, unknown>;
let helperSqlite: Database;
let helperPath: string;
let appDataDir: string;

beforeAll(async () => {
  appDataDir = mkdtempSync(join(tmpdir(), 'monghoul-schema-parity-'));

  // Built in a child process: `AppDatabase` is a singleton that holds the log file and paths
  // captured at import, so doing it inline segfaults the runner.
  //
  // `spawn` and await, never `spawnSync`: this file runs in the same process as the Mongo-backed
  // suites, and blocking the event loop for the child's lifetime stalls the driver's heartbeats
  // long enough to crash the runner in native code partway through a full run.
  const proc = Bun.spawn(['bun', 'tests/helpers/store/dumpRealSchema.ts', appDataDir], {
    stdout: 'pipe',
    stderr: 'pipe'
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited
  ]);

  if (exitCode !== 0) {
    throw new Error(`dumpRealSchema.ts exited ${exitCode}: ${stderr || '(no stderr)'}`);
  }
  // The child answers in files, not on stdout: it shares stdout with the logger, whose
  // "Opening database" lines are not JSON. `stdout` is kept only for the failure message.
  const read = (file: string): Record<string, unknown> => {
    const path = join(appDataDir, file);
    if (!existsSync(path)) {
      throw new Error(`dumpRealSchema.ts wrote no ${file}. stdout: ${stdout || '(empty)'}`);
    }
    return JSON.parse(readFileSync(path, 'utf8'));
  };
  appStructure = read('structure.json');
  appPragmas = read('pragmas.json');

  const helper = createTestDatabase('schema-parity');
  helperSqlite = helper.sqlite;
  helperPath = helper.path;
});

afterAll(() => {
  try {
    helperSqlite?.close();
  } catch {}
  if (helperPath) cleanupTestDatabase(helperPath);
  // Best-effort: on Windows the child's logger may still hold <dataDir>/logs/app.log briefly.
  try {
    rmSync(appDataDir, { recursive: true, force: true });
  } catch {}
});

/**
 * One column as both sides can state it: SQL type, NOT NULL and primary key.
 *
 * NOT NULL counts a primary key as not null on both sides. Drizzle marks every primary key
 * `notNull`, and `PRAGMA table_info` answers `notnull = 0` for a primary key that is not declared
 * NOT NULL. The primary key itself is compared on its own, so the rule hides no difference.
 * Defaults are not compared: Drizzle's `$defaultFn` timestamps have no SQL default, and
 * `mcp_settings.token` has an SQL default that Drizzle does not declare.
 */
const columnShape = (type: string, notNull: boolean, primaryKey: boolean) =>
  `${type.toLowerCase()} notnull=${notNull || primaryKey} pk=${primaryKey}`;

/** Every column of every table in the head store: `createTables()` and the ledger table. */
function headColumns(): Record<string, Record<string, string>> {
  const head = new Database(':memory:');
  try {
    createTables(head);
    head.exec(LEDGER_TABLE_SQL);
    const tables = head
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[];
    return Object.fromEntries(
      tables.map(({ name }) => [
        name,
        Object.fromEntries(
          (
            head.query(`PRAGMA table_info("${name}")`).all() as {
              name: string;
              type: string;
              notnull: number;
              pk: number;
            }[]
          ).map((column) => [
            column.name,
            columnShape(column.type, column.notnull === 1, column.pk > 0)
          ])
        )
      ])
    );
  } finally {
    head.close();
  }
}

/** Every column of every Drizzle table that `schema.ts` exports. */
function drizzleColumns(): Record<string, Record<string, string>> {
  return Object.fromEntries(
    Object.values(schema)
      .filter((value) => is(value, SQLiteTable))
      .map((table) => {
        const config = getTableConfig(table as SQLiteTable);
        // A composite primary key is table config, not a column flag.
        const compositeKey = new Set(
          config.primaryKeys.flatMap((key) => key.columns.map((column) => column.name))
        );
        return [
          config.name,
          Object.fromEntries(
            config.columns.map((column) => [
              column.name,
              columnShape(
                column.getSQLType(),
                column.notNull,
                column.primary || compositeKey.has(column.name)
              )
            ])
          )
        ];
      })
  );
}

describe('one schema source for tests', () => {
  it('the test database equals a fresh head store (columns, foreign keys, UNIQUEs, CHECKs, indexes)', () => {
    expect(Object.keys(appStructure).length).toBeGreaterThan(10);
    expect(structure(helperSqlite)).toEqual(appStructure);
  });

  it('the test database sets the pragmas the app sets', () => {
    expect(appPragmas).toMatchObject({
      journal_mode: 'wal',
      foreign_keys: 1,
      busy_timeout: 5000,
      journal_size_limit: 16 * 1024 * 1024
    });
    expect(pragmas(helperSqlite)).toEqual(appPragmas);
  });

  it('every Drizzle table declares exactly the head columns', () => {
    const head = headColumns();
    const expected = Object.fromEntries(
      Object.entries(head)
        .filter(([table]) => !HEAD_ONLY_TABLES.has(table))
        .map(([table, columns]) => [
          table,
          Object.fromEntries(
            Object.entries(columns).filter(
              ([column]) => !HEAD_ONLY_COLUMNS.has(`${table}.${column}`)
            )
          )
        ])
    );
    expect(drizzleColumns()).toEqual(expected);

    // Each exception names something the head has, so a dropped column takes its exception along.
    for (const entry of HEAD_ONLY_COLUMNS) {
      const [table = '', column = ''] = entry.split('.');
      expect(Object.keys(head[table] ?? {})).toContain(column);
    }
    for (const table of HEAD_ONLY_TABLES) expect(Object.keys(head)).toContain(table);
  });
});

/** A small schema with one of each part `structure()` reports. */
const STRUCTURE_DDL = `
  CREATE TABLE parent (id TEXT PRIMARY KEY);
  CREATE TABLE child (
    id TEXT PRIMARY KEY,
    parent_id TEXT REFERENCES parent(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT CHECK (kind IN ('a', 'b')),
    UNIQUE (parent_id, name)
  );
  CREATE INDEX idx_child_kind ON child(kind);
  CREATE UNIQUE INDEX idx_child_live_name ON child(name) WHERE kind = 'a';
`;

function structureOf(ddl: string): Record<string, unknown> {
  const sqlite = new Database(':memory:');
  try {
    sqlite.exec(ddl);
    return structure(sqlite);
  } finally {
    sqlite.close();
  }
}

describe('structure', () => {
  it('reports the foreign keys, UNIQUEs, CHECKs and indexes of a schema', () => {
    const out = structureOf(STRUCTURE_DDL);
    expect(out['table child']).toMatchObject({
      foreignKeys: ['parent_id -> parent.id update=NO ACTION delete=CASCADE'],
      uniques: ['parent_id,name'],
      checks: ["CHECK (kind IN ('a', 'b'))"]
    });
    expect(out['index idx_child_kind']).toEqual({
      table: 'child',
      unique: 0,
      columns: ['kind'],
      where: null
    });
    expect(out['index idx_child_live_name']).toEqual({
      table: 'child',
      unique: 1,
      columns: ['name'],
      where: "kind = 'a'"
    });
  });

  const changes: [string, string, string][] = [
    ['the ON DELETE of a foreign key', 'ON DELETE CASCADE', 'ON DELETE SET NULL'],
    ['a UNIQUE', ',\n    UNIQUE (parent_id, name)\n', '\n'],
    ['a CHECK', "IN ('a', 'b')", "IN ('a', 'c')"],
    ['a plain index', '  CREATE INDEX idx_child_kind ON child(kind);\n', ''],
    ['the WHERE of a partial index', "WHERE kind = 'a'", "WHERE kind = 'b'"]
  ];
  for (const [part, from, to] of changes) {
    it(`answers a different structure when only ${part} differs`, () => {
      expect(STRUCTURE_DDL).toContain(from);
      expect(structureOf(STRUCTURE_DDL.replace(from, to))).not.toEqual(structureOf(STRUCTURE_DDL));
    });
  }
});

describe('extractChecks', () => {
  it('pulls each CHECK out of a CREATE TABLE, normalising whitespace', () => {
    const ddl = `CREATE TABLE t (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK(type IN ('a',
        'b')),
      n INTEGER CHECK (n > 0)
    )`;
    expect(extractChecks(ddl)).toEqual(['CHECK (n > 0)', "CHECK(type IN ('a', 'b'))"]);
  });

  it('keeps nested parentheses inside one constraint', () => {
    expect(extractChecks('CREATE TABLE t (n INTEGER CHECK ((n > 0) AND (n < 10)))')).toEqual([
      'CHECK ((n > 0) AND (n < 10))'
    ]);
  });

  it('answers an empty list for a table with no CHECK', () => {
    expect(extractChecks('CREATE TABLE t (id TEXT PRIMARY KEY)')).toEqual([]);
  });
});
