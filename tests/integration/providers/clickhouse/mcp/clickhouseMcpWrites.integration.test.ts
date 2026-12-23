import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { sqlReviewDigest } from '@shared/providers/sql/sqlReviewDigest';
import { callTool, newOperationId } from '@tests/helpers/app/mcpV2';
import {
  CH_FIXTURE_USERS,
  CH_OTHER_DATABASE,
  CH_SERVERS,
  chFixtureHost,
  chSuiteDatabase,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * An AI assistant's ClickHouse write through MCP: a plain write runs as the assistant's with its
 * receipt and runs once; a destructive one and one on a protected profile always ask, with the
 * reasons on the card; the approval runs it once; a database allowlist refuses a write that names
 * another database. The admin user makes and drops the suite's own database on both servers and its
 * table on ch268; the writer runs every case. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const PORT = CH_SERVERS.ch268.port;
const suite = chSuiteDatabase('mcpwrites');
const DB = suite.name;
const TABLE = `si04_${crypto.randomUUID().slice(0, 8)}`;

async function asAdmin(query: string): Promise<string> {
  const admin = CH_FIXTURE_USERS.admin;
  const response = await fetch(`http://${host}:${PORT}/`, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
    body: query
  });
  const text = await response.text();
  if (!response.ok) throw new Error(text);
  return text.trim();
}

const countOf = async (where: string) =>
  Number(await asAdmin(`SELECT count() FROM ${DB}.${TABLE} WHERE ${where}`));

beforeAll(async () => {
  if (!up) return;
  await suite.create();
  await asAdmin(
    `CREATE TABLE ${DB}.${TABLE} (id UInt64, v UInt64 DEFAULT 0) ENGINE = MergeTree ORDER BY id`
  );
});
afterAll(async () => {
  if (up) await suite.drop();
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-mcp-w-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

const NO_REVIEW = {
  toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
} as const;

type Mcp = Awaited<ReturnType<TestApp['connectMCP']>>;

async function profile(options: { writeProtection?: boolean } = {}): Promise<string> {
  const input: ClickhouseProfileInput = {
    providerId: 'clickhouse',
    name: `ch-mcp-w-${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: options.writeProtection ? { enabled: true } : null,
    savePassword: true,
    config: {
      version: 1,
      host,
      port: PORT,
      database: DB,
      username: CH_FIXTURE_USERS.writer.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-write'
    },
    secrets: {
      password: { action: 'set', value: CH_FIXTURE_USERS.writer.password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
  return (await app.caller.providerProfiles.create({ profile: input })).id;
}

async function chArgs(
  mcp: Mcp,
  connectionId: string,
  text: string,
  extra: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  return {
    operationId: await newOperationId(mcp),
    connectionId,
    request: {
      version: 1,
      providerId: 'clickhouse',
      kind: 'sql',
      database: DB,
      schema: null,
      text,
      parameters: []
    },
    ...extra
  };
}

async function draftOf(tabId: string): Promise<ProviderQueryTab> {
  const tab = await app.caller.tab.get({ id: tabId });
  if (tab?.type !== 'provider-query') throw new Error(`not a draft: ${tab?.type}`);
  return tab;
}

/** Approves a review as the card does, and waits for its run to settle it. */
async function approve(
  held: { approvalId: string; tabId: string },
  overrideWriteProtection = false
) {
  const broker = app.runtime.approvalBroker;
  const approval = broker.get(held.approvalId);
  const tab = await draftOf(held.tabId);
  const digest = await sqlReviewDigest({
    connectionId: tab.connectionId,
    configRevision: approval?.configRevision ?? 1,
    database: tab.request.database,
    schema: tab.request.schema,
    text: tab.request.text,
    resultLimit: tab.resultLimit
  });
  const accepted = await app.caller.providerApprovals.approveAndExecute({
    tabId: held.tabId,
    approvalId: held.approvalId,
    operationId: approval?.operationId ?? '',
    expectedDigest: digest,
    overrideWriteProtection,
    expectedRequestRevision: tab.requestRevision
  });
  for (let i = 0; i < 500 && broker.get(held.approvalId)?.status === 'executing'; i++) {
    await Bun.sleep(10);
  }
  return accepted;
}

async function reviewed(mcp: Mcp, connectionId: string, text: string) {
  const args = await chArgs(mcp, connectionId, text, { waitMs: 0 });
  const answer = await callTool(mcp, 'query_execute', args);
  expect(answer.json).toMatchObject({ state: 'review-required' });
  return {
    operationId: args['operationId'] as string,
    approvalId: answer.json.approvalId as string,
    tabId: answer.json.tabId as string
  };
}

describe.skipIf(!up)("an assistant's ClickHouse write", () => {
  it("a plain write runs at once under AI Access, as the assistant's, and runs once", async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const args = await chArgs(mcp, connectionId, `INSERT INTO ${TABLE} (id) VALUES (1), (2)`, {
      presentation: { mode: 'headless' }
    });
    const answer = await callTool(mcp, 'query_execute', args);
    expect(answer.json).toMatchObject({
      state: 'completed',
      outcome: 'success',
      result: { result: { writeOutcome: 'committed', affectedRows: '2', command: 'INSERT' } }
    });
    expect(app.runtime.writeReceipts.get(args['operationId'] as string)).toMatchObject({
      phase: 'committed',
      providerId: 'clickhouse',
      requesterId: 'mcp',
      origin: 'mcp'
    });
    // The same call again answers its receipt; nothing runs twice.
    const again = await callTool(mcp, 'query_execute', args);
    expect(again.json).toMatchObject({ state: 'completed', outcome: 'success' });
    expect(await countOf('id IN (1, 2)')).toBe(2);
  });

  it("an assistant's read binds its {name:Type} values; a write with one is refused", async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const withValues = async (text: string, parameters: unknown[]) => {
      const args = await chArgs(mcp, connectionId, text, { presentation: { mode: 'headless' } });
      (args['request'] as { parameters: unknown[] }).parameters = parameters;
      return args;
    };
    const read = await callTool(
      mcp,
      'query_execute',
      await withValues('SELECT {v:String} AS v, {n:UInt8} + 1 AS n', [
        { name: 'v', typeOid: null, text: "a\\b'c" },
        { name: 'n', typeOid: null, text: '41' }
      ])
    );
    expect(read.json).toMatchObject({ state: 'completed', outcome: 'success' });
    expect(read.json.result.result.payload.rows).toEqual([["a\\b'c", '42']]);
    const write = await callTool(
      mcp,
      'query_execute',
      await withValues(`INSERT INTO ${TABLE} (id) VALUES ({id:UInt32})`, [
        { name: 'id', typeOid: null, text: '5' }
      ])
    );
    expect(write.json).toMatchObject({ state: 'rejected' });
    expect(await countOf('id = 5')).toBe(0);
  });

  it('a mutation always asks, with its reason, and the approval runs it once', async () => {
    await asAdmin(`INSERT INTO ${DB}.${TABLE} (id) VALUES (10), (11)`);
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const held = await reviewed(
      mcp,
      connectionId,
      `ALTER TABLE ${TABLE} UPDATE v = 7 WHERE id IN (10, 11)`
    );
    expect(app.runtime.approvalBroker.get(held.approvalId)).toMatchObject({
      risk: 'destructive',
      destructiveHints: [
        'a mutation (ALTER UPDATE, DELETE or MATERIALIZE INDEX), which ClickHouse cannot undo'
      ],
      // The card's title names the class and the command; ClickHouse has no schema.
      presentation: { title: expect.stringMatching(/^Run a write \(ALTER/) }
    });
    expect(app.runtime.approvalBroker.get(held.approvalId)?.schema).toBeUndefined();
    expect(await countOf('v = 7')).toBe(0);
    expect(await approve(held)).toMatchObject({ state: 'accepted' });
    expect(app.runtime.approvalBroker.get(held.approvalId)?.status).toBe('completed');
    expect(await countOf('v = 7')).toBe(2);
    expect(app.runtime.writeReceipts.get(held.operationId)).toMatchObject({
      phase: 'committed',
      requesterId: 'mcp'
    });
  });

  it('a protected profile asks; the approval needs the override', async () => {
    const connectionId = await profile({ writeProtection: true });
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const first = await reviewed(mcp, connectionId, `INSERT INTO ${TABLE} (id) VALUES (20)`);
    await approve(first, false);
    expect(app.runtime.approvalBroker.get(first.approvalId)?.status).toBe('failed');
    expect(await countOf('id = 20')).toBe(0);
    const second = await reviewed(mcp, connectionId, `INSERT INTO ${TABLE} (id) VALUES (21)`);
    await approve(second, true);
    expect(app.runtime.approvalBroker.get(second.approvalId)?.status).toBe('completed');
    expect(await countOf('id = 21')).toBe(1);
  });

  it('a database allowlist refuses a write that names another database', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings({
      ...NO_REVIEW,
      scope: { mode: 'selected', connections: [{ connectionId, databases: [DB] }] }
    });
    const mcp = await app.connectMCP();
    for (const text of [
      `INSERT INTO ${CH_OTHER_DATABASE}.notes VALUES (1)`,
      `ALTER TABLE ${CH_OTHER_DATABASE}.notes DELETE WHERE 1`,
      `DELETE FROM ${CH_OTHER_DATABASE}.notes WHERE id = 1`,
      `UPDATE ${CH_OTHER_DATABASE}.notes SET a = 1 WHERE id = 1`,
      `TRUNCATE TABLE ${CH_OTHER_DATABASE}.notes`,
      `DROP TABLE ${CH_OTHER_DATABASE}.notes`,
      `RENAME TABLE ${TABLE} TO ${CH_OTHER_DATABASE}.moved`,
      // An engine that writes another database, and a DROP list.
      `CREATE TABLE ${TABLE}_buf (id UInt64) ENGINE = Buffer(${CH_OTHER_DATABASE}, notes, 1, 0, 0, 1, 1, 1, 1)`,
      `DROP TABLE ${TABLE}_none, ${CH_OTHER_DATABASE}.notes`,
      // The engine with no `=`.
      `CREATE TABLE ${TABLE}_buf2 (id UInt64) ENGINE Buffer(${CH_OTHER_DATABASE}, notes, 1, 0, 0, 1, 1, 1, 1)`
    ]) {
      const answer = await callTool(mcp, 'query_execute', await chArgs(mcp, connectionId, text));
      expect({ text, json: answer.json }).toMatchObject({
        text,
        json: { state: 'rejected', error: { code: 'OUT_OF_SCOPE' } }
      });
    }
  });
});
