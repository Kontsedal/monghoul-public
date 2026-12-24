import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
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

/**
 * A script through `providerTabs.executeScript`: every statement runs in order on one connection,
 * each as a run of its own with its own log row and receipt, and the tab gets one summary. A
 * statement Monghoul refuses refuses the script before anything runs; the script stops at an error
 * unless asked to go on; a Stop and a time limit end it; a write that needs a review runs only with
 * the script's own token. The admin role makes the schema `ud124_script`; the writer role runs
 * every case.
 */

const up = await postgresFixtureUp();
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;
const nextId = () => `op-script-${RUN}-${++operations}`;
const WRITER = FIXTURE_ROLES.writer;
const SCHEMA = 'ud124_script';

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
CREATE TABLE ${SCHEMA}.items (id integer PRIMARY KEY, v integer NOT NULL);
GRANT USAGE, CREATE ON SCHEMA ${SCHEMA} TO ${WRITER.user};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${SCHEMA} TO ${WRITER.user};
CREATE PROCEDURE ${SCHEMA}.commits() LANGUAGE plpgsql AS $p$
BEGIN
  INSERT INTO ${SCHEMA}.items VALUES (9, 9);
  COMMIT;
END $p$;
GRANT EXECUTE ON PROCEDURE ${SCHEMA}.commits() TO ${WRITER.user};
`);
});

afterAll(async () => {
  if (!up) return;
  await observe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-script-${Math.random().toString(36).slice(2, 8)}`);
  if (up) await observe(`DELETE FROM ${SCHEMA}.items`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string };

async function profile(
  options: {
    accessMode?: 'read-only' | 'read-write';
    writeProtection?: boolean;
    timeoutMs?: number;
  } = {}
): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `script-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: options.writeProtection ? { enabled: true } : null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS.pg18.port,
        database: FIXTURE_DATABASE,
        username: WRITER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: options.timeoutMs ?? 30_000,
        resultCap: 1000,
        accessMode: options.accessMode ?? 'read-write'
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

function script(
  tab: ProviderQueryTab,
  options: { operationId?: string; token?: string; onError?: 'stop' | 'continue' } = {}
): Promise<ProviderRunAnswer> {
  return app.caller.providerTabs.executeScript({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId: options.operationId ?? nextId(),
    ...(options.token ? { writeReviewToken: options.token } : {}),
    ...(options.onError ? { onError: options.onError } : {})
  });
}

function prepareScriptReview(tab: ProviderQueryTab) {
  return app.caller.providerTabs.prepareScriptReview({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0
  });
}

async function tabResult(tabId: string): Promise<SqlResult | undefined> {
  const tab = await app.caller.tab.get({ id: tabId });
  if (tab?.type !== 'provider-query') throw new Error('not a provider tab');
  const result = tab.result;
  if (result && 'unavailable' in result) throw new Error(`unavailable: ${result.unavailable}`);
  return result;
}

const ids = async () =>
  (await observe(`SELECT id FROM ${SCHEMA}.items ORDER BY id`)).map((row) => row['id']);

const statuses = (result: SqlResult) => result.script?.steps.map((step) => step.status);

/** The log rows a script's statements own. */
/** The statement runs under the script; the open of its connection is a child too. */
function childRows(operationId: string) {
  return app.sqlite
    .query(
      "SELECT operation_id, status FROM operation_logs WHERE parent_operation_id = ? AND category <> 'connection' ORDER BY started_at"
    )
    .all(operationId) as { operation_id: string; status: string }[];
}

/** Waits until a statement of `text` runs on the server. */
async function untilActive(text: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    const rows = await observe(
      `SELECT 1 FROM pg_stat_activity WHERE state = 'active' AND query LIKE '${text}%'`
    );
    if (rows.length > 0) return;
    await Bun.sleep(25);
  }
  throw new Error(`${text} never became active`);
}

describe.skipIf(!up)('a script through Run script', () => {
  it('runs every statement in order, keeps each grid, and the tab gets the summary', async () => {
    const tab = await draft(await profile(), 'SELECT 1 AS a;\nSELECT 2 AS b, 3 AS c;\n');
    const operationId = nextId();
    const answer = await script(tab, { operationId });
    expect(answer.status).toBe('success');
    expect(answer.statement).toEqual({
      sourceStartUtf16: 0,
      sourceEndUtf16: 'SELECT 1 AS a;\nSELECT 2 AS b, 3 AS c'.length,
      prefixUtf16: 0
    });
    const result = answer.result;
    expect(statuses(result)).toEqual(['success', 'success']);
    expect(
      result.script?.results.map((one) => one.payload?.kind === 'tabular' && one.payload.rows)
    ).toEqual([[['1']], [['2', '3']]]);
    expect(result.payload?.kind === 'tabular' && result.payload.rows.map((row) => row[1])).toEqual([
      'SELECT',
      'SELECT'
    ]);
    expect(await tabResult(tab.id)).toEqual(result);
    // Each statement is a run of its own under the script's operation.
    const rows = childRows(operationId);
    expect(rows.map((row) => row.status)).toEqual(['success', 'success']);
    expect(new Set(rows.map((row) => row.operation_id)).size).toBe(2);
  });

  it('runs every statement on one connection', async () => {
    const tab = await draft(
      await profile(),
      'SELECT pg_catalog.pg_backend_pid();\nSELECT 1;\nSELECT pg_catalog.pg_backend_pid();'
    );
    const answer = await script(tab);
    const [first, , last] = answer.result.script?.results ?? [];
    const pid = (one: SqlResult | undefined) =>
      one?.payload?.kind === 'tabular' ? one.payload.rows[0]?.[0] : undefined;
    expect(pid(first)).toBeDefined();
    expect(pid(last)).toBe(pid(first));
  });

  it('commits each write with its own receipt, stops at an error and skips the rest', async () => {
    const tab = await draft(
      await profile(),
      'INSERT INTO items VALUES (1, 1);\nSELECT 1 / 0;\nINSERT INTO items VALUES (2, 2);'
    );
    const operationId = nextId();
    const answer = await script(tab, { operationId });
    expect(answer.status).toBe('error');
    expect(statuses(answer.result)).toEqual(['success', 'error', 'skipped']);
    expect(answer.result.error?.message).toMatch(/^Statement 2 of the script: division by zero/);
    expect(answer.result.script?.steps[0]).toMatchObject({
      writeOutcome: 'committed',
      affectedRows: '1'
    });
    expect(await ids()).toEqual([1]);
    const [write] = childRows(operationId);
    expect(app.runtime.writeReceipts.get(write!.operation_id)?.phase).toBe('committed');
  });

  it('goes on after an error when asked', async () => {
    const tab = await draft(
      await profile(),
      'INSERT INTO items VALUES (1, 1);\nINSERT INTO items VALUES (1, 1);\nINSERT INTO items VALUES (2, 2);'
    );
    const answer = await script(tab, { onError: 'continue' });
    expect(statuses(answer.result)).toEqual(['success', 'error', 'success']);
    expect(answer.result.script?.steps[1]?.error?.code).toBeDefined();
    expect(await ids()).toEqual([1, 2]);
  });

  it('a Stop ends the running statement and skips the rest', async () => {
    const tab = await draft(await profile(), 'SELECT 1;\nSELECT pg_sleep(29);\nSELECT 3;');
    const operationId = nextId();
    const running = script(tab, { operationId });
    await untilActive('SELECT pg_sleep(29)');
    expect(await app.caller.tab.stopOperation({ operationId })).toEqual({ stopped: true });
    const answer = await running;
    expect(answer.status).toBe('cancelled');
    expect(statuses(answer.result)).toEqual(['success', 'cancelled', 'skipped']);
    expect(childRows(operationId).map((row) => row.status)).toEqual(['success', 'cancelled']);
    // The stopped summary is a valid result: the tab reads it back with its steps and grid.
    expect(answer.result.cancellation).toMatchObject({ reason: 'user' });
    const stored = await tabResult(tab.id);
    expect(stored?.status).toBe('cancelled');
    expect(statuses(stored!)).toEqual(['success', 'cancelled', 'skipped']);
    expect(stored?.script?.results).toHaveLength(1);
  });

  it("a statement's set_config does not reach the next statement", async () => {
    const tab = await draft(
      await profile(),
      "INSERT INTO items VALUES (100, 100) RETURNING pg_catalog.set_config('work_mem', '64MB', false);\nSHOW work_mem;"
    );
    const answer = await script(tab);
    expect(statuses(answer.result)).toEqual(['success', 'success']);
    const [, shown] = answer.result.script?.results ?? [];
    const value = shown?.payload?.kind === 'tabular' ? shown.payload.rows[0]?.[0] : undefined;
    expect(value).toBeDefined();
    expect(value).not.toBe('64MB');
  });

  it("a statement's time limit ends it, and the script stops there", async () => {
    const tab = await draft(await profile({ timeoutMs: 1000 }), 'SELECT pg_sleep(5);\nSELECT 2;');
    const answer = await script(tab);
    expect(statuses(answer.result)).toEqual(['error', 'skipped']);
    expect(answer.result.script?.steps[0]?.error?.code).toBe('QUERY_TIMEOUT');
  });

  it('a refused statement refuses the script, and nothing runs', async () => {
    const tab = await draft(await profile(), 'INSERT INTO items VALUES (1, 1);\nCHECKPOINT;');
    const error = (await rejection(script(tab))) as TrpcError;
    expect(error.code).toBe('BAD_REQUEST');
    expect(error.message).toMatch(/^Statement 2 of the script: /);
    expect(await ids()).toEqual([]);
  });

  it('a read-only profile refuses a script that writes before any statement runs', async () => {
    const tab = await draft(
      await profile({ accessMode: 'read-only' }),
      'SELECT 1;\nINSERT INTO items VALUES (1, 1);'
    );
    const answer = await script(tab);
    expect(answer.status).toBe('rejected');
    expect(answer.result.error?.code).toBe('WRITE_DISABLED');
    expect(answer.result.script).toBeUndefined();
    expect(await ids()).toEqual([]);
  });

  it("a destructive write runs only with the script's own token, which a Run cannot use", async () => {
    await observe(`INSERT INTO ${SCHEMA}.items VALUES (1, 1), (2, 2)`);
    const tab = await draft(await profile(), 'SELECT 1;\nDELETE FROM items;');
    expect(((await rejection(script(tab))) as TrpcError).code).toBe('BAD_REQUEST');
    expect(await ids()).toEqual([1, 2]);
    const review = await prepareScriptReview(tab);
    expect(review).toMatchObject({
      text: 'SELECT 1;\nDELETE FROM items',
      command: 'SCRIPT',
      statementClass: 'dml',
      script: { statements: 2, writes: 1 }
    });
    expect(review.reasons.length).toBeGreaterThan(0);
    // On the same tab, the token of a Run of the DELETE never reviews the script, and the
    // script's token never reviews that Run. Each token is spent by its first use.
    const atDelete = {
      tabId: tab.id,
      expectedRequestRevision: tab.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 'SELECT 1;\nDEL'.length
    };
    const runReview = await app.caller.providerTabs.prepareWriteReview(atDelete);
    expect(((await rejection(script(tab, { token: runReview.token }))) as TrpcError).code).toBe(
      'BAD_REQUEST'
    );
    const run = app.caller.providerTabs.execute({
      ...atDelete,
      operationId: nextId(),
      writeReviewToken: review.token
    });
    expect(((await rejection(run)) as TrpcError).code).toBe('BAD_REQUEST');
    expect(await ids()).toEqual([1, 2]);
    const answer = await script(tab, { token: (await prepareScriptReview(tab)).token });
    expect(statuses(answer.result)).toEqual(['success', 'success']);
    expect(await ids()).toEqual([]);
  });

  it('a protected profile asks one review for a script with a write, and none for a read', async () => {
    const id = await profile({ writeProtection: true });
    const reads = await draft(id, 'SELECT 1;\nSELECT 2;');
    expect((await script(reads)).status).toBe('success');
    expect(((await rejection(prepareScriptReview(reads))) as TrpcError).code).toBe('BAD_REQUEST');
    const writes = await draft(
      id,
      'INSERT INTO items VALUES (1, 1);\nINSERT INTO items VALUES (2, 2);'
    );
    expect(((await rejection(script(writes))) as TrpcError).code).toBe('BAD_REQUEST');
    const review = await prepareScriptReview(writes);
    expect(review.writeProtected).toBe(true);
    expect((await script(writes, { token: review.token })).status).toBe('success');
    expect(await ids()).toEqual([1, 2]);
  });

  it("a script's SET lasts to its end, and its RESET ends it", async () => {
    const tab = await draft(
      await profile(),
      "SET work_mem = '7MB';\nSELECT 1;\nSHOW work_mem;\nRESET work_mem;\nSHOW work_mem;"
    );
    const answer = await script(tab);
    expect(statuses(answer.result)).toEqual([
      'success',
      'success',
      'success',
      'success',
      'success'
    ]);
    const shown = (answer.result.script?.results ?? []).map((one) =>
      one.payload?.kind === 'tabular' ? one.payload.rows[0]?.[0] : undefined
    );
    expect(shown[1]).toBe('7MB');
    expect(shown[2]).not.toBe('7MB');
    // The next script starts with the server's default again.
    const next = await script(await draft(await profile(), 'SELECT 1;\nSHOW work_mem;'));
    const [, after] = next.result.script?.results ?? [];
    expect(after?.payload?.kind === 'tabular' && after.payload.rows[0]?.[0]).not.toBe('7MB');
  });

  it('a single Run refuses SET: each Run has its own session', async () => {
    const tab = await draft(await profile(), "SET work_mem = '7MB'");
    const error = (await rejection(
      app.caller.providerTabs.execute({
        tabId: tab.id,
        expectedRequestRevision: tab.requestRevision,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0,
        operationId: nextId()
      })
    )) as TrpcError;
    expect(error).toMatchObject({
      code: 'BAD_REQUEST',
      message: expect.stringMatching(/^SET lasts only for Run all or a Manual-commit transaction/)
    });
  });

  it('DO always asks a review, then runs as a write', async () => {
    const tab = await draft(
      await profile(),
      'SELECT 1;\nDO $$ BEGIN INSERT INTO ud124_script.items VALUES (5, 5); END $$;'
    );
    expect(((await rejection(script(tab))) as TrpcError).code).toBe('BAD_REQUEST');
    const review = await prepareScriptReview(tab);
    expect(review.reasons).toContain('opaque-code');
    const answer = await script(tab, { token: review.token });
    expect(statuses(answer.result)).toEqual(['success', 'success']);
    expect(answer.result.script?.steps[1]).toMatchObject({
      command: 'DO',
      writeOutcome: 'committed'
    });
    expect(await ids()).toEqual([5]);
  });

  it('a procedure that COMMITs fails inside the run, and nothing of it stays', async () => {
    const tab = await draft(await profile(), 'CALL ud124_script.commits();');
    const review = await prepareScriptReview(tab);
    const answer = await script(tab, { token: review.token });
    expect(statuses(answer.result)).toEqual(['error']);
    expect(answer.result.error?.message).toMatch(/invalid transaction termination/);
    expect(await ids()).toEqual([]);
  });
});
