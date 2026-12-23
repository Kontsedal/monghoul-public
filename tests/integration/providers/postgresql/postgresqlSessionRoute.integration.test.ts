import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
import { NOT_COUNTABLE_TEXT } from '@shared/providers/sql/sqlCountText';
import { ONLY_READS_PAGE_TEXT } from '@shared/providers/sql/sqlLimits';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import {
  EXPLAIN_NO_PAGE_TEXT,
  SHOW_SESSION_PAGE_TEXT
} from '@sidecar/query/providerTabs/providerTabsRun';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';
import { startCommitDropProxy } from '../../../../scripts/lib/fixtures/commitDropProxy';

/**
 * A tab's open transaction through the routes: sessionBegin, the tab's Run inside it, sessionCommit
 * and sessionRollback. Another session sees nothing until COMMIT; a failed statement keeps the
 * transaction; a deferred constraint refuses the COMMIT; a lost COMMIT reply is unknown. The admin
 * role makes the schema `ud124_session`; the writer role runs every case.
 */

const up = await postgresFixtureUp();
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;
const nextId = () => `op-session-${RUN}-${++operations}`;
const WRITER = FIXTURE_ROLES.writer;
const SCHEMA = 'ud124_session';

async function observe(sql: string): Promise<Record<string, unknown>[]> {
  const client = new pg.Client(fixtureConfig('pg18', 'admin'));
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  if (!up) return;
  await observe(`
DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
CREATE SCHEMA ${SCHEMA};
CREATE TABLE ${SCHEMA}.items (id integer PRIMARY KEY);
CREATE TABLE ${SCHEMA}.parents (id integer PRIMARY KEY);
CREATE TABLE ${SCHEMA}.children (
  id integer PRIMARY KEY,
  parent integer REFERENCES ${SCHEMA}.parents (id) DEFERRABLE INITIALLY DEFERRED
);
CREATE FUNCTION ${SCHEMA}.bump() RETURNS integer LANGUAGE sql AS $f$
  INSERT INTO ${SCHEMA}.items VALUES (77) RETURNING 1
$f$;
GRANT USAGE ON SCHEMA ${SCHEMA} TO ${WRITER.user};
GRANT EXECUTE ON FUNCTION ${SCHEMA}.bump() TO ${WRITER.user};
CREATE FUNCTION ${SCHEMA}.wipe() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER AS $f$
  BEGIN TRUNCATE ${SCHEMA}.items; RETURN 1; END
$f$;
GRANT EXECUTE ON FUNCTION ${SCHEMA}.wipe() TO ${WRITER.user};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${SCHEMA} TO ${WRITER.user};
`);
});

afterAll(async () => {
  if (!up) return;
  await observe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-session-${Math.random().toString(36).slice(2, 8)}`);
  if (up) await observe(`DELETE FROM ${SCHEMA}.items; DELETE FROM ${SCHEMA}.children`);
});
afterEach(async () => {
  await app.runtime.postgresqlSessions.closeAll();
  app.cleanup();
});

type TrpcError = { code: string; message: string };

async function profile(options: { port?: number } = {}): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `session-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: options.port ?? FIXTURE_SERVERS.pg18.port,
        database: FIXTURE_DATABASE,
        username: WRITER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-write'
      },
      secrets: {
        password: { action: 'set', value: WRITER.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

function draft(connectionId: string, text: string): Promise<ProviderQueryTab> {
  return app.caller.providerTabs.create({
    connectionId,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: SCHEMA,
      text,
      parameters: []
    }
  });
}

/** Saves `text` in the tab and runs it with the tab's Run, in Manual commit when asked. */
async function runText(
  tab: ProviderQueryTab,
  text: string,
  options: { manualCommit?: boolean; rowOffset?: number; resultLimit?: number } = {}
): Promise<ProviderRunAnswer> {
  const saved = await app.caller.providerTabs.updateRequest({
    tabId: tab.id,
    expectedRequestRevision: (await current(tab)).requestRevision,
    request: { ...tab.request, text }
  });
  return app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: saved.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId: nextId(),
    ...(options.manualCommit ? { manualCommit: true } : {}),
    ...(options.rowOffset ? { rowOffset: options.rowOffset } : {}),
    ...(options.resultLimit ? { resultLimit: options.resultLimit } : {})
  });
}

/** Saves `text` and runs it with Run all in Manual commit. */
async function runAllManual(tab: ProviderQueryTab, text: string): Promise<ProviderRunAnswer> {
  const saved = await app.caller.providerTabs.updateRequest({
    tabId: tab.id,
    expectedRequestRevision: (await current(tab)).requestRevision,
    request: { ...tab.request, text }
  });
  return app.caller.providerTabs.executeScript({
    tabId: tab.id,
    expectedRequestRevision: saved.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId: nextId(),
    session: true
  });
}

/** How each statement of a script's answer ended. */
const stepsOf = (answer: ProviderRunAnswer) =>
  (answer.result.script?.steps ?? []).map((step) => step.status);

async function current(tab: ProviderQueryTab): Promise<ProviderQueryTab> {
  const fresh = await app.caller.tab.get({ id: tab.id });
  return fresh as unknown as ProviderQueryTab;
}

const ids = async (table = 'items') =>
  (await observe(`SELECT id FROM ${SCHEMA}.${table} ORDER BY id`)).map((row) => row['id']);

describe.skipIf(!up)('a tab session through the routes', () => {
  it('runs writes in one transaction that another session cannot see until COMMIT', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    expect(await app.caller.providerTabs.sessionBegin({ tabId: tab.id })).toMatchObject({
      state: 'open',
      busy: false
    });
    const first = await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (1), (2)`);
    expect(first.result).toMatchObject({
      status: 'success',
      writeOutcome: 'pending',
      affectedRows: '2'
    });
    await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (3)`);
    expect(await ids()).toEqual([]);
    const own = await runText(tab, `SELECT count(*)::int AS n FROM ${SCHEMA}.items`);
    expect(own.result.payload?.kind === 'tabular' && own.result.payload.rows).toEqual([['3']]);
    const committed = await app.caller.providerTabs.sessionCommit({ tabId: tab.id });
    expect(committed).toEqual({ outcome: 'committed', affectedRows: '3' });
    expect(await ids()).toEqual([1, 2, 3]);
    expect(await app.caller.providerTabs.sessionState({ tabId: tab.id })).toEqual({
      state: 'none',
      ended: 'committed'
    });
  });

  it('a rollback keeps nothing, and the next Run commits on its own again', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    await app.caller.providerTabs.sessionBegin({ tabId: tab.id });
    await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (4)`);
    await app.caller.providerTabs.sessionRollback({ tabId: tab.id });
    expect(await ids()).toEqual([]);
    const alone = await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (5)`);
    expect(alone.result.writeOutcome).toBe('committed');
    expect(await ids()).toEqual([5]);
  });

  it('a failed statement rolls back to its savepoint, and the transaction stays open', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    await app.caller.providerTabs.sessionBegin({ tabId: tab.id });
    await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (6)`);
    const failed = await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (6)`);
    expect(failed.result).toMatchObject({ status: 'error', writeOutcome: 'rolled-back' });
    await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (7)`);
    expect(await app.caller.providerTabs.sessionCommit({ tabId: tab.id })).toMatchObject({
      outcome: 'committed'
    });
    expect(await ids()).toEqual([6, 7]);
  });

  it('a SET lasts in the transaction; Run script is refused while it is open', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    await app.caller.providerTabs.sessionBegin({ tabId: tab.id });
    await runText(tab, "SET work_mem = '11MB'");
    const shown = await runText(tab, 'SHOW work_mem');
    expect(shown.result.payload?.kind === 'tabular' && shown.result.payload.rows).toEqual([
      ['11MB']
    ]);
    const fresh = await current(tab);
    const error = (await rejection(
      app.caller.providerTabs.executeScript({
        tabId: tab.id,
        expectedRequestRevision: fresh.requestRevision,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0,
        operationId: nextId()
      })
    )) as TrpcError;
    expect(error.code).toBe('BAD_REQUEST');
  });

  it('in Manual commit a read runs alone, and the first write opens the transaction', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    const manual = { manualCommit: true };
    const read = await runText(tab, `SELECT count(*)::int AS n FROM ${SCHEMA}.items`, manual);
    expect(read.result.status).toBe('success');
    expect(await app.caller.providerTabs.sessionState({ tabId: tab.id })).toEqual({
      state: 'none'
    });
    const write = await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (8), (9)`, manual);
    expect(write.result).toMatchObject({ writeOutcome: 'pending', affectedRows: '2' });
    expect(await app.caller.providerTabs.sessionState({ tabId: tab.id })).toMatchObject({
      state: 'open',
      wrote: true,
      affectedRows: '2'
    });
    expect(await ids()).toEqual([]);
    await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (10)`, manual);
    expect(await app.caller.providerTabs.sessionCommit({ tabId: tab.id })).toEqual({
      outcome: 'committed',
      affectedRows: '3'
    });
    expect(await ids()).toEqual([8, 9, 10]);
  });

  it('a window of the open transaction reads its own uncommitted rows, and the transaction goes on', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    const manual = { manualCommit: true };
    await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (1), (2), (3), (4), (5)`, manual);
    const window = await runText(tab, `SELECT id FROM ${SCHEMA}.items ORDER BY id`, {
      ...manual,
      rowOffset: 2,
      resultLimit: 2
    });
    // The window names the statement's command, not FETCH (review of paging steps 7 to 15).
    expect(window.result).toMatchObject({
      status: 'success',
      rowOffset: 2,
      inTransaction: true,
      command: 'SELECT'
    });
    expect(tabularOf(window.result as SqlResult)?.rows).toEqual([['3'], ['4']]);
    // The savepoint's rollback kept the insert, and the transaction is still open.
    expect(await app.caller.providerTabs.sessionState({ tabId: tab.id })).toMatchObject({
      state: 'open',
      wrote: true
    });
    const after = await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (6)`, manual);
    expect(after.result).toMatchObject({ writeOutcome: 'pending' });
    expect(await ids()).toEqual([]);
    expect(await app.caller.providerTabs.sessionCommit({ tabId: tab.id })).toMatchObject({
      outcome: 'committed'
    });
    expect(await ids()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('a window of SHOW in the open transaction is refused, and the transaction goes on', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    const manual = { manualCommit: true };
    await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (1)`, manual);
    const show = (await rejection(
      runText(tab, 'SHOW ALL', { ...manual, rowOffset: 5, resultLimit: 5 })
    )) as Error;
    expect(show.message).toBe(SHOW_SESSION_PAGE_TEXT);
    expect(await app.caller.providerTabs.sessionState({ tabId: tab.id })).toMatchObject({
      state: 'open',
      wrote: true
    });
    // Its first window still reads.
    const first = await runText(tab, 'SHOW ALL', { ...manual, resultLimit: 5 });
    expect(tabularOf(first.result as SqlResult)?.rows).toHaveLength(5);
    await app.caller.providerTabs.sessionRollback({ tabId: tab.id });
  });

  it('the route refuses a window of a write before Manual commit opens, and of an Explain', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    const manual = { manualCommit: true };
    const write = (await rejection(
      runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (1)`, { ...manual, rowOffset: 5 })
    )) as Error;
    expect(write.message).toBe(ONLY_READS_PAGE_TEXT);
    // Nothing opened the transaction, and nothing was written.
    expect(await app.caller.providerTabs.sessionState({ tabId: tab.id })).toEqual({
      state: 'none'
    });
    expect(await ids()).toEqual([]);
    const typed = (await rejection(
      runText(tab, `EXPLAIN SELECT id FROM ${SCHEMA}.items`, { rowOffset: 5 })
    )) as Error;
    expect(typed.message).toBe(EXPLAIN_NO_PAGE_TEXT);
    const current = await app.caller.tab.get({ id: tab.id });
    const flagged = (await rejection(
      app.caller.providerTabs.execute({
        tabId: tab.id,
        expectedRequestRevision: (current as unknown as ProviderQueryTab).requestRevision,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0,
        operationId: nextId(),
        explain: true,
        rowOffset: 5
      })
    )) as Error;
    expect(flagged.message).toBe(EXPLAIN_NO_PAGE_TEXT);
    // A script takes no window: the strict input refuses the field.
    await rejection(
      app.caller.providerTabs.executeScript({
        tabId: tab.id,
        expectedRequestRevision: (current as unknown as ProviderQueryTab).requestRevision,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0,
        operationId: nextId(),
        rowOffset: 5
      } as never)
    );
  });

  it('Count rows counts the statement at the result place, and the tab keeps its result', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    const read = await runText(tab, `SELECT g FROM generate_series(1, 2500) g ORDER BY g; -- all`);
    const saved = await current(tab);
    const counted = await app.caller.providerTabs.countRows({
      tabId: tab.id,
      expectedRequestRevision: saved.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      operationId: nextId()
    });
    expect(counted.count).toBe('2500');
    // The tab still shows its read, not the count.
    expect(((await current(tab)) as unknown as { result?: SqlResult }).result?.operationId).toBe(
      read.operationId
    );
    // A write or a SHOW is not counted.
    await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (1)`).catch(() => undefined);
    const show = await runText(tab, 'SHOW search_path');
    expect(show.status).toBe('success');
    const refused = (await rejection(
      app.caller.providerTabs.countRows({
        tabId: tab.id,
        expectedRequestRevision: (await current(tab)).requestRevision,
        selectionStart: 0,
        selectionEnd: 0,
        operationId: nextId()
      })
    )) as Error;
    expect(refused.message).toBe(NOT_COUNTABLE_TEXT);
  });

  it('in Manual commit a SET opens the transaction and lasts in it', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    await runText(tab, "SET work_mem = '12MB'", { manualCommit: true });
    expect(await app.caller.providerTabs.sessionState({ tabId: tab.id })).toMatchObject({
      state: 'open',
      wrote: false
    });
    const shown = await runText(tab, 'SHOW work_mem');
    expect(shown.result.payload?.kind === 'tabular' && shown.result.payload.rows).toEqual([
      ['12MB']
    ]);
  });

  it('Run all in Manual commit opens the transaction, and nothing is saved before Commit', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    const ran = await runAllManual(
      tab,
      `INSERT INTO ${SCHEMA}.items VALUES (11); INSERT INTO ${SCHEMA}.items VALUES (12)`
    );
    expect(stepsOf(ran)).toEqual(['success', 'success']);
    expect(await app.caller.providerTabs.sessionState({ tabId: tab.id })).toMatchObject({
      state: 'open',
      wrote: true,
      affectedRows: '2'
    });
    expect(await ids()).toEqual([]);
    expect(await app.caller.providerTabs.sessionCommit({ tabId: tab.id })).toEqual({
      outcome: 'committed',
      affectedRows: '2'
    });
    expect(await ids()).toEqual([11, 12]);
  });

  it('Run all in the open transaction stops at its first error and keeps the transaction', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (13)`, { manualCommit: true });
    const ran = await runAllManual(
      tab,
      `INSERT INTO ${SCHEMA}.items VALUES (14); INSERT INTO ${SCHEMA}.items VALUES (13); INSERT INTO ${SCHEMA}.items VALUES (15)`
    );
    expect(stepsOf(ran)).toEqual(['success', 'error', 'skipped']);
    expect(await app.caller.providerTabs.sessionState({ tabId: tab.id })).toMatchObject({
      state: 'open'
    });
    expect(await ids()).toEqual([]);
    await app.caller.providerTabs.sessionRollback({ tabId: tab.id });
    expect(await ids()).toEqual([]);
  });

  it('a SET of Run all lasts in the transaction', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (16)`, { manualCommit: true });
    await runAllManual(tab, "SET work_mem = '13MB'; SELECT 1");
    const shown = await runText(tab, 'SHOW work_mem');
    expect(shown.result.payload?.kind === 'tabular' && shown.result.payload.rows).toEqual([
      ['13MB']
    ]);
  });

  it('a deferred constraint refuses the COMMIT, and nothing stays', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    await app.caller.providerTabs.sessionBegin({ tabId: tab.id });
    await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (8)`);
    await runText(tab, `INSERT INTO ${SCHEMA}.children VALUES (1, 99)`);
    const answer = await app.caller.providerTabs.sessionCommit({ tabId: tab.id });
    expect(answer.outcome).toBe('rolled-back');
    expect(await ids()).toEqual([]);
    expect(await ids('children')).toEqual([]);
  });

  it('a lost COMMIT reply is unknown, and the server committed', async () => {
    const proxy = await startCommitDropProxy({
      host: fixtureHost(),
      port: FIXTURE_SERVERS.pg18.port
    });
    try {
      const tab = await draft(await profile({ port: proxy.port }), 'SELECT 1');
      await app.caller.providerTabs.sessionBegin({ tabId: tab.id });
      await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (9)`);
      const answer = await app.caller.providerTabs.sessionCommit({ tabId: tab.id });
      expect(proxy.dropped()).toBe(true);
      expect(answer).toMatchObject({
        outcome: 'unknown',
        error: { code: 'WRITE_OUTCOME_UNKNOWN' }
      });
      expect(await ids()).toEqual([9]);
    } finally {
      await proxy.close();
    }
  });

  it('a read that writes through a function rolls back to its savepoint', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    await app.caller.providerTabs.sessionBegin({ tabId: tab.id });
    const answer = await runText(tab, `SELECT ${SCHEMA}.bump()`);
    expect(answer.result).toMatchObject({ status: 'error', error: { code: 'READ_WROTE' } });
    expect(answer.result.inTransaction).toBe(true);
    await app.caller.providerTabs.sessionCommit({ tabId: tab.id });
    expect(await ids()).toEqual([]);
  });

  it('a read that truncates through a function is refused, and the transaction goes on', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (21)`, { manualCommit: true });
    await app.caller.providerTabs.sessionCommit({ tabId: tab.id });
    await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (22)`, { manualCommit: true });
    const wiped = await runText(tab, `SELECT ${SCHEMA}.wipe()`);
    expect(wiped.result).toMatchObject({ status: 'error', error: { code: 'READ_WROTE' } });
    // The read-only mode ended with the read: a write after it runs in the transaction.
    const after = await runText(tab, `INSERT INTO ${SCHEMA}.items VALUES (23)`);
    expect(after.result).toMatchObject({ status: 'success', writeOutcome: 'pending' });
    await app.caller.providerTabs.sessionCommit({ tabId: tab.id });
    expect(await ids()).toEqual([21, 22, 23]);
  });

  it('a change of database waits until the transaction ends', async () => {
    const tab = await draft(await profile(), 'SELECT 1');
    await app.caller.providerTabs.sessionBegin({ tabId: tab.id });
    const fresh = await current(tab);
    const error = (await rejection(
      app.caller.providerTabs.updateRequest({
        tabId: tab.id,
        expectedRequestRevision: fresh.requestRevision,
        request: { ...fresh.request, database: 'postgres' }
      })
    )) as TrpcError;
    expect(error.code).toBe('CONFLICT');
    await app.caller.providerTabs.sessionRollback({ tabId: tab.id });
  });
});
