import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readClickhouseExplain } from '@shared/providers/clickhouse/clickhouseAnalyze';
import {
  CLICKHOUSE_ANALYZE_UNSUPPORTED_TEXT,
  CLICKHOUSE_EXPLAIN_PLAN
} from '@shared/providers/clickhouse/clickhouseExplain';
import { clickhousePlanNodes } from '@shared/providers/clickhouse/clickhousePlan';
import type { ProviderRunAnswer } from '@shared/providers/providerTab';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVERS,
  type ChFixtureServer,
  type ChFixtureUser,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * ClickHouse's Explain kinds through `providerTabs.execute`: Analyze runs the query on 26.8 as a
 * read, under the profile's time limit, and its text reads into the plan with what each step
 * measured; Pipeline and Syntax answer text with no plan; `providerTabs.explainSupport` answers
 * the probe, and 26.3, which has no `EXPLAIN ANALYZE`, refuses Analyze before any request. The
 * cases read the fixture only. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;
const nextId = () => `ch-explain-${RUN}-${++operations}`;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-explain-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

const ANALYZE: SqlExplainRequest = { mode: 'analyze', options: ['ANALYZE'] };
const PIPELINE: SqlExplainRequest = { mode: 'estimate', options: ['PIPELINE'] };
const SYNTAX: SqlExplainRequest = { mode: 'estimate', options: ['SYNTAX'] };
const READ = "SELECT count() FROM events WHERE kind = 'click'";

async function profile(
  server: ChFixtureServer,
  user: ChFixtureUser = 'reader',
  queryTimeoutMs = 30_000
): Promise<string> {
  const login = CH_FIXTURE_USERS[user];
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'clickhouse',
      name: `ch-explain-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host,
        port: CH_SERVERS[server].port,
        database: CH_FIXTURE_DATABASE,
        username: login.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: login.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

async function draft(connectionId: string, text: string) {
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

async function explain(
  connectionId: string,
  text: string,
  explainRequest?: SqlExplainRequest
): Promise<ProviderRunAnswer> {
  const tab = await draft(connectionId, text);
  return app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId: nextId(),
    // A small rows per fetch: an Explain's lines are never cut at it.
    resultLimit: 5,
    explain: true,
    ...(explainRequest ? { explainRequest } : {})
  });
}

describe.skipIf(!up)('ClickHouse 26.8: Analyze, Pipeline and Syntax', () => {
  it('the probe says Analyze runs, and the support route answers it', async () => {
    const connectionId = await profile('ch268');
    const tab = await draft(connectionId, READ);
    expect(await app.caller.providerTabs.explainSupport({ tabId: tab.id })).toEqual({
      serverVersion: null,
      analyze: 'supported'
    });
  });

  for (const user of ['reader', 'readonly'] as const) {
    it(`Analyze runs the read and measures each step (${user})`, async () => {
      const answer = await explain(await profile('ch268', user), READ, ANALYZE);
      const result = answer.result as SqlResult;
      expect(result.status).toBe('success');
      expect(answer.statement).toMatchObject({ prefixUtf16: 'EXPLAIN ANALYZE '.length });
      expect([answer.statement.explain, result.explain]).toEqual([ANALYZE, ANALYZE]);
      expect(result.statementClass).toBe('read');
      // Every line of the answer came back, past the rows per fetch.
      expect(tabularOf(result)?.completeness.rowsComplete).toBe(true);
      expect(tabularOf(result)?.rows.length).toBeGreaterThan(5);
      // No EXPLAIN ESTIMATE beside an Analyze.
      expect(result.estimate).toBeUndefined();
      const plan = readClickhouseExplain(result);
      expect(plan?.request).toEqual(ANALYZE);
      expect(plan?.analyze?.timeMs).toBeGreaterThan(0);
      expect(plan?.analyze?.readRows).toBeGreaterThan(0);
      const nodes = clickhousePlanNodes(plan!);
      expect(plan?.runtime?.rowsOut).toBe(1);
      expect(nodes.some((node) => (node.runtime?.timeMs ?? 0) > 0)).toBe(true);
      // The read keeps its indexes as the JSON plan gives them.
      const read = nodes.find((node) => node.nodeType === 'ReadFromMergeTree');
      expect(read?.indexes.length).toBeGreaterThan(0);
    });
  }

  it("Analyze runs under the profile's time limit, as a Run of the SELECT does", async () => {
    const answer = await explain(
      await profile('ch268', 'reader', 1000),
      'SELECT sleepEachRow(0.5) FROM numbers(5)',
      ANALYZE
    );
    const result = answer.result as SqlResult;
    expect(result.status).toBe('error');
    expect(`${result.error?.code} ${result.error?.message}`).toMatch(/TIMEOUT|imit|ime/);
  });

  it('Pipeline and Syntax answer text with no plan, and no estimate', async () => {
    const connectionId = await profile('ch268');
    for (const [request, prefix] of [
      [PIPELINE, 'EXPLAIN PIPELINE '],
      [SYNTAX, 'EXPLAIN SYNTAX ']
    ] as const) {
      const answer = await explain(connectionId, READ, request);
      const result = answer.result as SqlResult;
      expect([prefix, result.status]).toEqual([prefix, 'success']);
      expect(answer.statement).toMatchObject({ prefixUtf16: prefix.length, explain: request });
      expect(result.explain).toEqual(request);
      expect(result.estimate).toBeUndefined();
      expect(tabularOf(result)?.columns.map((column) => column.name)).toEqual(['explain']);
      expect(readClickhouseExplain(result)).toBeNull();
    }
  });

  it('a Plan, the default, keeps its JSON plan and its estimate', async () => {
    const answer = await explain(await profile('ch268'), READ);
    const result = answer.result as SqlResult;
    expect(result.status).toBe('success');
    expect(result.explain).toEqual(CLICKHOUSE_EXPLAIN_PLAN);
    expect(result.estimate).toBeDefined();
    expect(readClickhouseExplain(result)?.analyze).toBeUndefined();
  });
});

describe.skipIf(!up)('ClickHouse 26.3: no EXPLAIN ANALYZE', () => {
  it('the support route says so, and Analyze is refused before any request', async () => {
    const connectionId = await profile('ch263');
    const tab = await draft(connectionId, READ);
    expect(await app.caller.providerTabs.explainSupport({ tabId: tab.id })).toEqual({
      serverVersion: null,
      analyze: 'unsupported'
    });
    const operationId = nextId();
    const error = await rejection<{ code: string; message: string }>(
      app.caller.providerTabs.execute({
        tabId: tab.id,
        expectedRequestRevision: tab.requestRevision,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0,
        operationId,
        explain: true,
        explainRequest: ANALYZE
      })
    );
    expect(error).toMatchObject({
      code: 'BAD_REQUEST',
      message: CLICKHOUSE_ANALYZE_UNSUPPORTED_TEXT
    });
    // Nothing registered: no log row of the operation.
    expect(
      app.sqlite.query('SELECT 1 FROM operation_logs WHERE operation_id = ?').get(operationId)
    ).toBeNull();
    // Pipeline and the Plan still run there.
    const pipeline = await explain(connectionId, READ, PIPELINE);
    expect((pipeline.result as SqlResult).status).toBe('success');
    const plan = await explain(connectionId, READ);
    expect((plan.result as SqlResult).status).toBe('success');
  });
});
