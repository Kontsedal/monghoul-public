import { Database } from 'bun:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { sqlReviewDigest } from '@shared/providers/sql/sqlReviewDigest';
import type { QueryTab } from '@shared/types';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { setBundlePath } from '@sidecar/platform/workerPaths';
import { MCP_TOOL_OFF_TEXT } from '@sidecar/providers/run/runAuthorization';
import { callTool, newOperationId, queryArgs } from '@tests/helpers/app/mcpV2';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import {
  RD_FIXTURE_USERS,
  RD_SERVERS,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * A query review claimed after its tool was switched off runs nothing, whatever order the two
 * came in. The save of a switch rejects the reviews waiting then, but a review can still reach the
 * queue after that pass: its call passed the switch check before the switch went off. Each case
 * switches the tool off with no reject pass, as that late review meets it, and then claims. The
 * claim refuses, the review stays waiting for the user to reject, and nothing runs. One case per
 * entry that opens a query review: `query_execute` on MongoDB, on a SQL engine and on Redis, and
 * `query_explain`. PostgreSQL and ClickHouse claim through the same SQL route as SQLite.
 */

const redisUp = await redisFixtureUp();
const postgresUp = await postgresFixtureUp();
const ASK = { workspace: 'allow', appDelete: 'allow', database: 'ask' } as const;

let dir = '';
let file = '';
beforeAll(() => {
  setBundlePath(resolve(REPO_ROOT, 'src/sidecar/index.ts'));
  dir = mkdtempSync(join(tmpdir(), 'monghoul-claim-blocked-'));
  file = join(dir, 'shop.db');
  const db = new Database(file, { create: true });
  db.run('CREATE TABLE orders (id INTEGER PRIMARY KEY, total INTEGER)');
  db.run('INSERT INTO orders VALUES (1, 5)');
  db.close();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let app: TestApp;
const restoreEnv: Array<[string, string | undefined]> = [];
beforeEach(async () => {
  app = await createTestApp(`claim-blocked-${Math.random().toString(36).slice(2, 8)}`, {
    authorizeRuns: true
  });
  await app.caller.mcp.updateSettings({ enabled: true, toolPolicy: ASK });
  restoreEnv.push(['MONGHOUL_MCP_HOLD_MS', process.env['MONGHOUL_MCP_HOLD_MS']]);
  process.env['MONGHOUL_MCP_HOLD_MS'] = '20';
});
afterEach(async () => {
  for (const [name, value] of restoreEnv.reverse()) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  restoreEnv.length = 0;
  await app.runtime.redisConnections.closeAll();
  await app.cleanup();
});

/** The switch goes off with no reject pass: the late review is still waiting. */
async function switchOff(tool: string): Promise<void> {
  await app.mcpModels.mcpSettings.save({ blockedTools: [tool] });
}

type Claim = Parameters<TestApp['caller']['providerApprovals']['approveAndExecute']>[0];

/** The claim is refused with the tool's text, and the review still waits. */
async function expectRefused(claim: Claim): Promise<void> {
  const error = await rejection<{ code: string; message: string }>(
    app.caller.providerApprovals.approveAndExecute(claim)
  );
  expect(error.code).toBe('FORBIDDEN');
  expect(error.message).toBe(MCP_TOOL_OFF_TEXT);
  expect(app.runtime.approvalBroker.get(claim.approvalId)?.status).toBe('pending');
}

async function sqliteProfile(): Promise<string> {
  const view = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'sqlite',
      name: 'Shop file',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      config: { version: 1, queryTimeoutMs: 30_000, resultCap: 1000, accessMode: 'read-write' },
      file: { grant: app.grant(file, 'read'), intent: 'open' }
    }
  });
  return view.id;
}

async function postgresProfile(): Promise<string> {
  const writer = FIXTURE_ROLES.writer;
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `claim-blocked-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: '127.0.0.1',
        port: FIXTURE_SERVERS.pg18.port,
        database: FIXTURE_DATABASE,
        username: writer.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-write'
      },
      secrets: {
        password: { action: 'set', value: writer.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

/**
 * A SQL review held by `tool`, and the claim the card would send. A SQLite Explain runs nothing,
 * so it asks no review: `query_explain` holds one on PostgreSQL, whose Analyze runs the statement.
 */
async function heldSql(tool: 'query_execute' | 'query_explain', text: string): Promise<Claim> {
  const postgres = tool === 'query_explain';
  const connectionId = postgres ? await postgresProfile() : await sqliteProfile();
  const mcp = await app.connectMCP();
  const held = await callTool(mcp, tool, {
    operationId: await newOperationId(mcp),
    connectionId,
    request: {
      version: 1,
      providerId: postgres ? 'postgresql' : 'sqlite',
      kind: 'sql',
      database: postgres ? FIXTURE_DATABASE : 'main',
      schema: postgres ? 'public' : null,
      text,
      parameters: []
    },
    presentation: { mode: 'headless' },
    ...(tool === 'query_explain' ? { mode: 'analyze' } : {}),
    waitMs: 0
  });
  expect(held.json).toMatchObject({ state: 'review-required' });
  const approval = app.runtime.approvalBroker.get(held.json.approvalId);
  expect(approval?.toolName).toBe(tool);
  const tab = await app.caller.tab.get({ id: held.json.tabId });
  if (tab?.type !== 'provider-query') throw new Error('not a draft');
  return {
    tabId: tab.id,
    approvalId: held.json.approvalId,
    operationId: approval?.operationId ?? '',
    expectedDigest: await sqlReviewDigest({
      connectionId: tab.connectionId,
      configRevision: approval?.configRevision ?? 1,
      database: tab.request.database,
      schema: tab.request.schema,
      text: tab.request.text,
      resultLimit: tab.resultLimit,
      parameters: tab.request.parameters
    }),
    overrideWriteProtection: false,
    expectedRequestRevision: tab.requestRevision
  };
}

/** The app may be writing the file meanwhile, so each connection here waits for its lock. */
const WAIT_FOR_LOCK = 'PRAGMA busy_timeout = 5000';

const totalOf = () => {
  const db = new Database(file, { readonly: true });
  try {
    db.run(WAIT_FOR_LOCK);
    return (db.query('SELECT total FROM orders WHERE id = 1').get() as { total: number }).total;
  } finally {
    db.close();
  }
};

describe('a review claimed after its tool was switched off', () => {
  it('MongoDB query_execute: refused, and nothing runs', async () => {
    const connectionId = seedConnection(app, {
      name: 'claim-blocked',
      uri: 'mongodb://localhost:27025'
    });
    const mcp = await app.connectMCP();
    const held = await callTool(
      mcp,
      'query_execute',
      await queryArgs(mcp, {
        connectionId,
        dbName: 'shop',
        code: "db.collection('orders').deleteMany({ never: 'matches' })",
        waitMs: 0
      })
    );
    expect(held.json).toMatchObject({ state: 'review-required' });
    const approval = app.runtime.approvalBroker.get(held.json.approvalId);
    await switchOff('query_execute');
    const tab = (await app.caller.tab.get({ id: held.json.tabId })) as QueryTab;

    await expectRefused({
      tabId: tab.id,
      approvalId: held.json.approvalId,
      operationId: approval?.operationId ?? '',
      expectedDigest: await writeConfirmationDigest({
        connectionId: tab.connectionId,
        configRevision: approval?.configRevision ?? 1,
        database: tab.dbName,
        code: tab.code
      }),
      overrideWriteProtection: false
    });
  });

  it('SQL query_execute: refused, and the row keeps its value', async () => {
    const claim = await heldSql('query_execute', 'UPDATE orders SET total = 9 WHERE id = 1');
    await switchOff('query_execute');

    await expectRefused(claim);
    expect(totalOf()).toBe(5);
  });

  it.skipIf(!postgresUp)('SQL query_explain: refused, while query_execute stays on', async () => {
    const claim = await heldSql('query_explain', 'SELECT 1');
    await switchOff('query_explain');

    await expectRefused(claim);
  });

  it('a damaged list of tool switches refuses the claim too', async () => {
    const claim = await heldSql('query_execute', 'UPDATE orders SET total = 9 WHERE id = 1');
    app.sqlite.exec("UPDATE mcp_settings SET blocked_tools = '[' WHERE id = 1");
    await app.mcpModels.mcpSettings.init();

    await expectRefused(claim);
    expect(totalOf()).toBe(5);
  });

  it('the same claim runs while the tool is on', async () => {
    const claim = await heldSql('query_execute', 'UPDATE orders SET total = 6 WHERE id = 1');

    expect(await app.caller.providerApprovals.approveAndExecute(claim)).toMatchObject({
      state: 'accepted'
    });
    for (let i = 0; i < 300 && totalOf() !== 6; i++) await Bun.sleep(10);
    expect(totalOf()).toBe(6);
    // Back as it was for the other cases.
    const db = new Database(file);
    db.run(WAIT_FOR_LOCK);
    db.run('UPDATE orders SET total = 5 WHERE id = 1');
    db.close();
  });

  it.skipIf(!redisUp)('Redis query_execute: refused, and nothing runs', async () => {
    const profile: RedisProfileInput = {
      providerId: 'redis',
      name: `claim-blocked-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: { enabled: false },
      savePassword: true,
      config: {
        version: 1,
        host: rdFixtureHost(),
        port: RD_SERVERS.valkey8.port,
        database: 0,
        username: RD_FIXTURE_USERS.admin.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        accessMode: 'read-write',
        keySeparator: ':',
        scanCount: 500,
        databaseFilter: 'with-keys'
      },
      secrets: {
        password: { action: 'set', value: RD_FIXTURE_USERS.admin.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    };
    const { id: connectionId } = await app.caller.providerProfiles.create({ profile });
    const mcp = await app.connectMCP();
    const operationId = await newOperationId(mcp);
    const held = await callTool(mcp, 'query_execute', {
      operationId,
      connectionId,
      request: { version: 1, providerId: 'redis', kind: 'command', database: '0', text: 'DBSIZE' },
      waitMs: 0
    });
    expect(held.json).toMatchObject({ state: 'review-required', operationId });
    const [approval] = await app.caller.mcp.listPendingApprovals();
    if (!approval) throw new Error('no review');
    await switchOff('query_execute');
    const saved = await app.caller.providerProfiles.get({ connectionId });

    await expectRefused({
      tabId: held.json.tabId,
      approvalId: approval.id,
      operationId,
      expectedDigest: await writeConfirmationDigest({
        connectionId,
        configRevision: saved.configRevision,
        database: '0',
        code: 'DBSIZE'
      }),
      overrideWriteProtection: false,
      expectedRequestRevision: 1
    });
  });
});
