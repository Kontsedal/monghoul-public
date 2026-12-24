import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import type { WriteOutcomePhase } from '@shared/providers/writeReceipts';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { QueryCancelledError } from '@sidecar/providers/run/abortReasons';
import { SqliteContexts, type SqliteTarget } from '@sidecar/providers/sqlite/host/sqliteContexts';
import {
  SQLITE_STOPPED_AFTER_SEND_TEXT,
  type SqliteWriteRun,
  SqliteWrites
} from '@sidecar/providers/sqlite/writes/sqliteWrites';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * SQLite writes: a write runs in autocommit in a host and answers its count; SQLite's error rolls
 * it back; a write with no WHERE needs its review; a read-only profile refuses before anything; a
 * DDL lists the new object; a script writes; and a Stop after the send leaves the outcome unknown
 * while the file stays whole. Real host processes from the source entry.
 */

const ENTRY = resolve(REPO_ROOT, 'src/sidecar/index.ts');
let app: TestApp;
let dir = '';
let seed = '';
let file = '';
let operations = 0;
type TrpcError = { code: string; message: string; cause?: unknown };

beforeAll(() => {
  setBundlePath(ENTRY);
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-writes-'));
  seed = join(dir, 'seed.db');
  const db = new Database(seed, { create: true });
  db.run('CREATE TABLE t (id INTEGER PRIMARY KEY, n INTEGER NOT NULL)');
  db.run('INSERT INTO t (n) VALUES (1), (2)');
  db.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-writes-${Math.random().toString(36).slice(2, 8)}`);
  file = join(dir, `copy-${Math.random().toString(36).slice(2, 8)}.db`);
  copyFileSync(seed, file);
});
afterEach(() => app.cleanup());

async function profile(accessMode: 'read-write' | 'read-only' = 'read-write') {
  const view = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'sqlite',
      name: `Local ${accessMode}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode },
      file: { grant: app.grant(file, 'read'), intent: 'open' }
    }
  });
  return view.id;
}

function draft(connectionId: string, text: string): Promise<ProviderQueryTab> {
  return app.caller.providerTabs.create({
    connectionId,
    request: {
      version: 1,
      providerId: 'sqlite',
      kind: 'sql',
      database: 'main',
      schema: null,
      text,
      parameters: []
    }
  });
}

const offsets = { selectionStart: 0, selectionEnd: 0, cursorOffset: 0 };

function execute(tab: ProviderQueryTab, writeReviewToken?: string): Promise<ProviderRunAnswer> {
  return app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    ...offsets,
    operationId: `sqlite-write-${++operations}`,
    ...(writeReviewToken ? { writeReviewToken } : {})
  });
}

// A read-write connection: after a killed write it rolls the hot journal back, as SQLite's next
// read-write open does. A read-only one answers SQLITE_READONLY_ROLLBACK there.
const rowsOf = (sql: string) => {
  const db = new Database(file);
  try {
    return db.query(sql).values();
  } finally {
    db.close();
  }
};

const reasonOf = (error: TrpcError) => (error.cause as { reason?: string } | undefined)?.reason;

describe('SQLite writes through the tab routes', () => {
  it('an INSERT commits in autocommit and answers its count', async () => {
    const id = await profile();
    const answer = await execute(await draft(id, 'INSERT INTO t (n) VALUES (3), (4)'));
    expect(answer.status).toBe('success');
    expect(answer.result).toMatchObject({
      providerId: 'sqlite',
      status: 'success',
      statementClass: 'dml',
      command: 'INSERT',
      writeOutcome: 'committed',
      affectedRows: '2'
    });
    expect(rowsOf('SELECT n FROM t ORDER BY id')).toEqual([[1], [2], [3], [4]]);
  });

  it("SQLite's error rolls the write back whole", async () => {
    const id = await profile();
    // The second row breaks NOT NULL: the first one is not kept either.
    const answer = await execute(await draft(id, 'INSERT INTO t (n) VALUES (5), (NULL)'));
    expect(answer.result).toMatchObject({
      status: 'error',
      writeOutcome: 'rolled-back',
      error: { code: 'DATABASE_ERROR', serverCodeName: 'SQLITE_CONSTRAINT_NOTNULL' }
    });
    expect(rowsOf('SELECT count(*) FROM t')).toEqual([[2]]);
  });

  it('a DELETE with no WHERE runs only with its review token', async () => {
    const id = await profile();
    const tab = await draft(id, 'DELETE FROM t');
    const bare = await rejection<TrpcError>(execute(tab));
    expect([bare.code, reasonOf(bare)]).toEqual(['BAD_REQUEST', 'write-review-required']);
    expect(rowsOf('SELECT count(*) FROM t')).toEqual([[2]]);
    const review = await app.caller.providerTabs.prepareWriteReview({
      tabId: tab.id,
      expectedRequestRevision: tab.requestRevision,
      ...offsets
    });
    expect(review).toMatchObject({
      text: 'DELETE FROM t',
      command: 'DELETE',
      statementClass: 'dml',
      reasons: ['no-where'],
      writeProtected: false
    });
    const answer = await execute(tab, review.token);
    expect(answer.result).toMatchObject({ writeOutcome: 'committed', affectedRows: '2' });
    expect(rowsOf('SELECT count(*) FROM t')).toEqual([[0]]);
  });

  it('a read-only profile refuses a write before anything runs', async () => {
    const id = await profile('read-only');
    const answer = await execute(await draft(id, 'INSERT INTO t (n) VALUES (9)'));
    expect(answer).toMatchObject({
      status: 'rejected',
      result: { writeOutcome: 'not-dispatched', error: { code: 'WRITE_DISABLED' } }
    });
    expect(rowsOf('SELECT count(*) FROM t')).toEqual([[2]]);
  });

  it('a CREATE commits as DDL, and the next listing names the new table', async () => {
    const id = await profile();
    await app.caller.providerCatalog.sqliteListChildren({ connectionId: id, refresh: false });
    const answer = await execute(await draft(id, 'CREATE TABLE added (a TEXT)'));
    expect(answer.result).toMatchObject({
      statementClass: 'ddl',
      command: 'CREATE',
      writeOutcome: 'committed',
      affectedRows: null
    });
    const listing = await app.caller.providerCatalog.sqliteListChildren({
      connectionId: id,
      refresh: false
    });
    expect(listing.items.map((item) => item.name)).toContain('added');
  });

  it('a script writes and reads in order, each write in autocommit', async () => {
    const id = await profile();
    const tab = await draft(id, 'INSERT INTO t (n) VALUES (7);\nSELECT count(*) FROM t');
    const answer = await app.caller.providerTabs.executeScript({
      tabId: tab.id,
      expectedRequestRevision: tab.requestRevision,
      ...offsets,
      operationId: `sqlite-write-${++operations}`
    });
    const result = answer.result as SqlResult;
    expect(result.script?.steps.map((step) => [step.status, step.writeOutcome])).toEqual([
      ['success', 'committed'],
      ['success', undefined]
    ]);
    expect(tabularOf(result.script?.results[0] ?? null)?.rows).toEqual([['3']]);
  });
});

describe('SQLite writes: TEMP tables and RETURNING', () => {
  it('a TEMP table ends with its host; the tree acts on the main file', async () => {
    const id = await profile();
    await execute(await draft(id, 'CREATE TEMP TABLE t (x)'));
    const read = await execute(await draft(id, 'SELECT count(*) FROM t'));
    expect(tabularOf(read.result as SqlResult)?.rows).toEqual([['2']]);
    const clear = {
      connectionId: id,
      action: 'truncate' as const,
      locator: {
        version: 1 as const,
        providerId: 'sqlite' as const,
        kind: 'table' as const,
        name: 't'
      }
    };
    const review = await app.caller.providerActions.prepare(clear);
    await app.caller.providerActions.execute({
      ...clear,
      operationId: `sqlite-write-${++operations}`,
      writeReviewToken: review.token
    });
    expect(rowsOf('SELECT count(*) FROM t')).toEqual([[0]]);
  });

  it('a write with RETURNING answers its rows', async () => {
    const id = await profile();
    const answer = await execute(
      await draft(id, 'INSERT INTO t (n) VALUES (7), (8) RETURNING id, n')
    );
    expect(answer.result).toMatchObject({ writeOutcome: 'committed', affectedRows: '2' });
    expect(tabularOf(answer.result as SqlResult)?.rows).toEqual([
      ['3', '7'],
      ['4', '8']
    ]);
    expect(rowsOf('SELECT count(*) FROM t')).toEqual([[4]]);
  });
});

describe("the SQLite tree's Drop, Clear All Rows and Rename", () => {
  const table = { version: 1 as const, providerId: 'sqlite' as const, kind: 'table' as const };

  it('each action runs once with its token; the review names the statement', async () => {
    const connectionId = await profile();
    const clear = { connectionId, action: 'truncate' as const, locator: { ...table, name: 't' } };
    const review = await app.caller.providerActions.prepare(clear);
    expect(review).toMatchObject({
      text: 'DELETE FROM main."t"',
      command: 'DELETE',
      reasons: ['no-where'],
      database: 'main',
      schema: null
    });
    const cleared = await app.caller.providerActions.execute({
      ...clear,
      operationId: `sqlite-write-${++operations}`,
      writeReviewToken: review.token
    });
    expect(cleared.status).toBe('success');
    expect(rowsOf('SELECT count(*) FROM t')).toEqual([[0]]);

    const rename = {
      connectionId,
      action: 'rename' as const,
      locator: { ...table, name: 't' },
      newName: 'renamed'
    };
    const renameReview = await app.caller.providerActions.prepare(rename);
    expect(renameReview.text).toBe('ALTER TABLE main."t" RENAME TO "renamed"');
    await app.caller.providerActions.execute({
      ...rename,
      operationId: `sqlite-write-${++operations}`,
      writeReviewToken: renameReview.token
    });
    const drop = { connectionId, action: 'drop' as const, locator: { ...table, name: 'renamed' } };
    const dropReview = await app.caller.providerActions.prepare(drop);
    expect(dropReview).toMatchObject({
      text: 'DROP TABLE IF EXISTS main."renamed"',
      reasons: ['drop']
    });
    await app.caller.providerActions.execute({
      ...drop,
      operationId: `sqlite-write-${++operations}`,
      writeReviewToken: dropReview.token
    });
    expect(rowsOf("SELECT name FROM sqlite_schema WHERE type = 'table'")).toEqual([]);
  });

  it('a read-only profile is refused at prepare, before any confirm', async () => {
    const connectionId = await profile('read-only');
    const refused = await rejection<TrpcError>(
      app.caller.providerActions.prepare({
        connectionId,
        action: 'drop',
        locator: { ...table, name: 't' }
      })
    );
    expect(refused.code).toBe('FORBIDDEN');
    expect(rowsOf('SELECT count(*) FROM t')).toEqual([[2]]);
  });
});

describe('SqliteWrites', () => {
  const target = (): SqliteTarget => ({
    connectionId: 'c1',
    revision: 1,
    config: {
      version: 1,
      path: file,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-write'
    },
    password: undefined,
    sshPassword: undefined
  });

  it('a Stop after the send kills the host: the outcome is unknown, and the file stays whole', async () => {
    const contexts = new SqliteContexts({ entry: () => ENTRY });
    const writes = new SqliteWrites({ lease: (t, signal) => contexts.lease(t, signal) });
    const phases: WriteOutcomePhase[] = [];
    const stop = new AbortController();
    let sent = false;
    const run: SqliteWriteRun = {
      operationId: 'op-long',
      requestDigest: 'digest',
      target: target(),
      // Tens of millions of rows: it runs long enough for the Stop.
      text: 'INSERT INTO t (n) WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 50000000) SELECT x FROM c',
      params: [],
      statementClass: 'dml',
      command: 'INSERT',
      resultLimit: 1000,
      deadlineAt: Date.now() + 60_000,
      signal: stop.signal,
      receipt: {
        markExecuting: () => true,
        markCommitPending: () => true,
        settle: (outcome) => {
          phases.push(outcome);
          return true;
        }
      },
      onSent: () => {
        sent = true;
        setTimeout(() => stop.abort(new QueryCancelledError('user')), 300);
      }
    };
    try {
      const result = await writes.run(run);
      expect(sent).toBe(true);
      expect(result).toMatchObject({
        status: 'unknown',
        writeOutcome: 'unknown',
        error: { code: 'WRITE_OUTCOME_UNKNOWN', message: SQLITE_STOPPED_AFTER_SEND_TEXT }
      });
      expect(phases).toEqual(['unknown']);
      // SQLite rolled the write back: the file holds its two rows and passes its check.
      expect(rowsOf('SELECT count(*) FROM t')).toEqual([[2]]);
      expect(rowsOf('PRAGMA integrity_check')).toEqual([['ok']]);
    } finally {
      await contexts.closeAll();
    }
  }, 60_000);

  it('a write the recheck refuses never goes out', async () => {
    const contexts = new SqliteContexts({ entry: () => ENTRY });
    const writes = new SqliteWrites({ lease: (t, signal) => contexts.lease(t, signal) });
    const phases: WriteOutcomePhase[] = [];
    try {
      const result = await writes.run({
        operationId: 'op-recheck',
        requestDigest: 'digest',
        target: target(),
        text: 'INSERT INTO t (n) VALUES (8)',
        params: [],
        statementClass: 'dml',
        command: 'INSERT',
        resultLimit: 1000,
        deadlineAt: Date.now() + 60_000,
        signal: new AbortController().signal,
        receipt: {
          markExecuting: () => true,
          markCommitPending: () => true,
          settle: (outcome) => {
            phases.push(outcome);
            return true;
          }
        },
        beforeSend: () => 'The connection changed.'
      });
      expect(result).toMatchObject({
        status: 'error',
        writeOutcome: 'not-dispatched',
        error: { code: 'WRITE_NOT_COMMITTED' }
      });
      expect(phases).toEqual(['not-dispatched']);
      expect(rowsOf('SELECT count(*) FROM t')).toEqual([[2]]);
    } finally {
      await contexts.closeAll();
    }
  }, 30_000);
});
