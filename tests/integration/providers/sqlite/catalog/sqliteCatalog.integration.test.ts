import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  describeSqliteObject,
  hostRead,
  readSqliteObjects,
  SqliteObjectMissingError
} from '@sidecar/providers/sqlite/catalog/sqliteCatalog';
import { SqliteHostProcess } from '@sidecar/providers/sqlite/host/sqliteHostProcess';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The SQLite catalog reads: the objects of a file with every kind, the shadow tables of a virtual
 * table and the automatic indexes left out, and the details of a table (columns with hidden and
 * generated storage, the primary key, WITHOUT ROWID, STRICT, indexes with their origin and key
 * columns, composite foreign keys, triggers), an index, a view and a trigger. Read through a real
 * host process from the source entry.
 */

const ENTRY = resolve(REPO_ROOT, 'src/sidecar/index.ts');
let dir = '';
let host: SqliteHostProcess;
let fts5 = true;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-catalog-'));
  const file = join(dir, 'shop.db');
  const db = new Database(file, { create: true });
  db.run(`CREATE TABLE region (code TEXT, n INTEGER, PRIMARY KEY (code, n))`);
  db.run(`CREATE TABLE customers (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT DEFAULT 'anon',
    upper_name TEXT GENERATED ALWAYS AS (upper(name)) VIRTUAL,
    code TEXT, n INTEGER,
    FOREIGN KEY (code, n) REFERENCES region (code, n) ON DELETE CASCADE
  )`);
  db.run(`CREATE TABLE tags (tag TEXT PRIMARY KEY, uses INTEGER) WITHOUT ROWID, STRICT`);
  db.run(`CREATE INDEX customers_name ON customers (name DESC) WHERE name IS NOT NULL`);
  db.run(`CREATE INDEX customers_lower ON customers (lower(email))`);
  db.run(`CREATE VIEW active AS SELECT id, email FROM customers`);
  db.run(
    `CREATE TRIGGER customers_audit AFTER INSERT ON customers BEGIN UPDATE tags SET uses = uses + 1; END`
  );
  try {
    db.run(`CREATE VIRTUAL TABLE notes USING fts5(body)`);
  } catch {
    fts5 = false;
  }
  db.close();
  host = SqliteHostProcess.start(ENTRY);
  await host.request({ op: 'open', path: file, mode: 'read-only', busyTimeoutMs: 1000 });
});
afterAll(async () => {
  host.kill();
  await host.ended;
  rmSync(dir, { recursive: true, force: true });
});

describe('the SQLite catalog', () => {
  it('lists every object by kind and name; shadow tables and automatic indexes stay out', async () => {
    const objects = await readSqliteObjects(hostRead(host));
    const names = objects.map((object) => `${object.kind}:${object.name}`);
    expect(names).toEqual([
      'index:customers_lower',
      'index:customers_name',
      'table:customers',
      ...(fts5 ? ['table:notes'] : []),
      'table:region',
      'table:tags',
      'trigger:customers_audit',
      'view:active'
    ]);
    expect(names.some((name) => name.includes('autoindex') || name.includes('notes_'))).toBe(false);
    const tags = objects.find((object) => object.name === 'tags');
    expect(tags?.metadata).toEqual({
      kind: 'table',
      tableType: 'table',
      columnCount: 2,
      withoutRowid: true,
      strict: true
    });
    if (fts5) {
      expect(objects.find((object) => object.name === 'notes')?.metadata).toMatchObject({
        tableType: 'virtual'
      });
    }
    expect(objects.find((object) => object.name === 'customers_name')?.metadata).toEqual({
      kind: 'index',
      table: 'customers'
    });
  }, 30_000);

  it('describes a table: columns, key, indexes, composite foreign key and triggers', async () => {
    const described = await describeSqliteObject(hostRead(host), {
      version: 1,
      providerId: 'sqlite',
      kind: 'table',
      name: 'customers'
    });
    expect(described.sql).toContain('CREATE TABLE customers');
    expect(described.columns.map((c) => [c.name, c.type, c.notNull, c.storage])).toEqual([
      ['id', 'INTEGER', false, 'normal'],
      ['email', 'TEXT', true, 'normal'],
      ['name', 'TEXT', false, 'normal'],
      ['upper_name', 'TEXT', false, 'generated-virtual'],
      ['code', 'TEXT', false, 'normal'],
      ['n', 'INTEGER', false, 'normal']
    ]);
    expect(described.columns[2]?.defaultExpression).toBe("'anon'");
    const facts = described.tableFacts;
    expect(facts?.primaryKey).toEqual(['id']);
    expect(facts?.withoutRowid).toBe(false);
    expect(
      facts?.indexes.map((index) => [index.name, index.origin, index.unique, index.partial])
    ).toEqual([
      ['customers_lower', 'create', false, false],
      ['customers_name', 'create', false, true],
      ['sqlite_autoindex_customers_1', 'unique', true, false]
    ]);
    expect(facts?.indexes[0]?.columns).toEqual([
      { name: null, descending: false, collation: 'BINARY' }
    ]);
    expect(facts?.indexes[1]?.columns).toEqual([
      { name: 'name', descending: true, collation: 'BINARY' }
    ]);
    expect(facts?.foreignKeys).toEqual([
      {
        id: 0,
        table: 'region',
        from: ['code', 'n'],
        to: ['code', 'n'],
        onUpdate: 'NO ACTION',
        onDelete: 'CASCADE'
      }
    ]);
    expect(facts?.triggers).toEqual(['customers_audit']);
  }, 30_000);

  it('describes a composite primary key, an index, a view and a trigger', async () => {
    const read = hostRead(host);
    const at = (kind: 'table' | 'view' | 'index' | 'trigger', name: string) =>
      describeSqliteObject(read, { version: 1, providerId: 'sqlite', kind, name });
    expect((await at('table', 'region')).tableFacts?.primaryKey).toEqual(['code', 'n']);
    const index = await at('index', 'customers_name');
    expect(index.table).toBe('customers');
    expect(index.columns.map((column) => column.name)).toEqual(['name']);
    const view = await at('view', 'active');
    expect(view.columns.map((column) => column.name)).toEqual(['id', 'email']);
    expect(view.tableFacts).toBeUndefined();
    const trigger = await at('trigger', 'customers_audit');
    expect(trigger.table).toBe('customers');
    expect(trigger.sql).toContain('CREATE TRIGGER customers_audit');
  }, 30_000);

  it('a name that is not in the file throws SqliteObjectMissingError; a name with quotes is bound', async () => {
    const missing = await rejection(
      describeSqliteObject(hostRead(host), {
        version: 1,
        providerId: 'sqlite',
        kind: 'table',
        name: `x'); DROP TABLE customers; --`
      })
    );
    expect(missing).toBeInstanceOf(SqliteObjectMissingError);
    const still = await readSqliteObjects(hostRead(host));
    expect(still.some((object) => object.name === 'customers')).toBe(true);
  }, 30_000);
});
