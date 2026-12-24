import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import { SQLITE_EXPLAIN_PREFIX } from '@shared/providers/sqlite/sqlitePlan';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { decodeSqlResult } from '@sidecar/providers/sql/run/sqlResultCodecs';
import { SQLITE_REFUSALS } from '@sidecar/providers/sqlite/statements/sqliteStatements';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * A SQLite draft through the tab routes: the tab opens on the database `main`, Run plans on the
 * server and the coordinator runs the read through the host pool. The editor's analysis marks each
 * statement, Explain runs `EXPLAIN QUERY PLAN`, and a write and a refused statement do not run.
 */

let app: TestApp;
let dir = '';
let file = '';
let profileId = '';
let operations = 0;

beforeAll(() => {
  // The routes start a SQLite host from the sidecar's entry: here, the source entry.
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-sqlite-run-'));
  file = join(dir, 'run.db');
  const db = new Database(file, { create: true });
  db.run('CREATE TABLE t (id INTEGER PRIMARY KEY, n INTEGER, s TEXT)');
  db.run("INSERT INTO t (n, s) VALUES (9007199254740993, 'a'), (2, 'b')");
  db.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(async () => {
  app = await createTestApp(`sqlite-run-${Math.random().toString(36).slice(2, 8)}`);
  const view = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'sqlite',
      name: 'Local',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-write' },
      file: { grant: app.grant(file, 'read'), intent: 'open' }
    }
  });
  profileId = view.id;
});
afterEach(() => app.cleanup());

async function tabOf(text: string) {
  return app.caller.providerTabs.create({
    connectionId: profileId,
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

async function runOf(text: string, explain = false): Promise<SqlResult> {
  const tab = await tabOf(text);
  const answer = await app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId: `sqlite-run-${++operations}`,
    ...(explain ? { explain: true } : {})
  });
  return answer.result as SqlResult;
}

describe('a SQLite draft through the tab routes', () => {
  it('runs a read and answers its rows with exact values', async () => {
    const result = await runOf('SELECT n, s FROM t ORDER BY id');
    expect(result).toMatchObject({ providerId: 'sqlite', status: 'success', command: 'SELECT' });
    expect(tabularOf(result)?.rows).toEqual([
      ['9007199254740993', 'a'],
      ['2', 'b']
    ]);
  });

  it("after a read the idle host holds no lock: another program's write goes through", async () => {
    await runOf('SELECT n, s FROM t ORDER BY id');
    const other = new Database(file);
    try {
      other.run('PRAGMA busy_timeout = 200');
      // A cached EXPLAIN statement kept the read lock, and this write failed with "database is
      // locked" while the host sat idle in the pool.
      other.run("INSERT INTO t (n, s) VALUES (3, 'c')");
      other.run('DELETE FROM t WHERE n = 3');
    } finally {
      other.close();
    }
  });

  it('Explain of a PRAGMA is refused, and sets nothing', async () => {
    const error = await rejection<{ message: string }>(
      runOf('PRAGMA ignore_check_constraints = 1', true)
    );
    expect(error.message).toBe('Explain does not run on a PRAGMA.');
  });

  it('Explain runs EXPLAIN QUERY PLAN and never the statement', async () => {
    const result = await runOf('SELECT * FROM t WHERE id = 1', true);
    expect(result.status).toBe('success');
    const payload = tabularOf(result);
    expect(payload?.columns.map((column) => column.name)).toContain('detail');
    expect(SQLITE_EXPLAIN_PREFIX).toBe('EXPLAIN QUERY PLAN ');
    // The command marks a plan: a typed one too, and not a table of its columns.
    expect(result.command).toBe('EXPLAIN');
    const typed = await runOf('EXPLAIN QUERY PLAN SELECT * FROM t');
    expect(typed.command).toBe('EXPLAIN');
    const lookalike = await runOf("SELECT 2 AS id, 0 AS parent, 0 AS notused, 'SCAN t' AS detail");
    expect(lookalike.command).toBe('SELECT');
  });

  it('a PRAGMA that sets a setting runs as a write and leaves no setting; one that reads reads', async () => {
    // The write's host ends after it, so the next read has SQLite's default again.
    const set = await runOf('PRAGMA case_sensitive_like(1)');
    expect(set).toMatchObject({ status: 'success', writeOutcome: 'committed', command: 'PRAGMA' });
    const like = await runOf("SELECT 'ABC' LIKE 'abc'");
    expect(tabularOf(like)?.rows).toEqual([['1']]);
    // A quoted name is the plain one.
    const locking = await rejection<{ message: string }>(runOf('PRAGMA "locking_mode"(EXCLUSIVE)'));
    expect(locking.message).toBe(SQLITE_REFUSALS.openPragma);
    const info = await runOf('PRAGMA table_info(t)');
    expect(tabularOf(info)?.rows.map((row) => row[1])).toEqual(['id', 'n', 's']);
    expect(info.statementClass).toBe('read');
    // The journal mode with no value reads, as a read.
    const journal = await runOf('PRAGMA journal_mode');
    expect(journal).toMatchObject({ status: 'success', statementClass: 'read' });
    expect(tabularOf(journal)?.rows).toEqual([['delete']]);
  });

  it('two columns of one name and a trailing comment run', async () => {
    const result = await runOf('SELECT 1 AS a, 2 AS a -- two of one name');
    expect(tabularOf(result)?.rows).toEqual([['1', '2']]);
  });

  it('the plan refuses a refused statement before anything runs', async () => {
    const attach = await rejection<{ message: string }>(runOf("ATTACH 'other.db' AS other"));
    expect(attach.message).toBe(SQLITE_REFUSALS.attach);
    const count = await runOf('SELECT count(*) FROM t');
    expect(tabularOf(count)?.rows).toEqual([['2']]);
  });

  it("the editor's analysis marks a read, a write and a refusal", async () => {
    const analysis = await app.caller.providerTabs.analyzeSql({
      providerId: 'sqlite',
      text: "SELECT 1; DELETE FROM t; ATTACH 'x.db' AS x",
      requestRevision: 1,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0
    });
    expect(
      analysis.statements.map((statement) => [
        statement.command,
        statement.allowed,
        statement.reasonCode
      ])
    ).toEqual([
      ['SELECT', true, undefined],
      ['DELETE', true, undefined],
      ['ATTACH', false, 'refused-statement']
    ]);
  });

  it('Browse opens a draft of a table on main, with the table as its source, and it runs', async () => {
    const locator = {
      version: 1 as const,
      providerId: 'sqlite' as const,
      kind: 'table' as const,
      name: 't'
    };
    const raw = await app.caller.providerTabs.create({ connectionId: profileId, browse: locator });
    expect(raw.request.text).toBe('SELECT * FROM "t" LIMIT 100');
    // The app opens a Browse formatted, as a PostgreSQL or ClickHouse one.
    const tab = await app.caller.providerTabs.create({
      connectionId: profileId,
      browse: locator,
      format: true
    });
    expect(tab.request).toMatchObject({
      providerId: 'sqlite',
      database: 'main',
      schema: null,
      text: 'SELECT\n  *\nFROM\n  "t"\nLIMIT\n  100'
    });
    expect(tab.originResource).toEqual(locator);
    const answer = await app.caller.providerTabs.execute({
      tabId: tab.id,
      expectedRequestRevision: tab.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId: `sqlite-run-${++operations}`
    });
    expect(tabularOf(answer.result as SqlResult)?.rows).toHaveLength(2);
  });

  it('Browse refuses an index: only a table or a view has rows to browse', async () => {
    const error = await rejection<{ code: string }>(
      app.caller.providerTabs.create({
        connectionId: profileId,
        browse: { version: 1, providerId: 'sqlite', kind: 'index', name: 'i' } as never
      })
    );
    expect(error.code).toBe('BAD_REQUEST');
  });

  it('binds the values a statement names, by name or by number, and refuses one not entered', async () => {
    const run = async (
      text: string,
      parameters: { name: string; typeOid: null; text: string | null }[]
    ) => {
      const tab = await app.caller.providerTabs.create({
        connectionId: profileId,
        request: {
          version: 1,
          providerId: 'sqlite',
          kind: 'sql',
          database: 'main',
          schema: null,
          text,
          parameters
        }
      });
      const answer = await app.caller.providerTabs.execute({
        tabId: tab.id,
        expectedRequestRevision: tab.requestRevision,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0,
        operationId: `sqlite-run-${++operations}`
      });
      return answer.result as SqlResult;
    };
    const named = await run('SELECT s FROM t WHERE n = :n', [
      { name: ':n', typeOid: null, text: '2' }
    ]);
    expect(tabularOf(named)?.rows).toEqual([['b']]);
    const numbered = await run('SELECT ? || ?2 AS joined', [
      { name: '?1', typeOid: null, text: 'a' },
      { name: '?2', typeOid: null, text: '007' }
    ]);
    // `007` is not a number in its plain form: it binds as TEXT.
    expect(tabularOf(numbered)?.rows).toEqual([['a007']]);
    const missing = await rejection<{ message: string }>(run('SELECT :absent', []));
    expect(missing.message).toBe('Enter a value for :absent.');
  });
});

describe('a SQLite script through Run script', () => {
  const script = async (text: string, onError?: 'stop' | 'continue') => {
    const tab = await tabOf(text);
    const answer = await app.caller.providerTabs.executeScript({
      tabId: tab.id,
      expectedRequestRevision: tab.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId: `sqlite-run-${++operations}`,
      ...(onError ? { onError } : {})
    });
    return answer.result as SqlResult;
  };
  const statuses = (result: SqlResult) => result.script?.steps.map((step) => step.status);

  it('runs every statement in order and keeps each grid', async () => {
    const result = await script('SELECT 1 AS a;\nSELECT count(*) AS n FROM t');
    expect(result.status).toBe('success');
    expect(statuses(result)).toEqual(['success', 'success']);
    expect(
      result.script?.results.map((one) => one.payload?.kind === 'tabular' && one.payload.rows)
    ).toEqual([[['1']], [['2']]]);
    expect(decodeSqlResult(result)).toEqual(result as never);
  });

  it('stops at the first error, and On error Continue runs the statements after it', async () => {
    const text = 'SELECT 1;\nSELECT * FROM missing;\nSELECT 3';
    const stopped = await script(text);
    expect(statuses(stopped)).toEqual(['success', 'error', 'skipped']);
    expect(stopped.error?.message).toMatch(/^Statement 2 of the script: /);
    const going = await script(text, 'continue');
    expect(statuses(going)).toEqual(['success', 'error', 'success']);
  });

  it('a refused statement refuses the script, and nothing runs', async () => {
    const attach = await rejection<{ message: string }>(
      script("SELECT 1;\nATTACH 'other.db' AS other")
    );
    expect(attach.message).toBe(`Statement 2 of the script: ${SQLITE_REFUSALS.attach}`);
    const count = await runOf('SELECT count(*) FROM t');
    expect(tabularOf(count)?.rows).toEqual([['2']]);
  });
});
