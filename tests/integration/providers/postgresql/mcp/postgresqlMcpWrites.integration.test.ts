import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { sqlReviewDigest } from '@shared/providers/sql/sqlReviewDigest';
import { EDIT_MADE_DESTRUCTIVE_TEXT } from '@sidecar/providers/sql/sqlApprovals';
import { callTool, newOperationId } from '@tests/helpers/app/mcpV2';
import { rejection } from '@tests/helpers/rejection';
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
import { startCommitDropProxy } from '../../../../../scripts/lib/fixtures/commitDropProxy';

/**
 * An AI assistant's PostgreSQL write through MCP: a plain write runs as the assistant's with its
 * receipt; a destructive one and one on a protected profile always ask, with the reasons and the
 * protection notice on the card; the user's approval runs it once; an edited approval keeps both
 * digests and `modified_by_user`; an expired write ID answers from its receipt. The admin role
 * makes the schema `sd_mcp`; the writer role runs every case.
 */

const up = await postgresFixtureUp();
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

beforeAll(async () => {
  if (!up) return;
  await admin(`
DROP SCHEMA IF EXISTS sd_mcp CASCADE;
CREATE SCHEMA sd_mcp;
CREATE TABLE sd_mcp.items (id integer PRIMARY KEY, v integer NOT NULL DEFAULT 0);
GRANT USAGE ON SCHEMA sd_mcp TO ${WRITER.user};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA sd_mcp TO ${WRITER.user};
`);
});

afterAll(async () => {
  if (up) await admin('DROP SCHEMA IF EXISTS sd_mcp CASCADE');
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-mcp-w-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

const NO_REVIEW = {
  toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
} as const;
const ASK = { toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' } } as const;

type Mcp = Awaited<ReturnType<TestApp['connectMCP']>>;

async function profile(
  options: { writeProtection?: boolean; port?: number } = {}
): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `mcp-w-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: options.writeProtection ? { enabled: true } : null,
      savePassword: true,
      config: {
        version: 1,
        host: '127.0.0.1',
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

async function sqlArgs(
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
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: 'sd_mcp',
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
  const args = await sqlArgs(mcp, connectionId, text, { waitMs: 0 });
  const answer = await callTool(mcp, 'query_execute', args);
  expect(answer.json).toMatchObject({ state: 'review-required' });
  return {
    args,
    operationId: args['operationId'] as string,
    approvalId: answer.json.approvalId as string,
    tabId: answer.json.tabId as string
  };
}

/** The digest of an assistant's call, as `query_execute` makes it. */
async function callDigest(args: Record<string, unknown>, connectionId: string): Promise<string> {
  const view = await app.caller.providerProfiles.get({ connectionId });
  if (view.availability !== 'available' || view.providerId !== 'postgresql') {
    throw new Error('no profile');
  }
  const request = args['request'] as { database: string; schema: string | null; text: string };
  return sqlReviewDigest({
    connectionId,
    configRevision: view.configRevision,
    database: request.database,
    schema: request.schema,
    text: request.text,
    resultLimit: view.config.resultCap
  });
}

/** The audit's outcome of an approval's tool call. */
const auditOutcomes = () =>
  (
    app.sqlite
      .query("SELECT outcome FROM mcp_activity WHERE tool_name = 'query_execute'")
      .all() as { outcome: string }[]
  ).map((row) => row.outcome);

const countOf = async (where: string) =>
  ((await admin(`SELECT count(*)::int AS n FROM sd_mcp.items WHERE ${where}`))[0] as { n: number })
    .n;

describe.skipIf(!up)("an assistant's write", () => {
  it("a plain write runs at once under AI Access, as the assistant's, with its receipt", async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const args = await sqlArgs(mcp, connectionId, 'INSERT INTO items (id) VALUES (1), (2)', {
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
      requesterId: 'mcp',
      origin: 'mcp',
      modifiedByUser: false
    });
    expect(await countOf('id IN (1, 2)')).toBe(2);
    // The same call again answers the same run; nothing runs twice.
    const again = await callTool(mcp, 'query_execute', args);
    expect(again.json).toMatchObject({ state: 'completed', outcome: 'success' });
    expect(await countOf('id IN (1, 2)')).toBe(2);
  });

  it('a destructive write always asks, with its reasons, and the approval runs it once', async () => {
    await admin('INSERT INTO sd_mcp.items (id) VALUES (10), (11) ON CONFLICT DO NOTHING');
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const held = await reviewed(mcp, connectionId, 'UPDATE items SET v = 7');
    expect(app.runtime.approvalBroker.get(held.approvalId)).toMatchObject({
      risk: 'destructive',
      destructiveHints: ['every row (no WHERE)'],
      // The card names the schema and the statement's class and command.
      schema: 'sd_mcp',
      presentation: { title: expect.stringMatching(/^Run a write \(UPDATE\) on mcp-w-\w+ \/ /) }
    });
    expect(await countOf('v = 7')).toBe(0);
    expect(await approve(held)).toMatchObject({ state: 'accepted' });
    expect(app.runtime.approvalBroker.get(held.approvalId)?.status).toBe('completed');
    expect(await countOf('v = 7')).toBeGreaterThanOrEqual(2);
    expect(app.runtime.writeReceipts.get(held.operationId)).toMatchObject({
      phase: 'committed',
      requesterId: 'mcp',
      modifiedByUser: false
    });
  });

  it('a protected profile asks with its notice; the approval needs the override', async () => {
    const connectionId = await profile({ writeProtection: true });
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const first = await reviewed(mcp, connectionId, 'INSERT INTO items (id) VALUES (20)');
    expect(app.runtime.approvalBroker.get(first.approvalId)?.writeProtection).toMatchObject({
      target: FIXTURE_DATABASE,
      scope: 'database'
    });
    // An approval without the override is refused by the protection: nothing is written.
    await approve(first, false);
    expect(app.runtime.approvalBroker.get(first.approvalId)?.status).toBe('failed');
    expect(await countOf('id = 20')).toBe(0);
    const second = await reviewed(mcp, connectionId, 'INSERT INTO items (id) VALUES (21)');
    await approve(second, true);
    expect(app.runtime.approvalBroker.get(second.approvalId)?.status).toBe('completed');
    expect(await countOf('id = 21')).toBe(1);
  });

  it('an edited approval keeps both digests and modified_by_user in the receipt', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const held = await reviewed(mcp, connectionId, 'SELECT 1');
    const draft = await draftOf(held.tabId);
    await app.caller.providerTabs.updateRequest({
      tabId: held.tabId,
      expectedRequestRevision: draft.requestRevision,
      request: { ...draft.request, text: 'INSERT INTO items (id) VALUES (30)' }
    });
    await approve(held);
    expect(app.runtime.approvalBroker.get(held.approvalId)?.status).toBe('completed');
    const receipt = app.runtime.writeReceipts.get(held.operationId);
    expect(receipt).toMatchObject({ phase: 'committed', modifiedByUser: true, requesterId: 'mcp' });
    // The receipt keeps the assistant's own call digest, not the run's.
    expect(receipt?.submittedDigest).toBe(await callDigest(held.args, connectionId));
    expect(await countOf('id = 30')).toBe(1);
    // The assistant's original call under the ID answers the run; another call conflicts.
    const again = await callTool(mcp, 'query_execute', held.args);
    expect(again.json).toMatchObject({ state: 'completed', outcome: 'success' });
    const other = await callTool(mcp, 'query_execute', {
      ...held.args,
      request: { ...(held.args['request'] as object), text: 'SELECT 2' }
    });
    expect(other.json).toMatchObject({ state: 'rejected', error: { code: 'REQUEST_CONFLICT' } });
  });

  it('an expired write ID answers operation_get and result_get from its receipt', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const args = await sqlArgs(mcp, connectionId, 'INSERT INTO items (id) VALUES (40)', {
      presentation: { mode: 'headless' }
    });
    expect((await callTool(mcp, 'query_execute', args)).json).toMatchObject({ state: 'completed' });
    // The kept outcome goes, as after five minutes or a restart; no tab holds a headless run.
    app.runtime.queryRunCoordinator.forgetResults({ connectionId });
    const state = await callTool(mcp, 'operation_get', { operationId: args['operationId'] });
    expect(state.json).toMatchObject({ state: 'completed', outcome: 'success' });
    const read = await callTool(mcp, 'result_get', { operationId: args['operationId'] });
    expect(read.json.result).toMatchObject({
      writeOutcome: 'committed',
      payload: { kind: 'command', command: 'INSERT', affectedRows: '1' }
    });
    expect(await countOf('id = 40')).toBe(1);
  });
});

describe.skipIf(!up)("an assistant's write: edge cases", () => {
  it("after a restart the same call answers from the write's receipt, with both digests", async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const held = await reviewed(mcp, connectionId, 'SELECT 1');
    const draft = await draftOf(held.tabId);
    await app.caller.providerTabs.updateRequest({
      tabId: held.tabId,
      expectedRequestRevision: draft.requestRevision,
      request: { ...draft.request, text: 'INSERT INTO items (id) VALUES (50)' }
    });
    await approve(held);
    expect(await countOf('id = 50')).toBe(1);

    // The restart: a second app on the same store has a new runtime generation.
    const restarted = await createTestApp('pg-mcp-w-restart', { storePath: app.dbPath });
    try {
      await restarted.caller.mcp.updateSettings(ASK);
      const mcp2 = await restarted.connectMCP();
      const retry = await callTool(mcp2, 'query_execute', held.args);
      expect(retry.json).toMatchObject({ state: 'completed', outcome: 'success' });
      expect(JSON.stringify(retry.json)).not.toContain('new operation ID');
      const state = await callTool(mcp2, 'operation_get', { operationId: held.operationId });
      // The draft keeps the rows; the receipt names the edit and the assistant's digest.
      expect(state.json).toMatchObject({
        state: 'completed',
        review: { modifiedByUser: true, submittedDigest: await callDigest(held.args, connectionId) }
      });
      // Another request under the ID conflicts; nothing ran again.
      const other = await callTool(mcp2, 'query_execute', {
        ...held.args,
        request: { ...(held.args['request'] as object), text: 'SELECT 2' }
      });
      expect(other.json).toMatchObject({ state: 'rejected', error: { code: 'REQUEST_CONFLICT' } });
      expect(await countOf('id = 50')).toBe(1);
    } finally {
      await restarted.cleanup();
    }
  });

  it('an approved edit that makes the text destructive is refused before the claim', async () => {
    await admin('INSERT INTO sd_mcp.items (id) VALUES (60), (61) ON CONFLICT DO NOTHING');
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const held = await reviewed(mcp, connectionId, 'SELECT 1');
    expect(app.runtime.approvalBroker.get(held.approvalId)?.risk).toBe('write');
    const draft = await draftOf(held.tabId);
    await app.caller.providerTabs.updateRequest({
      tabId: held.tabId,
      expectedRequestRevision: draft.requestRevision,
      request: { ...draft.request, text: 'DELETE FROM items' }
    });
    const before = await countOf('true');
    expect(await rejection(approve(held))).toMatchObject({
      code: 'BAD_REQUEST',
      message: EDIT_MADE_DESTRUCTIVE_TEXT
    });
    expect(app.runtime.approvalBroker.get(held.approvalId)?.status).toBe('pending');
    expect(await countOf('true')).toBe(before);
  });

  it('a DELETE card does not cover an edit to a DROP: refused before the claim', async () => {
    await admin('CREATE TABLE IF NOT EXISTS sd_mcp.keep_me (id integer)');
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const held = await reviewed(mcp, connectionId, 'DELETE FROM items');
    expect(app.runtime.approvalBroker.get(held.approvalId)?.destructiveHints).toEqual([
      'every row (no WHERE)'
    ]);
    const draft = await draftOf(held.tabId);
    await app.caller.providerTabs.updateRequest({
      tabId: held.tabId,
      expectedRequestRevision: draft.requestRevision,
      request: { ...draft.request, text: 'DROP TABLE keep_me' }
    });
    expect(await rejection(approve(held))).toMatchObject({
      code: 'BAD_REQUEST',
      message: EDIT_MADE_DESTRUCTIVE_TEXT
    });
    expect(app.runtime.approvalBroker.get(held.approvalId)?.status).toBe('pending');
    expect(await admin("SELECT to_regclass('sd_mcp.keep_me') AS t")).toEqual([
      { t: 'sd_mcp.keep_me' }
    ]);
  });

  it("a plain write's receipt keeps the call digest; after a profile edit the retry conflicts", async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const args = await sqlArgs(mcp, connectionId, 'INSERT INTO items (id) VALUES (70)', {
      presentation: { mode: 'headless' }
    });
    expect((await callTool(mcp, 'query_execute', args)).json).toMatchObject({ state: 'completed' });
    const digest = await callDigest(args, connectionId);
    expect(app.runtime.writeReceipts.get(args['operationId'] as string)?.submittedDigest).toBe(
      digest
    );
    const view = await app.caller.providerProfiles.get({ connectionId });
    if (view.availability !== 'available' || view.providerId !== 'postgresql') {
      throw new Error('no profile');
    }
    await app.caller.providerProfiles.update({
      connectionId,
      expectedConfigRevision: view.configRevision,
      profile: {
        providerId: 'postgresql',
        name: view.name,
        color: view.color,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: { ...view.config, resultCap: 500 },
        secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
      }
    });
    app.runtime.queryRunCoordinator.forgetResults({ connectionId });
    const retry = await callTool(mcp, 'query_execute', args);
    expect(retry.json).toMatchObject({ state: 'rejected', error: { code: 'REQUEST_CONFLICT' } });
    expect(await countOf('id = 70')).toBe(1);
  });

  it('an approved write whose COMMIT reply is lost settles the audit as unknown, not as an error', async () => {
    const proxy = await startCommitDropProxy({
      host: '127.0.0.1',
      port: FIXTURE_SERVERS.pg18.port
    });
    try {
      const connectionId = await profile({ port: proxy.port });
      await app.caller.mcp.updateSettings(ASK);
      const mcp = await app.connectMCP();
      const held = await reviewed(mcp, connectionId, 'INSERT INTO items (id) VALUES (80)');
      await approve(held);
      expect(proxy.dropped()).toBe(true);
      expect(app.runtime.writeReceipts.get(held.operationId)?.phase).toBe('unknown');
      expect(auditOutcomes()).toContain('unknown');
      expect(auditOutcomes()).not.toContain('error');
      // The server committed it: the outcome is unknown, never "not written".
      expect(await countOf('id = 80')).toBe(1);
    } finally {
      await proxy.close();
    }
  });

  it('a DDL statement is a write: DROP TABLE always asks, with its reason', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const held = await reviewed(mcp, connectionId, 'DROP TABLE items');
    expect(app.runtime.approvalBroker.get(held.approvalId)).toMatchObject({
      risk: 'destructive',
      destructiveHints: ['DROP'],
      schema: 'sd_mcp',
      presentation: { title: expect.stringMatching(/^Run a schema change \(DROP TABLE\) on /) }
    });
  });
});
