import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SqliteHostEnded,
  SqliteHostFailure,
  SqliteHostProcess
} from '@sidecar/providers/sqlite/host/sqliteHostProcess';
import type {
  SqliteClassifyAnswer,
  SqliteOpenAnswer,
  SqliteQueryAnswer,
  SqliteRunAnswer
} from '@sidecar/providers/sqlite/host/sqliteHostProtocol';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * The SQLite host process from the source entry, on real files in a temporary folder. It opens a
 * file read-only, read-write and new; classes statements from EXPLAIN; reads every storage class
 * exactly; stops a long write by killing the process, which leaves the file whole and the write
 * rolled back; waits for a locked file and then fails; and refuses a file that is not a database.
 */

const ENTRY = resolve(REPO_ROOT, 'src/sidecar/index.ts');
let dir = '';
const hosts: SqliteHostProcess[] = [];

const host = () => {
  const started = SqliteHostProcess.start(ENTRY);
  hosts.push(started);
  return started;
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-gate-'));
});
afterEach(async () => {
  for (const started of hosts.splice(0)) {
    started.kill();
    await started.ended;
  }
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const seed = (name: string) => {
  const file = join(dir, name);
  const db = new Database(file, { create: true });
  db.run('CREATE TABLE t (id INTEGER PRIMARY KEY, n INTEGER, r REAL, s TEXT, b BLOB, any)');
  db.run("INSERT INTO t VALUES (1, 9007199254740993, 0.1, 'héllo', x'00ff', NULL)");
  db.close();
  return file;
};

describe('the SQLite host process', () => {
  it('opens a file read-write and answers its facts', async () => {
    const file = seed('facts.db');
    const opened = await host().request<SqliteOpenAnswer>({
      op: 'open',
      path: file,
      mode: 'read-write',
      busyTimeoutMs: 1000
    });
    expect(opened.version).toMatch(/^3\.\d+\.\d+$/);
    expect(opened.pageSize).toBeGreaterThan(0);
    expect(opened.journalMode).toBe('delete');
    expect(opened.fileBytes).toBeGreaterThan(0);
  }, 30_000);

  it('reads every storage class exactly, with the declared types', async () => {
    const started = host();
    await started.request({
      op: 'open',
      path: seed('values.db'),
      mode: 'read-only',
      busyTimeoutMs: 0
    });
    const answer = await started.request<SqliteQueryAnswer>({
      op: 'query',
      sql: 'SELECT n, r, s, b, any, typeof(any) FROM t',
      params: [],
      cap: 10
    });
    expect(answer.columns.map((column) => column.declaredType)).toEqual([
      'INTEGER',
      'REAL',
      'TEXT',
      'BLOB',
      null,
      null
    ]);
    expect(answer.rows).toEqual([
      [
        { kind: 'integer', text: '9007199254740993' },
        { kind: 'real', text: '0.1' },
        { kind: 'text', text: 'héllo' },
        { kind: 'blob', hex: '00ff', bytes: 2 },
        { kind: 'null' },
        { kind: 'text', text: 'null' }
      ]
    ]);
    expect(answer.more).toBe(false);
  }, 30_000);

  it('stops at the cap, and keeps two columns of one name apart', async () => {
    const started = host();
    await started.request({
      op: 'open',
      path: seed('cap.db'),
      mode: 'read-only',
      busyTimeoutMs: 0
    });
    const long = await started.request<SqliteQueryAnswer>({
      op: 'query',
      sql: 'WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c) SELECT n FROM c',
      params: [],
      cap: 3
    });
    expect(long.rows.length).toBe(3);
    expect(long.more).toBe(true);
    const same = await started.request<SqliteQueryAnswer>({
      op: 'query',
      sql: 'SELECT 1 AS a, 2 AS a',
      params: [],
      cap: 10
    });
    expect(same.columns.map((column) => column.name)).toEqual(['a', 'a']);
    expect(same.rows).toEqual([
      [
        { kind: 'integer', text: '1' },
        { kind: 'integer', text: '2' }
      ]
    ]);
  }, 30_000);

  it('a read led by a comment stops at the cap, and a RETURNING led by WITH keeps two columns of one name apart', async () => {
    const started = host();
    await started.request({
      op: 'open',
      path: seed('led.db'),
      mode: 'read-write',
      busyTimeoutMs: 0
    });
    // Row 6 fails with an integer overflow: a read that took every row first would fail.
    const led = await started.request<SqliteQueryAnswer>({
      op: 'query',
      sql: '/* a note */ WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 10) SELECT n AS a, CASE WHEN n > 5 THEN abs(-9223372036854775808) ELSE n END AS a FROM c',
      params: [],
      cap: 3
    });
    expect(led.columns.map((column) => column.name)).toEqual(['a', 'a']);
    expect(led.rows.length).toBe(3);
    expect(led.more).toBe(true);
    const returned = await started.request<SqliteRunAnswer>({
      op: 'run',
      sql: 'WITH v(x) AS (SELECT 7) INSERT INTO t (n) SELECT x FROM v RETURNING n AS a, 3 AS a',
      params: []
    });
    expect(returned.returned?.rows).toEqual([
      [
        { kind: 'integer', text: '7' },
        { kind: 'integer', text: '3' }
      ]
    ]);
  }, 30_000);

  it('the row hash reads a TEXT by its bytes, so two invalid UTF-8 texts hash apart', async () => {
    const file = join(dir, 'bytes.db');
    const db = new Database(file, { create: true });
    db.run('CREATE TABLE b (s TEXT, r REAL, x BLOB)');
    // x'ff' and x'fe' are no UTF-8: both decode to U+FFFD. The rowid is the key and no column.
    db.run(
      "INSERT INTO b VALUES (CAST(x'ff' AS TEXT), 0.0, x'00'), (CAST(x'fe' AS TEXT), 0.0, x'00')"
    );
    db.close();
    const started = host();
    await started.request({ op: 'open', path: file, mode: 'read-write', busyTimeoutMs: 0 });
    const key = (id: number) => [{ kind: 'integer' as const, text: String(id) }];
    const answer = await started.request<{ hashes: (string | null)[] }>({
      op: 'rowHashes',
      table: 'b',
      key: { kind: 'rowid' },
      rows: [key(1), key(2), key(9)]
    });
    const [first, second, missing] = answer.hashes;
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toBe(second);
    expect(missing).toBeNull();
  }, 30_000);

  it('classes a statement from EXPLAIN', async () => {
    const started = host();
    await started.request({
      op: 'open',
      path: seed('classes.db'),
      mode: 'read-write',
      busyTimeoutMs: 0
    });
    const classOf = async (sql: string) =>
      (await started.request<SqliteClassifyAnswer>({ op: 'classify', sql })).statementClass;
    expect(await classOf('SELECT * FROM t')).toBe('read');
    expect(await classOf('INSERT INTO t (n) VALUES (2)')).toBe('write');
    expect(await classOf('DELETE FROM t')).toBe('write');
    expect(await classOf('CREATE TABLE u (x)')).toBe('write');
    expect(await classOf('PRAGMA table_info(t)')).toBe('read');
    expect(await classOf('PRAGMA user_version = 3')).toBe('write');
    expect(await classOf('PRAGMA journal_mode = wal')).toBe('write');
    // With no value the PRAGMA reads the mode.
    expect(await classOf('PRAGMA journal_mode')).toBe('read');
    expect(await classOf('PRAGMA main.journal_mode')).toBe('read');
    expect(await classOf('VACUUM')).toBe('write');
    expect(await classOf('BEGIN')).toBe('transaction');
    expect(await classOf("ATTACH ':memory:' AS x")).toBe('attach');
    // A statement that names no table that exists does not prepare: SQLite's own error.
    const failure = await rejection<SqliteHostFailure>(classOf('SELECT * FROM missing'));
    expect(failure).toBeInstanceOf(SqliteHostFailure);
    expect(failure.message).toContain('no such table');
  }, 30_000);

  it('a kill stops a long write at once, and the file stays whole with the write rolled back', async () => {
    const file = seed('kill.db');
    const started = host();
    await started.request({ op: 'open', path: file, mode: 'read-write', busyTimeoutMs: 0 });
    const write = started.request<SqliteRunAnswer>({
      op: 'run',
      sql: 'INSERT INTO t (n) WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 50000000) SELECT x FROM c',
      params: []
    });
    await Bun.sleep(500);
    const t0 = performance.now();
    started.kill();
    const ended = await rejection<SqliteHostEnded>(write);
    expect(ended).toBeInstanceOf(SqliteHostEnded);
    expect(ended.killed).toBe(true);
    expect(performance.now() - t0).toBeLessThan(2000);
    const check = new Database(file);
    expect(check.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    expect(check.query('SELECT count(*) AS n FROM t').get()).toEqual({ n: 1 });
    check.close();
  }, 30_000);

  it('a write waits for a locked file, then fails with SQLITE_BUSY', async () => {
    const file = seed('locked.db');
    const holder = new Database(file);
    holder.run('BEGIN IMMEDIATE');
    try {
      const started = host();
      await started.request({ op: 'open', path: file, mode: 'read-write', busyTimeoutMs: 300 });
      const t0 = performance.now();
      const failure = await rejection<SqliteHostFailure>(
        started.request({ op: 'run', sql: 'INSERT INTO t (n) VALUES (2)', params: [] })
      );
      expect(failure.code).toStartWith('SQLITE_BUSY');
      expect(performance.now() - t0).toBeGreaterThanOrEqual(250);
    } finally {
      holder.run('ROLLBACK');
      holder.close();
    }
  }, 30_000);

  it('refuses a file that is not a database, a missing file, and a new file over one that exists', async () => {
    const junk = join(dir, 'junk.db');
    writeFileSync(junk, 'this is not a database file, it is a long line of text');
    const opens = [
      { path: junk, mode: 'read-only' as const },
      { path: join(dir, 'missing.db'), mode: 'read-write' as const },
      { path: seed('exists.db'), mode: 'create' as const }
    ];
    const codes: string[] = [];
    for (const open of opens) {
      const failure = await rejection<SqliteHostFailure>(
        host().request({ op: 'open', ...open, busyTimeoutMs: 0 })
      );
      codes.push(failure.code);
    }
    expect(codes).toEqual(['SQLITE_NOTADB', 'FILE_MISSING', 'FILE_EXISTS']);
  }, 30_000);

  it('creates a new empty database, and a read-only file refuses a write', async () => {
    const created = host();
    const file = join(dir, 'new.db');
    await created.request({ op: 'open', path: file, mode: 'create', busyTimeoutMs: 0 });
    await created.request({ op: 'run', sql: 'CREATE TABLE x (a)', params: [] });
    const reader = host();
    await reader.request({ op: 'open', path: file, mode: 'read-only', busyTimeoutMs: 0 });
    const failure = await rejection<SqliteHostFailure>(
      reader.request({ op: 'run', sql: 'INSERT INTO x VALUES (1)', params: [] })
    );
    expect(failure.code).toStartWith('SQLITE_READONLY');
  }, 30_000);
});
