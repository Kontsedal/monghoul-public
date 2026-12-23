import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { tabularOf } from '@shared/providers/sql/sqlResult';
import { QueryCancelledError, QueryTimeoutError } from '@sidecar/providers/run/abortReasons';
import { SqliteContexts, type SqliteTarget } from '@sidecar/providers/sqlite/host/sqliteContexts';
import type { SqliteQueryAnswer } from '@sidecar/providers/sqlite/host/sqliteHostProtocol';
import {
  SQLITE_NOT_A_READ_TEXT,
  type SqliteReadRun,
  SqliteReads,
  sqlitePayloadOf
} from '@sidecar/providers/sqlite/run/sqliteReads';
import { REPO_ROOT } from '@tests/helpers/repoRoot';

/**
 * A SQLite read through the host pool: rows with exact values, the result cap, a SQLite error with
 * its code name, a slow read that Stop and the deadline kill, and a read that waits for a slot and
 * is stopped before it is sent. Real host processes from the source entry.
 */

const ENTRY = resolve(REPO_ROOT, 'src/sidecar/index.ts');
let dir = '';
let file = '';
const pools: SqliteContexts[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-reads-'));
  file = join(dir, 'reads.db');
  const db = new Database(file, { create: true });
  db.run('CREATE TABLE t (id INTEGER PRIMARY KEY, n INTEGER, b BLOB, s TEXT)');
  db.run(
    "INSERT INTO t (n, b, s) VALUES (9007199254740993, x'00ff', 'a'), (2, NULL, 'b'), (3, NULL, 'c')"
  );
  db.close();
});
afterEach(async () => {
  for (const pool of pools.splice(0)) await pool.closeAll();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const target: () => SqliteTarget = () => ({
  connectionId: 'c1',
  revision: 1,
  config: {
    version: 1,
    path: file,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  },
  password: undefined,
  sshPassword: undefined
});

function reads(hostsPerProfile?: number) {
  const pool = new SqliteContexts({
    entry: () => ENTRY,
    ...(hostsPerProfile === undefined ? {} : { hostsPerProfile })
  });
  pools.push(pool);
  return new SqliteReads({ lease: (t, signal) => pool.lease(t, signal) });
}

const run = (text: string, signal: AbortSignal, resultLimit = 100): SqliteReadRun => ({
  operationId: 'op1',
  requestDigest: 'd1',
  target: target(),
  text,
  command: 'SELECT',
  resultLimit,
  signal
});

/** A read that runs until it is killed. */
const SLOW =
  'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c';

/** Start the host with a quick read, so a Stop that follows reaches a query and not a start. */
async function warm(subject: SqliteReads): Promise<SqliteReads> {
  await subject.run(run('SELECT 1', new AbortController().signal));
  return subject;
}

describe('SqliteReads', () => {
  it('answers the rows with exact values and the columns by declared type', async () => {
    const result = await reads().run(
      run('SELECT n, b, s FROM t ORDER BY id', new AbortController().signal)
    );
    expect(result).toMatchObject({
      providerId: 'sqlite',
      status: 'success',
      statementClass: 'read',
      command: 'SELECT'
    });
    const payload = tabularOf(result);
    expect(payload?.columns.map((column) => [column.name, column.category])).toEqual([
      ['n', 'integer'],
      ['b', 'binary'],
      ['s', 'text']
    ]);
    expect(payload?.rows[0]).toEqual([
      '9007199254740993',
      { kind: 'bytes', hex: '00ff', originalBytes: 2 },
      'a'
    ]);
    expect(payload?.completeness).toMatchObject({ rowsComplete: true, reason: 'complete' });
  });

  it('stops at the result cap and says the rows are not complete', async () => {
    const result = await reads().run(run('SELECT id FROM t', new AbortController().signal, 2));
    const payload = tabularOf(result);
    expect(payload?.rows).toHaveLength(2);
    expect(payload?.completeness).toMatchObject({
      rowsComplete: false,
      reason: 'row-limit',
      rerunRequired: true
    });
  });

  it('a window past the first row skips that many rows, and stamps its rowOffset', async () => {
    const signal = new AbortController().signal;
    // Rows 2 and 3 of 3: the host steps past the first, then keeps the cap.
    const window = await reads().run({
      ...run('SELECT id FROM t ORDER BY id', signal, 1),
      rowOffset: 1
    });
    expect(window.rowOffset).toBe(1);
    expect(tabularOf(window)?.rows).toEqual([['2']]);
    expect(tabularOf(window)?.completeness).toMatchObject({
      rowsComplete: false,
      reason: 'row-limit'
    });
    const last = await reads().run({
      ...run('SELECT id FROM t ORDER BY id', signal, 1),
      rowOffset: 2
    });
    expect(tabularOf(last)?.rows).toEqual([['3']]);
    expect(tabularOf(last)?.completeness).toMatchObject({ rowsComplete: true, reason: 'complete' });
    // An offset past the end is an empty, complete window.
    const past = await reads().run({
      ...run('SELECT id FROM t ORDER BY id', signal, 5),
      rowOffset: 9
    });
    expect(tabularOf(past)?.rows).toEqual([]);
    expect(tabularOf(past)?.completeness).toMatchObject({ rowsComplete: true });
    // The first window has no rowOffset, as every older result.
    const first = await reads().run(run('SELECT id FROM t ORDER BY id', signal, 1));
    expect(first.rowOffset).toBeUndefined();
  });

  it('a SQLite error keeps its text and its code name', async () => {
    const result = await reads().run(run('SELECT * FROM missing', new AbortController().signal));
    expect(result.status).toBe('error');
    expect(result.error).toMatchObject({ code: 'DATABASE_ERROR', retryable: false });
    expect(result.error?.message).toContain('no such table: missing');
    expect(result.error?.serverCodeName).toStartWith('SQLITE_ERROR');
  });

  it('Stop kills the host of a slow read, and the next read gets a new host', async () => {
    const subject = await warm(reads());
    const stop = new AbortController();
    const pending = subject.run(run(SLOW, stop.signal));
    await Bun.sleep(300);
    const before = performance.now();
    stop.abort(new QueryCancelledError('user'));
    const result = await pending;
    expect(performance.now() - before).toBeLessThan(2000);
    expect(result).toMatchObject({
      status: 'cancelled',
      cancellation: { reason: 'user', confirmation: 'server-confirmed' }
    });
    const next = await subject.run(
      run('SELECT count(*) AS c FROM t', new AbortController().signal)
    );
    expect(tabularOf(next)?.rows).toEqual([['3']]);
  });

  it('the deadline is a QUERY_TIMEOUT that names the time limit', async () => {
    const deadline = new AbortController();
    const pending = (await warm(reads())).run(run(SLOW, deadline.signal));
    await Bun.sleep(300);
    deadline.abort(new QueryTimeoutError(30_000));
    const result = await pending;
    expect(result.error).toMatchObject({ code: 'QUERY_TIMEOUT', retryable: true });
    expect(result.error?.message).toContain('30000 ms');
  });

  it('a read stopped while it waits for a slot was never sent', async () => {
    const subject = await warm(reads(1));
    const first = new AbortController();
    const slow = subject.run(run(SLOW, first.signal));
    await Bun.sleep(300);
    const waiting = new AbortController();
    const queued = subject.run(run('SELECT 1', waiting.signal));
    await Bun.sleep(50);
    waiting.abort(new QueryCancelledError('superseded'));
    expect(await queued).toMatchObject({
      status: 'cancelled',
      cancellation: { reason: 'superseded', confirmation: 'not-dispatched' }
    });
    first.abort(new QueryCancelledError('user'));
    await slow;
  });

  it('the host stops at the byte budget before the row that would pass it', async () => {
    const pool = new SqliteContexts({ entry: () => ENTRY });
    pools.push(pool);
    const lease = await pool.lease(target());
    try {
      // Each row of one one-letter text is 28 bytes of JSON with its comma.
      const answer = await lease.host.request<SqliteQueryAnswer>({
        op: 'query',
        sql: 'SELECT s FROM t ORDER BY id',
        params: [],
        cap: 100,
        budgetBytes: 60
      });
      expect(answer.rows).toHaveLength(2);
      expect(answer).toMatchObject({ more: false, byteLimited: true });
      expect(sqlitePayloadOf(answer).completeness).toMatchObject({
        rowsComplete: false,
        reason: 'byte-limit'
      });
    } finally {
      lease.release();
    }
  });

  it('with checkRead, a text the host classes as a write is refused before it runs', async () => {
    const subject = reads();
    const write = await subject.run({
      ...run('DELETE FROM t', new AbortController().signal),
      checkRead: true
    });
    expect(write.error).toMatchObject({
      code: 'STATEMENT_NOT_SUPPORTED',
      message: SQLITE_NOT_A_READ_TEXT
    });
    const read = await subject.run({
      ...run('SELECT count(*) FROM t', new AbortController().signal),
      checkRead: true
    });
    expect(tabularOf(read)?.rows).toEqual([['3']]);
  });
});

describe('the run times', () => {
  it('the total holds the connection time, so the query time is never negative', async () => {
    const pool = new SqliteContexts({ entry: () => ENTRY });
    pools.push(pool);
    // A slow lease stands for a slow connect.
    const slow = new SqliteReads({
      lease: async (t, signal) => {
        await Bun.sleep(60);
        return pool.lease(t, signal);
      }
    });
    const result = await slow.run(run('SELECT n FROM t', new AbortController().signal));
    expect(result.connectionTimeMs).toBeGreaterThanOrEqual(50);
    // The result header shows the total less the connection time as the query's time.
    expect(result.executionTimeMs).toBeGreaterThanOrEqual(result.connectionTimeMs);
  });
});
