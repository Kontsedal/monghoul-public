import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { sqlReviewDigest } from '@shared/providers/sql/sqlReviewDigest';
import { EXPLAIN_NOTES } from '@sidecar/mcp/answers/explainAnswer';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { callTool, newOperationId } from '@tests/helpers/app/mcpV2';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVERS,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * `query_explain` on the fixtures: PostgreSQL 18, a SQLite file and ClickHouse 26.8. An estimate
 * runs nothing and asks no review; an analyze of a read runs it, and under an `ask` policy it
 * takes `query_execute`'s review, whose claim runs the EXPLAIN text the tab holds; an analyze of a
 * data change is its estimate, with a note, and changes nothing; an unknown option is refused by
 * the engine's own check; a write-protected connection gets a plan and no review. The PostgreSQL
 * cases make one schema of their own and drop it; the ClickHouse cases read the fixture's
 * `events` and make nothing.
 */

const pgUp = await postgresFixtureUp();
const chUp = await clickhouseFixtureUp();
const SCHEMA = `lane_m_${crypto.randomUUID().slice(0, 8)}`;
const WRITER = FIXTURE_ROLES.writer;

async function admin(sql: string): Promise<unknown[]> {
  const client = new pg.Client(fixtureConfig('pg18', 'admin'));
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

let dir = '';
let file = '';

beforeAll(async () => {
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-explain-mcp-'));
  file = join(dir, 'plans.db');
  const db = new Database(file, { create: true });
  db.run('CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT, total INTEGER)');
  db.run("INSERT INTO orders VALUES (1, 'open', 5), (2, 'paid', 7)");
  db.close();
  if (!pgUp) return;
  await admin(`
CREATE SCHEMA ${SCHEMA};
CREATE TABLE ${SCHEMA}.items (id integer PRIMARY KEY, v integer NOT NULL DEFAULT 0);
INSERT INTO ${SCHEMA}.items SELECT g, g % 10 FROM generate_series(1, 200) AS g;
GRANT USAGE ON SCHEMA ${SCHEMA} TO ${WRITER.user};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${SCHEMA} TO ${WRITER.user};
`);
});

afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  if (pgUp) await admin(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`explain-mcp-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

const NO_REVIEW = {
  toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
} as const;
const ASK = { toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' } } as const;

type Mcp = Awaited<ReturnType<TestApp['connectMCP']>>;

async function postgresProfile(options: { writeProtection?: boolean } = {}): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `explain-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: options.writeProtection ? { enabled: true } : null,
      savePassword: true,
      config: {
        version: 1,
        host: '127.0.0.1',
        port: FIXTURE_SERVERS.pg18.port,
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

async function sqliteProfile(): Promise<string> {
  const view = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'sqlite',
      name: 'Plans file',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-write' },
      file: { grant: app.grant(file, 'read'), intent: 'open' }
    }
  });
  return view.id;
}

async function clickhouseProfile(): Promise<string> {
  const input: ClickhouseProfileInput = {
    providerId: 'clickhouse',
    name: `explain-ch-${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host: chFixtureHost(),
      port: CH_SERVERS.ch268.port,
      database: CH_FIXTURE_DATABASE,
      username: CH_FIXTURE_USERS.reader.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-only'
    },
    secrets: {
      password: { action: 'set', value: CH_FIXTURE_USERS.reader.password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
  return (await app.caller.providerProfiles.create({ profile: input })).id;
}

/** `query_explain`'s arguments for a statement of an engine. */
async function explainArgs(
  mcp: Mcp,
  connectionId: string,
  providerId: 'postgresql' | 'sqlite' | 'clickhouse',
  text: string,
  extra: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const target = {
    postgresql: { database: FIXTURE_DATABASE, schema: SCHEMA },
    sqlite: { database: 'main', schema: null },
    clickhouse: { database: CH_FIXTURE_DATABASE, schema: null }
  }[providerId];
  return {
    operationId: await newOperationId(mcp),
    connectionId,
    request: { version: 1, providerId, kind: 'sql', ...target, text, parameters: [] },
    presentation: { mode: 'headless' },
    ...extra
  };
}

const countOf = async (where: string) =>
  (
    (await admin(`SELECT count(*)::int AS n FROM ${SCHEMA}.items WHERE ${where}`))[0] as {
      n: number;
    }
  ).n;

async function draftOf(tabId: string): Promise<ProviderQueryTab> {
  const tab = await app.caller.tab.get({ id: tabId });
  if (tab?.type !== 'provider-query') throw new Error(`not a draft: ${tab?.type}`);
  return tab;
}

/** Approves a review as the card does, and waits for its run to settle it. */
async function approve(held: { approvalId: string; tabId: string }) {
  const broker = app.runtime.approvalBroker;
  const approval = broker.get(held.approvalId);
  const tab = await draftOf(held.tabId);
  const digest = await sqlReviewDigest({
    connectionId: tab.connectionId,
    configRevision: approval?.configRevision ?? 1,
    database: tab.request.database,
    schema: tab.request.schema,
    text: tab.request.text,
    resultLimit: tab.resultLimit,
    parameters: tab.request.parameters
  });
  const accepted = await app.caller.providerApprovals.approveAndExecute({
    tabId: held.tabId,
    approvalId: held.approvalId,
    operationId: approval?.operationId ?? '',
    expectedDigest: digest,
    overrideWriteProtection: false,
    expectedRequestRevision: tab.requestRevision
  });
  for (let i = 0; i < 500 && broker.get(held.approvalId)?.status === 'executing'; i++) {
    await Bun.sleep(10);
  }
  return accepted;
}

const reviews = () => app.runtime.approvalBroker.listPending().length;

describe.skipIf(!pgUp)('query_explain on PostgreSQL 18', () => {
  it('an estimate of a write runs nothing, asks no review and names the rows to change', async () => {
    const connectionId = await postgresProfile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const answer = await callTool(
      mcp,
      'query_explain',
      await explainArgs(mcp, connectionId, 'postgresql', 'DELETE FROM items WHERE v = 3')
    );
    expect(answer.isError).toBe(false);
    expect(answer.json).toMatchObject({
      version: 1,
      state: 'completed',
      outcome: 'success',
      engine: 'postgresql',
      mode: 'estimate',
      options: [],
      units: { time: 'ms', memory: 'kB', buffers: 'blocks' },
      notes: [EXPLAIN_NOTES.estimate]
    });
    expect(answer.json.nodes[0]).toMatchObject({ id: '0', kind: 'ModifyTable' });
    expect(answer.json.nodes[0].parentId).toBeUndefined();
    expect(answer.json.nodes[1]).toMatchObject({ parentId: '0', relation: 'items' });
    expect(answer.json.nodes[0].selfMs).toBeUndefined();
    expect(answer.json.summary.rowsToChange).toBeGreaterThan(0);
    expect(reviews()).toBe(0);
    expect(await countOf('v = 3')).toBe(20);
  });

  it('an analyze of a read runs it and measures each node, with the options it asked', async () => {
    const connectionId = await postgresProfile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const answer = await callTool(
      mcp,
      'query_explain',
      await explainArgs(mcp, connectionId, 'postgresql', 'SELECT * FROM items WHERE v = 3', {
        mode: 'analyze',
        options: ['buffers'],
        raw: true
      })
    );
    expect(answer.isError).toBe(false);
    expect(answer.json).toMatchObject({
      state: 'completed',
      engine: 'postgresql',
      mode: 'analyze',
      options: ['ANALYZE', 'BUFFERS'],
      notes: [EXPLAIN_NOTES.analyzed, EXPLAIN_NOTES.readOnly]
    });
    const [root] = answer.json.nodes;
    expect(root).toMatchObject({ kind: 'Seq Scan', relation: 'items', loops: 1 });
    expect(root.rowsActual).toBe(20);
    expect(root.share).toBe(1);
    expect(typeof root.totalMs).toBe('number');
    expect(root.conditions[0]).toMatchObject({ role: 'filter' });
    expect(answer.json.summary.executionMs).toBeGreaterThanOrEqual(0);
    // The server's own answer, as `query_execute` bounds a result.
    expect(answer.json.raw.result.payload.columns[0].name).toBe('QUERY PLAN');
    // The trail names the tool.
    const rows = app.sqlite
      .query("SELECT outcome FROM mcp_activity WHERE tool_name = 'query_explain'")
      .all() as { outcome: string }[];
    expect(rows.map((row) => row.outcome)).toEqual(['success']);
  });

  it('an analyze of a read under ask takes the review, and the claim runs the EXPLAIN text', async () => {
    const connectionId = await postgresProfile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const args = await explainArgs(mcp, connectionId, 'postgresql', 'SELECT count(*) FROM items', {
      mode: 'analyze',
      waitMs: 0
    });
    const held = await callTool(mcp, 'query_explain', args);
    expect(held.json).toMatchObject({ version: 1, state: 'review-required' });
    expect(held.json.message).toContain('call query_explain again');
    const tab = await draftOf(held.json.tabId);
    expect(tab.request.text).toBe('EXPLAIN (ANALYZE, FORMAT JSON) SELECT count(*) FROM items');
    expect(app.runtime.approvalBroker.get(held.json.approvalId)).toMatchObject({
      toolName: 'query_explain',
      kind: 'query'
    });
    expect(
      await approve({ approvalId: held.json.approvalId, tabId: held.json.tabId })
    ).toMatchObject({ state: 'accepted' });
    // The same call again reads the plan of the approved run.
    const read = await callTool(mcp, 'query_explain', args);
    expect(read.json).toMatchObject({ state: 'completed', engine: 'postgresql', mode: 'analyze' });
    expect(read.json.nodes[0].kind).toBe('Aggregate');
  });

  it('an analyze of a write is its estimate, with a note, and changes nothing', async () => {
    const connectionId = await postgresProfile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const answer = await callTool(
      mcp,
      'query_explain',
      await explainArgs(mcp, connectionId, 'postgresql', 'UPDATE items SET v = 99 WHERE v = 4', {
        mode: 'analyze',
        options: ['BUFFERS', 'WAL']
      })
    );
    expect(answer.isError).toBe(false);
    expect(answer.json).toMatchObject({
      state: 'completed',
      mode: 'estimate',
      options: [],
      notes: [EXPLAIN_NOTES.writeNotRun, EXPLAIN_NOTES.estimate]
    });
    expect(reviews()).toBe(0);
    expect(await countOf('v = 99')).toBe(0);
  });

  it('refuses an unknown option, and an option that needs analyze in an estimate', async () => {
    const connectionId = await postgresProfile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const unknown = await callTool(
      mcp,
      'query_explain',
      await explainArgs(mcp, connectionId, 'postgresql', 'SELECT 1', { options: ['FORMAT XML'] })
    );
    expect(unknown.isError).toBe(true);
    expect(unknown.json).toMatchObject({
      version: 1,
      state: 'rejected',
      error: {
        code: 'STATEMENT_NOT_SUPPORTED',
        reason: 'explain-option',
        message: 'Explain has no option FORMAT XML.'
      }
    });
    const wal = await callTool(
      mcp,
      'query_explain',
      await explainArgs(mcp, connectionId, 'postgresql', 'SELECT 1', { options: ['WAL'] })
    );
    expect(wal.json.error).toMatchObject({ code: 'STATEMENT_NOT_SUPPORTED' });
  });

  it('a write-protected connection gets a plan and no review, and nothing changes', async () => {
    const connectionId = await postgresProfile({ writeProtection: true });
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const answer = await callTool(
      mcp,
      'query_explain',
      await explainArgs(mcp, connectionId, 'postgresql', 'DELETE FROM items', { mode: 'analyze' })
    );
    expect(answer.json).toMatchObject({ state: 'completed', mode: 'estimate' });
    expect(answer.json.notes).toContain(EXPLAIN_NOTES.writeNotRun);
    expect(reviews()).toBe(0);
    expect(await countOf('true')).toBe(200);
  });
});

describe('query_explain on SQLite', () => {
  it('gives the steps of a plan, with no numbers, for an estimate and an analyze', async () => {
    const connectionId = await sqliteProfile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const estimate = await callTool(
      mcp,
      'query_explain',
      await explainArgs(mcp, connectionId, 'sqlite', "SELECT * FROM orders WHERE status = 'open'")
    );
    expect(estimate.isError).toBe(false);
    expect(estimate.json).toMatchObject({
      version: 1,
      state: 'completed',
      engine: 'sqlite',
      mode: 'estimate',
      options: [],
      notes: [EXPLAIN_NOTES.sqlite]
    });
    expect(estimate.json.nodes[0]).toEqual({ id: '0', kind: 'QUERY PLAN' });
    expect(estimate.json.nodes[1]).toMatchObject({
      parentId: '0',
      kind: 'SCAN',
      relation: 'orders'
    });
    // SQLite has no Analyze: a write's plan, and nothing runs.
    const analyze = await callTool(
      mcp,
      'query_explain',
      await explainArgs(mcp, connectionId, 'sqlite', 'DELETE FROM orders', { mode: 'analyze' })
    );
    expect(analyze.json).toMatchObject({
      state: 'completed',
      mode: 'estimate',
      notes: [EXPLAIN_NOTES.sqliteAnalyze, EXPLAIN_NOTES.sqlite]
    });
    expect(reviews()).toBe(0);
    const db = new Database(file, { readonly: true });
    expect(db.query('SELECT count(*) AS n FROM orders').get()).toEqual({ n: 2 });
    db.close();
    const option = await callTool(
      mcp,
      'query_explain',
      await explainArgs(mcp, connectionId, 'sqlite', 'SELECT 1', { options: ['BUFFERS'] })
    );
    expect(option.json).toMatchObject({ state: 'rejected', error: { code: 'INVALID_REQUEST' } });
  });
});

describe.skipIf(!chUp)('query_explain on ClickHouse 26.8', () => {
  it("a Plan's selection, an Analyze of a read, and a write refused", async () => {
    const connectionId = await clickhouseProfile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const text = 'SELECT kind, count() FROM events WHERE amount > 5 GROUP BY kind';
    const plan = await callTool(
      mcp,
      'query_explain',
      await explainArgs(mcp, connectionId, 'clickhouse', text)
    );
    expect(plan.isError).toBe(false);
    expect(plan.json).toMatchObject({
      state: 'completed',
      engine: 'clickhouse',
      mode: 'estimate',
      options: ['PLAN'],
      notes: [EXPLAIN_NOTES.clickhouseEstimate]
    });
    const read = plan.json.nodes.find(
      (node: { kind: string }) => node.kind === 'ReadFromMergeTree'
    );
    expect(read.granules.total).toBeGreaterThan(0);
    const analyze = await callTool(
      mcp,
      'query_explain',
      await explainArgs(mcp, connectionId, 'clickhouse', text, { mode: 'analyze' })
    );
    expect(analyze.json).toMatchObject({
      state: 'completed',
      mode: 'analyze',
      options: ['ANALYZE'],
      notes: [EXPLAIN_NOTES.analyzed, EXPLAIN_NOTES.clickhouseRounded]
    });
    expect(typeof analyze.json.nodes[0].totalMs).toBe('number');
    const write = await callTool(
      mcp,
      'query_explain',
      await explainArgs(mcp, connectionId, 'clickhouse', 'INSERT INTO events (kind) VALUES (1)')
    );
    expect(write.json).toMatchObject({
      state: 'rejected',
      error: { code: 'STATEMENT_NOT_SUPPORTED' }
    });
    const kind = await callTool(
      mcp,
      'query_explain',
      await explainArgs(mcp, connectionId, 'clickhouse', text, { options: ['PIPELINE'] })
    );
    expect(kind.json).toMatchObject({ state: 'rejected', error: { code: 'INVALID_REQUEST' } });
  });
});
