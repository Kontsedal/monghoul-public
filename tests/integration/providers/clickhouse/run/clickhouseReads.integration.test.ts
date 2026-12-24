import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseConfig } from '@shared/providers/clickhouse/clickhouseConfig';
import {
  CLICKHOUSE_EXPLAIN_PREFIX,
  type ClickhousePlanNode,
  clickhousePlanNodes,
  granulesOf,
  readClickhousePlan
} from '@shared/providers/clickhouse/clickhousePlan';
import { keyNotUsedOf } from '@shared/providers/plan/planFindings.clickhouse';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import { constrainedValuesNotice } from '@sidecar/providers/clickhouse/run/clickhouseReads';
import { CLIENT_SKIP_TEXT } from '@sidecar/providers/clickhouse/run/clickhouseReadWindow';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  type ChFixtureUser,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * ClickHouse reads through `providerTabs.execute` on both fixture servers: the cap and the
 * look-ahead row with the request ended on the server, Load more's larger limit, a syntax error's
 * number and position, the time limit, a user with `readonly = 1`, and a write refused before any
 * request. Only the settings constraint case makes objects on the fixture: one settings profile
 * and one user, which it drops. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;
const nextId = () => `ch-read-${RUN}-${++operations}`;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-reads-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(
  server: ChFixtureServer,
  options: {
    user?: ChFixtureUser;
    login?: { user: string; password: string };
    config?: Partial<ClickhouseConfig>;
  } = {}
): Promise<string> {
  const user = options.login ?? CH_FIXTURE_USERS[options.user ?? 'reader'];
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'clickhouse',
      name: `ch-reads-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host,
        port: CH_SERVERS[server].port,
        database: CH_FIXTURE_DATABASE,
        username: user.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only',
        ...options.config
      },
      secrets: {
        password: { action: 'set', value: user.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

async function draft(connectionId: string, text: string): Promise<ProviderQueryTab> {
  return app.caller.providerTabs.create({
    connectionId,
    request: {
      version: 1,
      providerId: 'clickhouse',
      kind: 'sql',
      database: CH_FIXTURE_DATABASE,
      schema: null,
      text,
      parameters: []
    }
  });
}

function execute(
  tab: ProviderQueryTab,
  over: Partial<Parameters<TestApp['caller']['providerTabs']['execute']>[0]> = {}
): Promise<ProviderRunAnswer> {
  return app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId: nextId(),
    ...over
  });
}

const resultOf = (answer: ProviderRunAnswer): SqlResult => answer.result as SqlResult;

/** The queries of `queryId` still running on the server, read as the admin user. */
async function running(server: ChFixtureServer, queryId: string): Promise<number> {
  const admin = CH_FIXTURE_USERS.admin;
  const response = await fetch(`http://${host}:${CH_SERVERS[server].port}/?param_id=${queryId}`, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
    body: 'SELECT count() FROM system.processes WHERE query_id = {id:String}'
  });
  return Number((await response.text()).trim());
}

async function untilGone(server: ChFixtureServer, queryId: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if ((await running(server, queryId)) === 0) return;
    await Bun.sleep(50);
  }
  throw new Error(`the query ${queryId} still runs on the server`);
}

async function untilRunning(server: ChFixtureServer, queryId: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if ((await running(server, queryId)) > 0) return;
    await Bun.sleep(25);
  }
  throw new Error(`the query ${queryId} never ran on the server`);
}

/** Runs one statement as the admin user; a refused one throws its text. */
async function asAdmin(server: ChFixtureServer, query: string): Promise<string> {
  const admin = CH_FIXTURE_USERS.admin;
  const response = await fetch(`http://${host}:${CH_SERVERS[server].port}/`, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
    body: query
  });
  const text = await response.text();
  if (!response.ok) throw new Error(text);
  return text;
}

/** Ends a query the test left on the server, as the admin user (a readonly = 1 user cannot). */
async function adminKill(server: ChFixtureServer, queryId: string): Promise<void> {
  const admin = CH_FIXTURE_USERS.admin;
  await fetch(`http://${host}:${CH_SERVERS[server].port}/?param_id=${queryId}`, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
    body: 'KILL QUERY WHERE query_id = {id:String} SYNC'
  }).then((response) => response.text());
}

/** A read that runs for minutes and sends no row until it ends. */
const SLOW = 'SELECT count() FROM numbers(100000000000) WHERE sipHash64(number) = 0';

for (const server of CH_SERVER_NAMES) {
  describe.skipIf(!up)(`Stop and the permits on ${server}`, () => {
    it('Stop sends a KILL by the query ID and the server ends the read', async () => {
      const tab = await draft(await profile(server), SLOW);
      const operationId = nextId();
      const answer = execute(tab, { operationId });
      await untilRunning(server, operationId);
      expect(await app.caller.tab.stopOperation({ operationId })).toEqual({ stopped: true });
      const result = resultOf(await answer);
      expect(result).toMatchObject({
        status: 'cancelled',
        cancellation: { reason: 'user', confirmation: 'server-confirmed' }
      });
      await untilGone(server, operationId);
    });

    it('a user with no KILL right gets a cancelled run whose request ended', async () => {
      const tab = await draft(await profile(server, { user: 'readonly' }), SLOW);
      const operationId = nextId();
      try {
        const answer = execute(tab, { operationId });
        await untilRunning(server, operationId);
        const started = Date.now();
        await app.caller.operations.cancelTask({ operationId });
        const result = resultOf(await answer);
        expect(result.cancellation).toEqual({
          reason: 'user',
          confirmation: 'client-disconnected'
        });
        expect(Date.now() - started).toBeLessThan(5_000);
      } finally {
        await adminKill(server, operationId);
      }
    });

    it('a fifth run waits for a permit, and its Stop sends nothing', async () => {
      const connectionId = await profile(server);
      const busy = Array.from({ length: 4 }, () => nextId());
      const runs = [];
      for (const operationId of busy) {
        runs.push(execute(await draft(connectionId, SLOW), { operationId }));
        await untilRunning(server, operationId);
      }
      const fifth = nextId();
      const waiting = execute(await draft(connectionId, 'SELECT 1'), { operationId: fifth });
      await Bun.sleep(300);
      expect(await running(server, fifth)).toBe(0);
      await app.caller.tab.stopOperation({ operationId: fifth });
      expect(resultOf(await waiting).cancellation).toEqual({
        reason: 'user',
        confirmation: 'not-dispatched'
      });
      for (const operationId of busy) await app.caller.tab.stopOperation({ operationId });
      for (const run of runs) expect(resultOf(await run).status).toBe('cancelled');
      for (const operationId of busy) await untilGone(server, operationId);
    });
  });

  describe.skipIf(!up)(`Explain on ${server}`, () => {
    const explain = async (text: string) => {
      const answer = await execute(await draft(await profile(server), text), { explain: true });
      const result = resultOf(answer);
      expect(result.status).toBe('success');
      const plan = readClickhousePlan(result);
      if (!plan) throw new Error(`no plan: ${JSON.stringify(result.error)}`);
      return { answer, result, plan };
    };
    const readOf = (plan: ClickhousePlanNode) =>
      clickhousePlanNodes(plan).find((node) => node.nodeType === 'ReadFromMergeTree')!;

    it('plans a key-pruned read with its estimate, and answers the prefix length', async () => {
      const { answer, result, plan } = await explain(
        "SELECT * FROM events WHERE kind = 'click' AND user_id = 5"
      );
      expect(answer.statement.prefixUtf16).toBe(CLICKHOUSE_EXPLAIN_PREFIX.length);
      const read = readOf(plan);
      expect(read.description).toBe(`${CH_FIXTURE_DATABASE}.events`);
      expect(read.indexes.map((index) => index.type)).toContain('MinMax');
      expect(granulesOf(read)!.selected).toBeLessThan(granulesOf(read)!.initial);
      expect(keyNotUsedOf(read)).toBeUndefined();
      expect(Number(result.estimate?.rows)).toBeGreaterThan(0);
    });

    it('refuses Explain of SHOW before any request', async () => {
      const refused = await rejection<{ cause?: { reason?: string } }>(
        execute(await draft(await profile(server), 'SHOW TABLES'), { explain: true })
      );
      expect(refused.cause?.reason).toBe('explain-not-available');
    });
  });

  describe.skipIf(!up)(`ClickHouse reads on ${server}`, () => {
    it('stops an endless read at the cap plus one row and ends it on the server', async () => {
      const tab = await draft(
        await profile(server),
        'SELECT number, toString(number) AS s FROM numbers(1000000000000)'
      );
      const operationId = nextId();
      const answer = await execute(tab, { operationId, resultLimit: 5 });
      expect(resultOf(answer).error).toBeUndefined();
      expect(answer.status).toBe('success');
      const result = resultOf(answer);
      expect(tabularOf(result)?.rows).toEqual([0, 1, 2, 3, 4].map((n) => [String(n), String(n)]));
      expect(tabularOf(result)?.columns.map((c) => [c.name, c.typeName, c.category])).toEqual([
        ['number', 'UInt64', 'integer'],
        ['s', 'String', 'text']
      ]);
      expect(tabularOf(result)?.completeness).toMatchObject({
        reason: 'row-limit',
        rerunRequired: true
      });
      await untilGone(server, operationId);
      // Load more is a rerun with a larger limit.
      const more = await execute(tab, { resultLimit: 20 });
      expect(tabularOf(resultOf(more))?.rows).toHaveLength(20);
    });

    it('answers a complete read with the server stats, and the tab keeps it', async () => {
      const tab = await draft(await profile(server), 'SELECT count() AS c FROM numbers(1000)');
      const answer = await execute(tab);
      const result = resultOf(answer);
      expect(tabularOf(result)?.rows).toEqual([['1000']]);
      expect(tabularOf(result)?.completeness.reason).toBe('complete');
      expect(result.serverStats?.readRows).toBe('1000');
      const stored = await app.caller.tab.get({ id: tab.id });
      if (stored?.type !== 'provider-query') throw new Error('no draft');
      expect((stored.result as SqlResult | undefined)?.operationId).toBe(answer.operationId);
    });

    it("gives a syntax error the server's number and its place in the text", async () => {
      // `FROMM` is an alias of the string, so the server fails at `t`, after a two-byte letter.
      const text = "SELECT 'é' FROMM t";
      const tab = await draft(await profile(server), text);
      const answer = await execute(tab);
      expect(answer.status).toBe('error');
      const { error } = resultOf(answer);
      expect(error).toMatchObject({
        code: 'QUERY_SYNTAX',
        serverCode: 62,
        serverCodeName: 'SYNTAX_ERROR'
      });
      expect(error?.message).toContain('Syntax error');
      expect(error!.position).toBe(text.length - 1);
    });

    it('ends a slow read at the time limit with QUERY_TIMEOUT', async () => {
      const tab = await draft(
        await profile(server, { config: { queryTimeoutMs: 1000 } }),
        'SELECT sum(number) FROM numbers(100000000000)'
      );
      const started = Date.now();
      const answer = await execute(tab);
      expect(answer.status).toBe('error');
      expect(resultOf(answer).error).toMatchObject({ code: 'QUERY_TIMEOUT', retryable: true });
      expect(Date.now() - started).toBeLessThan(10_000);
    });

    it('runs a read for a user with readonly = 1, who may set no setting', async () => {
      const tab = await draft(
        await profile(server, { user: 'readonly' }),
        "SELECT getSetting('readonly') AS r"
      );
      const answer = await execute(tab);
      expect(answer.status).toBe('success');
      expect(tabularOf(resultOf(answer))?.rows).toEqual([['1']]);
    });

    it('pages a window by the offset setting, and the same rows for readonly = 1 by the skip', async () => {
      const text = 'SELECT number FROM numbers(25000) ORDER BY number';
      for (const user of [undefined, 'readonly'] as const) {
        const tab = await draft(await profile(server, user ? { user } : {}), text);
        const result = resultOf(await execute(tab, { resultLimit: 1000, rowOffset: 2000 }));
        expect(result.rowOffset).toBe(2000);
        const rows = tabularOf(result)?.rows ?? [];
        expect([rows.length, rows[0], rows.at(-1)]).toEqual([1000, ['2000'], ['2999']]);
        expect(tabularOf(result)?.completeness.reason).toBe('row-limit');
        // The statement's own LIMIT comes first: the window is over its ten rows.
        const limited = await draft(
          await profile(server, user ? { user } : {}),
          'SELECT number FROM numbers(100) ORDER BY number LIMIT 10'
        );
        const cut = resultOf(await execute(limited, { rowOffset: 5 }));
        expect(tabularOf(cut)?.rows).toEqual([['5'], ['6'], ['7'], ['8'], ['9']]);
        // A window past the end is empty and complete (review of paging N7).
        const past = resultOf(await execute(tab, { resultLimit: 1000, rowOffset: 30_000 }));
        expect(tabularOf(past)?.rows).toEqual([]);
        expect(tabularOf(past)?.completeness.reason).toBe('complete');
      }
    });

    it('DESCRIBE and a text with its own SETTINGS offset page by the client skip', async () => {
      const tab = await draft(await profile(server), 'DESCRIBE TABLE system.tables');
      const all = tabularOf(resultOf(await execute(tab)))?.rows ?? [];
      const later = resultOf(await execute(tab, { rowOffset: 3 }));
      expect(later.rowOffset).toBe(3);
      expect(tabularOf(later)?.rows[0]).toEqual(all[3]);
      const own = await draft(
        await profile(server),
        'SELECT number FROM numbers(10) ORDER BY number SETTINGS offset = 0'
      );
      expect(tabularOf(resultOf(await execute(own, { rowOffset: 7 })))?.rows).toEqual([
        ['7'],
        ['8'],
        ['9']
      ]);
    });

    it('Count rows counts the statement, as a read of its own', async () => {
      const tab = await draft(
        await profile(server),
        'SELECT number FROM numbers(25000) ORDER BY number'
      );
      await execute(tab);
      const counted = await app.caller.providerTabs.countRows({
        tabId: tab.id,
        expectedRequestRevision: tab.requestRevision,
        selectionStart: 0,
        selectionEnd: 0,
        operationId: nextId()
      });
      expect(counted.count).toBe('25000');
    });

    it('a readonly = 1 window past the skip bound is refused with words that say why', async () => {
      const tab = await draft(await profile(server, { user: 'readonly' }), 'SELECT 1');
      const result = resultOf(await execute(tab, { rowOffset: 1_000_001 }));
      expect(result.status).toBe('error');
      expect(result.error).toMatchObject({
        code: 'STATEMENT_NOT_SUPPORTED',
        message: CLIENT_SKIP_TEXT
      });
    });

    it('drops only the settings a settings profile refuses, and says what changed', async () => {
      const name = `monghoul_capped_${RUN}`;
      const password = 'monghoul-fixture-capped';
      await asAdmin(
        server,
        `CREATE SETTINGS PROFILE OR REPLACE ${name} SETTINGS max_execution_time = 10 MAX 10, output_format_json_quote_denormals = 0 CONST`
      );
      await asAdmin(
        server,
        `CREATE USER OR REPLACE ${name} IDENTIFIED WITH sha256_password BY '${password}' SETTINGS PROFILE '${name}'`
      );
      await asAdmin(server, `GRANT SELECT, SHOW ON ${CH_FIXTURE_DATABASE}.* TO ${name}`);
      try {
        const tab = await draft(
          await profile(server, { login: { user: name, password } }),
          "SELECT nan AS f, getSetting('readonly') AS r, getSetting('cancel_http_readonly_queries_on_client_close') AS c"
        );
        const result = resultOf(await execute(tab));
        expect(result.status).toBe('success');
        // NaN is NULL, readonly = 2 and the cancel on close stay.
        expect(tabularOf(result)?.rows).toEqual([[null, '2', 'true']]);
        expect(result.notices).toEqual([
          {
            severity: 'NOTICE',
            message: constrainedValuesNotice(['output_format_json_quote_denormals'])!
          }
        ]);
      } finally {
        await asAdmin(server, `DROP USER IF EXISTS ${name}`);
        await asAdmin(server, `DROP SETTINGS PROFILE IF EXISTS ${name}`);
      }
    });

    it('runs a read with readonly = 2 on a read-write profile', async () => {
      const tab = await draft(
        await profile(server, { user: 'writer', config: { accessMode: 'read-write' } }),
        "SELECT getSetting('readonly') AS r"
      );
      expect(tabularOf(resultOf(await execute(tab)))?.rows).toEqual([['2']]);
    });

    it('refuses a write on a read-only profile and a FORMAT clause before any request', async () => {
      const id = await profile(server);
      // A read-only profile refuses a write in the executor, before any lease.
      const write = await execute(await draft(id, 'INSERT INTO t VALUES (1)'));
      expect(write).toMatchObject({
        status: 'rejected',
        result: { writeOutcome: 'not-dispatched', error: { code: 'WRITE_DISABLED' } }
      });
      const refused = await rejection<{ code: string; cause?: { reason?: string } }>(
        execute(await draft(id, 'SELECT 1 FORMAT JSON'), { operationId: nextId() })
      );
      expect(refused.cause?.reason).toBe('format-clause');
      // A read's SETTINGS that sets a name the app keeps is refused before any request.
      for (const setting of [
        'readonly = 0',
        'max_execution_time = 0',
        "timeout_overflow_mode = 'break'",
        "result_overflow_mode = 'break'",
        'output_format_json_quote_64bit_integers = 1',
        // A settings profile could set all of them.
        "profile = 'default'"
      ]) {
        const denied = await rejection<{ code: string; cause?: { reason?: string } }>(
          execute(await draft(id, `SELECT 1 SETTINGS max_threads = 1, ${setting}`), {
            operationId: nextId()
          })
        );
        expect({ setting, reason: denied.cause?.reason }).toEqual({
          setting,
          reason: 'settings-denied'
        });
      }
      expect(app.operationsModel.getAll()).toEqual([]);
    });

    it("runs a read's own SETTINGS, and the app's read-only mode and time limit stay", async () => {
      const id = await profile(server, { user: 'writer', config: { accessMode: 'read-write' } });
      const set = await execute(
        await draft(
          id,
          "SELECT getSetting('max_threads') AS t, getSetting('readonly') AS r SETTINGS max_threads = 1"
        )
      );
      expect(tabularOf(resultOf(set))?.rows).toEqual([['1', '2']]);
      // A smaller cap of the user's ends with the server's error, not a cut result.
      const capped = await execute(
        await draft(id, 'SELECT number FROM numbers(100) SETTINGS max_rows_to_read = 5'),
        { operationId: nextId() }
      );
      expect(resultOf(capped).status).toBe('error');
      // A subquery's settings and Explain of a read with SETTINGS run too.
      const nested = await execute(
        await draft(id, 'SELECT count() AS n FROM (SELECT 1 SETTINGS max_threads = 1)'),
        { operationId: nextId() }
      );
      expect(tabularOf(resultOf(nested))?.rows).toEqual([['1']]);
      const plan = await execute(await draft(id, 'SELECT 1 AS a SETTINGS max_threads = 1'), {
        operationId: nextId(),
        explain: true
      });
      expect(resultOf(plan).status).toBe('success');
    });
  });
}
