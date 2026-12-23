import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { MCP_RESULT_BUDGET_BYTES } from '@shared/providers/resultEnvelope';
import { tabularOf } from '@shared/providers/sql/sqlResult';
import { sqlReviewDigest } from '@shared/providers/sql/sqlReviewDigest';
import { runLabelOf } from '@sidecar/providers/postgresql/run/postgresqlRunIdentity';
import { providerRegistry } from '@sidecar/providers/providerRegistry';
import { OperationRegistry } from '@sidecar/providers/run/operationRegistry';
import { createOperationResults } from '@sidecar/providers/run/operationResults';
import { EDIT_WRITES_READ_ONLY_TEXT } from '@sidecar/providers/sql/sqlApprovals';
import { forgetProviderResult } from '@sidecar/workspace/tabs/providerSessionResults';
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

/**
 * MCP reads of PostgreSQL work over the fixture: the result of a run the user started, by its
 * operation ID, while the run's outcome is kept, after it is gone, with rows kept off disk, and
 * within the 1 MiB budget; and the draft through the tab tools. The cases make no object on the
 * fixture.
 */

const up = await postgresFixtureUp();
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;
const nextId = () => `op-mcp-read-${RUN}-${++operations}`;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-mcp-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(
  options: {
    storeResultDocs?: 'on' | 'off';
    config?: Partial<PostgresqlConfig>;
    savePassword?: boolean;
  } = {}
): Promise<string> {
  const savePassword = options.savePassword ?? true;
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `mcp-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: options.storeResultDocs ?? null,
      writeProtection: null,
      savePassword,
      config: {
        version: 1,
        host: '127.0.0.1',
        port: FIXTURE_SERVERS.pg18.port,
        database: FIXTURE_DATABASE,
        username: FIXTURE_ROLES.reader.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only',
        ...options.config
      },
      secrets: {
        password: savePassword
          ? { action: 'set', value: FIXTURE_ROLES.reader.password, persist: true }
          : { action: 'keep' },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

/** A draft that ran `text` as the user, and the operation of that run. */
async function ranDraft(
  connectionId: string,
  text: string
): Promise<{ tab: ProviderQueryTab; operationId: string }> {
  const tab = await app.caller.providerTabs.create({
    connectionId,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: null,
      text,
      parameters: []
    }
  });
  const operationId = nextId();
  const answer = await app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId
  });
  expect(answer.status).toBe('success');
  return { tab, operationId };
}

/** A reader over the same store with an empty registry: what a new process would see. */
const afterRestart = () =>
  createOperationResults({
    queryRunCoordinator: { registry: new OperationRegistry(), runningTarget: () => undefined },
    workspaceModel: app.mcpModels.workspaceModel
  });

describe.skipIf(!up)('MCP reads a PostgreSQL run the user started', () => {
  it('reads it by its operation ID through tab_get, operation_get and result_get', async () => {
    const connectionId = await profile();
    const { tab, operationId } = await ranDraft(
      connectionId,
      "SELECT 1::int8 AS id, 'a'::text AS id, NULL::text AS empty"
    );
    const mcp = await app.connectMCP();

    const workspace = await callTool(mcp, 'workspace_get');
    expect(workspace.json.tabs[tab.id]).toMatchObject({ latestOperationId: operationId });

    const got = await callTool(mcp, 'tab_get', { tabId: tab.id });
    expect(got.json).toMatchObject({ type: 'provider-query', latestOperationId: operationId });
    expect(got.json.result).toBeUndefined();

    const state = await callTool(mcp, 'operation_get', { operationId });
    expect(state.json).toMatchObject({
      state: 'completed',
      outcome: 'success',
      payloadAvailability: 'live',
      tabId: tab.id
    });

    const read = await callTool(mcp, 'result_get', { operationId });
    expect(read.isError).toBe(false);
    expect(read.json).toMatchObject({
      apiVersion: 2,
      operationId,
      providerId: 'postgresql',
      payloadAvailability: 'live',
      projection: { complete: true }
    });
    const payload = read.json.result;
    expect(payload).toMatchObject({ version: 1, providerId: 'postgresql', status: 'success' });
    // Two columns of one name stay two columns, and values keep their exact text.
    expect(
      payload.payload.columns.map((c: { id: string; name: string }) => [c.id, c.name])
    ).toEqual([
      ['c0', 'id'],
      ['c1', 'id'],
      ['c2', 'empty']
    ]);
    expect(payload.payload.rows).toEqual([['1', 'a', null]]);
  });

  it('reads the stored result after the outcome is gone, and nothing for a run it replaced', async () => {
    const connectionId = await profile();
    const first = await ranDraft(connectionId, 'SELECT 41 AS n');
    const reader = afterRestart();
    const stored = await reader.read(first.operationId);
    expect(stored).toMatchObject({
      kind: 'available',
      providerId: 'postgresql',
      payloadAvailability: 'stored',
      status: 'success',
      target: { connectionId, database: FIXTURE_DATABASE, tabId: first.tab.id }
    });

    const tab = await app.caller.tab.get({ id: first.tab.id });
    if (tab?.type !== 'provider-query') throw new Error('expected the draft');
    const second = nextId();
    await app.caller.providerTabs.execute({
      tabId: tab.id,
      expectedRequestRevision: tab.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId: second
    });
    expect(await reader.read(first.operationId)).toEqual({
      kind: 'unknown',
      operationId: first.operationId
    });
    expect(await reader.read(second)).toMatchObject({ payloadAvailability: 'stored' });
  });

  it('answers live from the session, then suppressed, when the profile keeps rows off disk', async () => {
    const connectionId = await profile({ storeResultDocs: 'off' });
    const { tab, operationId } = await ranDraft(connectionId, 'SELECT 7 AS n');
    const reader = afterRestart();
    const live = await reader.read(operationId);
    expect(live).toMatchObject({ kind: 'available', payloadAvailability: 'live' });
    expect(
      live.kind === 'available' && live.providerId === 'postgresql' && tabularOf(live.result)?.rows
    ).toEqual([['7']]);

    forgetProviderResult(tab.id);
    const suppressed = await reader.read(operationId);
    expect(suppressed).toMatchObject({
      kind: 'available',
      payloadAvailability: 'suppressed',
      status: 'success'
    });
    if (suppressed.kind !== 'available') throw new Error('expected a result');
    expect(reader.envelope(suppressed)).toEqual({
      apiVersion: 2,
      operationId,
      providerId: 'postgresql',
      payloadAvailability: 'suppressed',
      projection: { complete: false }
    });
  });

  it('keeps whole rows within the MCP budget, and the run keeps every row', async () => {
    const connectionId = await profile();
    const { operationId } = await ranDraft(
      connectionId,
      "SELECT g AS n, repeat('x', 2000) AS pad FROM generate_series(1, 1000) AS g"
    );
    const mcp = await app.connectMCP();
    const read = await callTool(mcp, 'result_get', { operationId });
    expect(Buffer.byteLength(read.text, 'utf8')).toBeLessThan(MCP_RESULT_BUDGET_BYTES);
    expect(read.json.projection).toMatchObject({ complete: false, reason: 'output-limit' });
    const kept = read.json.result.payload.rows as string[][];
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length + read.json.projection.omittedItems).toBe(1000);
    expect(kept[0]).toEqual(['1', 'x'.repeat(2000)]);
    // The payload still says how the run ended; the projection says what this answer left out.
    expect(read.json.result.payload.completeness).toMatchObject({ rowsComplete: true });
    const own = await app.runtime.operationResults.read(operationId);
    expect(
      own.kind === 'available' &&
        own.providerId === 'postgresql' &&
        tabularOf(own.result)?.rows.length
    ).toBe(1000);
  });

  it('refuses a run on a database out of scope, by its operation ID', async () => {
    const connectionId = await profile();
    const { operationId } = await ranDraft(connectionId, 'SELECT 1');
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['another'] }] }
    });
    const mcp = await app.connectMCP();
    for (const name of ['result_get', 'operation_get']) {
      const answer = await callTool(mcp, name, { operationId });
      expect({ name, isError: answer.isError }).toEqual({ name, isError: true });
      expect(answer.text).toContain('Out of MCP scope');
    }
  });
});

describe.skipIf(!up)('MCP discovers PostgreSQL', () => {
  it('lists the provider with its catalog, and the profile by its safe fields', async () => {
    const connectionId = await profile();
    const mcp = await app.connectMCP();
    const info = await callTool(mcp, 'server_info');
    expect(info.json.providers).toContainEqual(
      expect.objectContaining({ id: 'postgresql', features: ['catalog', 'databaseMap'] })
    );
    const profiles = await callTool(mcp, 'profile_list');
    const listed = (profiles.json as Array<Record<string, unknown>>).find(
      (row) => row['id'] === connectionId
    );
    expect(listed).toMatchObject({ id: connectionId, providerId: 'postgresql' });
    expect(JSON.stringify(listed)).not.toContain(FIXTURE_ROLES.reader.password);
  });

  it('lists databases, schemas and objects with locators, and describes a table', async () => {
    const connectionId = await profile();
    const mcp = await app.connectMCP();
    const databases = await callTool(mcp, 'resource_list', { connectionId });
    expect(databases.isError).toBe(false);
    expect(databases.json.items.map((item: { name: string }) => item.name)).toContain(
      FIXTURE_DATABASE
    );
    const schemas = await callTool(mcp, 'resource_list', {
      connectionId,
      dbName: FIXTURE_DATABASE
    });
    const schemaNames = schemas.json.items.map((item: { name: string }) => item.name);
    expect(schemaNames).toEqual(expect.arrayContaining(['public', 'sales', 'a.b', 'MiXeD']));
    // No system schema unless asked.
    expect(schemaNames).not.toContain('information_schema');
    const objects = await callTool(mcp, 'resource_list', {
      connectionId,
      dbName: FIXTURE_DATABASE,
      schema: 'sales'
    });
    const orders = objects.json.items.find(
      (item: { name: string; kind: string }) => item.name === 'orders' && item.kind === 'table'
    );
    expect(orders.locator).toEqual({
      version: 1,
      providerId: 'postgresql',
      kind: 'table',
      database: FIXTURE_DATABASE,
      schema: 'sales',
      name: 'orders'
    });
    const described = await callTool(mcp, 'resource_describe', {
      connectionId,
      locator: orders.locator
    });
    expect(described.isError).toBe(false);
    expect(described.json).toMatchObject({ kind: 'table', providerId: 'postgresql' });
    expect(JSON.stringify(described.json.description)).toContain('region');
    // A database by its name alone answers its PostgreSQL locator, with no server read.
    const database = await callTool(mcp, 'resource_describe', {
      connectionId,
      dbName: FIXTURE_DATABASE
    });
    expect(database.json).toMatchObject({
      kind: 'database',
      providerId: 'postgresql',
      locator: { kind: 'database', database: FIXTURE_DATABASE }
    });
    // An empty name never reaches the driver, which would take the server's default database.
    for (const args of [{ dbName: '' }, { dbName: FIXTURE_DATABASE, schema: '' }]) {
      const empty = await callTool(mcp, 'resource_list', { connectionId, ...args });
      expect(empty.isError).toBe(true);
      expect(empty.text).toContain('must not be empty');
    }
    // A schema needs its database, and a locator's database is the call's database.
    const noDb = await callTool(mcp, 'resource_list', { connectionId, schema: 'sales' });
    expect(noDb.isError).toBe(true);
    const otherDb = await callTool(mcp, 'resource_describe', {
      connectionId,
      dbName: 'postgres',
      locator: orders.locator
    });
    expect(otherDb.isError).toBe(true);
    expect(otherDb.text).toContain("dbName must be the locator's database");
  });

  it('answers CAPABILITY_UNAVAILABLE for a MongoDB tool on a PostgreSQL connection', async () => {
    const connectionId = await profile();
    const mcp = await app.connectMCP();
    const answer = await callTool(mcp, 'mongodb_index_list', {
      connectionId,
      dbName: FIXTURE_DATABASE,
      collectionName: 'orders'
    });
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain('CAPABILITY_UNAVAILABLE');
  });

  it('pins and unpins an object by its locator, and lists the pin', async () => {
    const connectionId = await profile();
    const mcp = await app.connectMCP();
    const locator = {
      version: 1,
      providerId: 'postgresql',
      kind: 'table',
      database: FIXTURE_DATABASE,
      schema: 'public',
      name: 'orders'
    };
    const pinArgs = { connectionId, dbName: FIXTURE_DATABASE, locator };
    const pin = await callTool(mcp, 'pin_set', { ...pinArgs, pinned: true });
    expect(pin.json).toEqual({ pinned: true, changed: true });
    const again = await callTool(mcp, 'pin_set', { ...pinArgs, pinned: true });
    expect(again.json).toEqual({ pinned: true, changed: false });
    const listed = await callTool(mcp, 'pin_list');
    expect(listed.json).toContainEqual(
      expect.objectContaining({ connectionId, providerId: 'postgresql', locator })
    );
    // A build with no PostgreSQL lists none of its pins.
    const has = providerRegistry.has.bind(providerRegistry);
    const without = spyOn(providerRegistry, 'has').mockImplementation(
      (id: string) => id !== 'postgresql' && has(id)
    );
    try {
      const hidden = await callTool(mcp, 'pin_list');
      expect(JSON.stringify(hidden.json)).not.toContain('postgresql');
    } finally {
      without.mockRestore();
    }
    // A pin's dbName must be its locator's database; a collectionName is MongoDB's.
    const wrong = await callTool(mcp, 'pin_set', { ...pinArgs, dbName: 'another', pinned: false });
    expect(wrong.isError).toBe(true);
    const named = await callTool(mcp, 'pin_set', {
      connectionId,
      dbName: FIXTURE_DATABASE,
      collectionName: 'orders',
      pinned: true
    });
    expect(named.isError).toBe(true);
    const unpin = await callTool(mcp, 'pin_set', { ...pinArgs, pinned: false });
    expect(unpin.json).toEqual({ pinned: false, changed: true });
  });

  it('opens a SQL draft with no run and saves its SQL by its revision', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    const mcp = await app.connectMCP();
    const opened = await callTool(mcp, 'workspace_open', {
      connectionId,
      dbName: FIXTURE_DATABASE,
      code: 'SELECT 1',
      schema: 'sales',
      title: 'From MCP'
    });
    expect(opened.isError).toBe(false);
    expect(opened.json).toMatchObject({
      type: 'provider-query',
      origin: 'mcp',
      title: 'From MCP',
      requestRevision: 1,
      request: { database: FIXTURE_DATABASE, schema: 'sales', text: 'SELECT 1' }
    });
    const tabId = opened.json.id as string;
    expect((await app.caller.tab.get({ id: tabId }))?.type).toBe('provider-query');
    expect(app.operationsModel.getAll().some((op) => op.tabId === tabId)).toBe(false);

    const saved = await callTool(mcp, 'workspace_update', {
      tabId,
      code: 'SELECT 2',
      expectedRevision: 1
    });
    expect(saved.json).toEqual({ updated: true, revision: 2 });
    const stale = await callTool(mcp, 'workspace_update', {
      tabId,
      code: 'SELECT 3',
      expectedRevision: 1
    });
    expect(stale.isError).toBe(true);
    expect(stale.json).toMatchObject({
      code: 'REQUEST_CONFLICT',
      revision: 2,
      currentCode: 'SELECT 2'
    });
    const tab = await app.caller.tab.get({ id: tabId });
    expect(tab?.type === 'provider-query' && tab.request.text).toBe('SELECT 2');
  });

  it('tab_get and workspace_get show a saved parameter name and no value', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    const draft = await app.caller.providerTabs.create({
      connectionId,
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: FIXTURE_DATABASE,
        schema: null,
        text: 'SELECT $1::text',
        parameters: [{ name: '1', typeOid: null, text: 'typed-secret' }]
      }
    });
    const mcp = await app.connectMCP();
    const tab = await callTool(mcp, 'tab_get', { tabId: draft.id });
    expect(tab.isError).toBe(false);
    expect(tab.json.request.parameters).toEqual([{ name: '1', typeOid: null }]);
    const workspace = await callTool(mcp, 'workspace_get', {});
    expect(JSON.stringify(workspace.json)).not.toContain('typed-secret');
    expect(JSON.stringify(tab.json)).not.toContain('typed-secret');
  });

  it("an assistant's values bind as data; a new text over the user's draft clears the user's values", async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const withValues = async (text: string, parameters: unknown[]) => {
      const args = await sqlArgs(mcp, connectionId, text, {
        presentation: { mode: 'headless' }
      });
      return { ...args, request: { ...(args['request'] as object), parameters } };
    };
    // A value with a quote binds as data and comes back as it was sent.
    const read = await callTool(
      mcp,
      'query_execute',
      await withValues('SELECT $1::text AS v, $2::int + 1 AS n', [
        { typeOid: null, text: "it's; DROP TABLE x" },
        { typeOid: null, text: '41' }
      ])
    );
    expect(read.json).toMatchObject({ state: 'completed' });
    expect(read.json.result.result.payload.rows).toEqual([["it's; DROP TABLE x", '42']]);
    // The assistant's own value stays in the error it reads: it sent it.
    const failed = await callTool(
      mcp,
      'query_execute',
      await withValues('SELECT $1::int', [{ typeOid: null, text: 'abc' }])
    );
    expect(JSON.stringify(failed.json)).toContain('abc');
    // The user's draft with a typed value; the assistant's new text clears it.
    const draft = await app.caller.providerTabs.create({
      connectionId,
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: FIXTURE_DATABASE,
        schema: null,
        text: 'SELECT $1::int',
        parameters: [{ name: '1', typeOid: null, text: '7' }]
      }
    });
    const same = await callTool(mcp, 'workspace_update', {
      tabId: draft.id,
      code: 'SELECT $1::int',
      expectedRevision: draft.requestRevision
    });
    expect(same.isError).toBe(false);
    const kept = await app.caller.tab.get({ id: draft.id });
    expect(kept?.type === 'provider-query' && kept.request.parameters).toEqual([
      { name: '1', typeOid: null, text: '7' }
    ]);
    const changed = await callTool(mcp, 'workspace_update', {
      tabId: draft.id,
      code: 'SELECT $1::text',
      expectedRevision: same.json.revision
    });
    expect(changed.isError).toBe(false);
    const cleared = await app.caller.tab.get({ id: draft.id });
    expect(cleared?.type === 'provider-query' && cleared.request.parameters).toEqual([]);
  });

  it('a database allowlist refuses a dblink read, which reaches another database', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings({
      ...NO_REVIEW,
      scope: { mode: 'selected', connections: [{ connectionId, databases: [FIXTURE_DATABASE] }] }
    });
    const mcp = await app.connectMCP();
    const refused = await callTool(
      mcp,
      'query_execute',
      await sqlArgs(
        mcp,
        connectionId,
        "SELECT * FROM dblink('dbname=other', 'SELECT 1') AS t(a int)"
      )
    );
    expect(refused.json).toMatchObject({ state: 'rejected', error: { code: 'OUT_OF_SCOPE' } });
    const own = await callTool(
      mcp,
      'query_execute',
      await sqlArgs(mcp, connectionId, 'SELECT 1 AS one')
    );
    expect(own.json).toMatchObject({ state: 'completed' });
  });

  it('an allowlist of some databases refuses a read of every session, also after an edit', async () => {
    const connectionId = await profile();
    const some = {
      mode: 'selected' as const,
      connections: [{ connectionId, databases: [FIXTURE_DATABASE] }]
    };
    await app.caller.mcp.updateSettings({ ...NO_REVIEW, scope: some });
    const mcp = await app.connectMCP();
    for (const [text, name] of [
      ['SELECT pid, query FROM pg_stat_activity', 'pg_stat_activity'],
      ['SELECT count(*) FROM pg_catalog.pg_stat_activity', 'pg_stat_activity'],
      ['SELECT * FROM pg_stat_get_activity(NULL)', 'pg_stat_get_activity'],
      // The extension's view: refused before the server says whether it is there.
      ['SELECT query FROM pg_stat_statements', 'pg_stat_statements'],
      ['SELECT pg_stat_statements_reset()', 'pg_stat_statements_reset']
    ] as const) {
      const answer = await callTool(mcp, 'query_execute', await sqlArgs(mcp, connectionId, text));
      expect({ text, json: answer.json }).toMatchObject({
        text,
        json: {
          state: 'rejected',
          error: {
            code: 'OUT_OF_SCOPE',
            message: `${name} reads the whole server, every database included. An assistant runs it only with access to every database of this connection.`
          }
        }
      });
    }
    // The approval asks again of the edited text: the review waits and nothing runs.
    await app.caller.mcp.updateSettings({ ...ASK, scope: some });
    const held = await reviewed(mcp, connectionId, 'SELECT 1 AS one');
    const draft = await draftOf(held.tabId);
    const saved = await app.caller.providerTabs.updateRequest({
      tabId: held.tabId,
      expectedRequestRevision: draft.requestRevision,
      request: { ...draft.request, text: 'SELECT query FROM pg_stat_activity' }
    });
    expect(saved).toMatchObject({ status: 'saved' });
    const refused = await rejection(approveDraft(held));
    expect(refused).toMatchObject({
      code: 'FORBIDDEN',
      message:
        'pg_stat_activity reads the whole server, every database included. An assistant runs it only with access to every database of this connection.'
    });
    expect(app.runtime.approvalBroker.get(held.approvalId)?.status).toBe('pending');
    // With every database of the connection, the read runs.
    await app.caller.mcp.updateSettings({
      ...NO_REVIEW,
      scope: { mode: 'selected', connections: [{ connectionId, databases: null }] }
    });
    const open = await callTool(
      mcp,
      'query_execute',
      await sqlArgs(mcp, connectionId, 'SELECT count(*) AS n FROM pg_stat_activity')
    );
    expect(open.json).toMatchObject({ state: 'completed', outcome: 'success' });
  });

  it('keeps discovery and objects of a database out of scope out', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['another'] }] }
    });
    const mcp = await app.connectMCP();
    const databases = await callTool(mcp, 'resource_list', { connectionId });
    expect(databases.json.items.map((item: { name: string }) => item.name)).not.toContain(
      FIXTURE_DATABASE
    );
    const schemas = await callTool(mcp, 'resource_list', {
      connectionId,
      dbName: FIXTURE_DATABASE
    });
    expect(schemas.text).toContain('Out of MCP scope');
    // A locator names its database: the scope reads it when no dbName is given.
    const described = await callTool(mcp, 'resource_describe', {
      connectionId,
      locator: {
        version: 1,
        providerId: 'postgresql',
        kind: 'table',
        database: FIXTURE_DATABASE,
        schema: 'public',
        name: 'orders'
      }
    });
    expect(described.text).toContain('Out of MCP scope');
    const opened = await callTool(mcp, 'workspace_open', {
      connectionId,
      dbName: FIXTURE_DATABASE,
      code: 'SELECT 1'
    });
    expect(opened.text).toContain('Out of MCP scope');
  });
});

/** The policy that runs a query with no review. */
const NO_REVIEW = {
  toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
} as const;

type Mcp = Awaited<ReturnType<TestApp['connectMCP']>>;

/** `query_execute`'s arguments for a PostgreSQL read. */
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
      schema: null,
      text,
      parameters: []
    },
    ...extra
  };
}

describe.skipIf(!up)('query_execute runs a PostgreSQL read', () => {
  it('runs a read in a draft the user can watch, and answers its result', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const args = await sqlArgs(
      mcp,
      connectionId,
      "SELECT 12345678901234567890::numeric AS big, 'x' AS t;",
      {
        presentation: { mode: 'tab', title: 'Big' }
      }
    );
    const answer = await callTool(mcp, 'query_execute', args);
    expect(answer.isError).toBe(false);
    expect(answer.json).toMatchObject({ state: 'completed', outcome: 'success' });
    const tabId = answer.json.tabId as string;
    expect(answer.json.result).toMatchObject({
      providerId: 'postgresql',
      payloadAvailability: 'live'
    });
    expect(answer.json.result.result.payload.rows).toEqual([['12345678901234567890', 'x']]);
    const tab = await app.caller.tab.get({ id: tabId });
    expect(tab).toMatchObject({ type: 'provider-query', origin: 'mcp', title: 'Big' });
    // The draft shows the run's result as its current result.
    expect(
      tab?.type === 'provider-query' &&
        tab.result &&
        'operationId' in tab.result &&
        tab.result.operationId
    ).toBe(args['operationId'] as string);
    // The draft is at revision 1, and the run read it: the result is current, not previous.
    expect(
      tab?.type === 'provider-query' && tab.result && 'requestRevision' in tab.result
        ? tab.result.requestRevision
        : undefined
    ).toBe(1);
    // A retry of the ID answers the same draft and opens no second one.
    const again = await callTool(mcp, 'query_execute', args);
    expect(again.json).toMatchObject({ state: 'completed' });
    expect(again.json.tabId ?? tabId).toBe(tabId);
    const drafts = Object.values((await app.caller.workspace.get()).tabs).filter(
      (row) => row.type === 'provider-query'
    );
    expect(drafts).toHaveLength(1);
    const log = app.sqlite
      .query('SELECT origin, provider_id FROM operation_logs WHERE operation_id = ?')
      .get(args['operationId'] as string) as { origin: string; provider_id: string } | null;
    expect(log).toEqual({ origin: 'mcp', provider_id: 'postgresql' });
  });

  it('runs a read with no tab, and a retry of its ID answers the same run', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const before = Object.keys((await app.caller.workspace.get()).tabs).length;
    const args = await sqlArgs(mcp, connectionId, 'SELECT 1 AS one', {
      presentation: { mode: 'headless' }
    });
    const answer = await callTool(mcp, 'query_execute', args);
    expect(answer.json).toMatchObject({ state: 'completed', outcome: 'success' });
    expect(answer.json.tabId).toBeUndefined();
    const again = await callTool(mcp, 'query_execute', args);
    expect(again.json).toMatchObject({ state: 'completed', operationId: args['operationId'] });
    expect(Object.keys((await app.caller.workspace.get()).tabs).length).toBe(before);
    // Another text under the same ID is another request.
    const other = await callTool(mcp, 'query_execute', {
      ...args,
      request: { ...(args['request'] as object), text: 'SELECT 2' }
    });
    expect(other.json).toMatchObject({ state: 'rejected', error: { code: 'REQUEST_CONFLICT' } });
    // Another text that selects the same statement is another request too.
    const same = await callTool(mcp, 'query_execute', {
      ...args,
      request: { ...(args['request'] as object), text: '   SELECT 1 AS one' }
    });
    expect(same.json).toMatchObject({ state: 'rejected', error: { code: 'REQUEST_CONFLICT' } });
    // A retry after the policy turned to review answers the run it was.
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' }
    });
    const retried = await callTool(mcp, 'query_execute', args);
    expect(retried.json).toMatchObject({ state: 'completed', operationId: args['operationId'] });
  });

  it('keeps no edit snapshot for a read with no tab', async () => {
    const connectionId = await profile({ config: { accessMode: 'read-write' } });
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const args = await sqlArgs(mcp, connectionId, 'SELECT * FROM fixture_info', {
      presentation: { mode: 'headless' }
    });
    const answer = await callTool(mcp, 'query_execute', args);
    expect(answer.json).toMatchObject({ state: 'completed', outcome: 'success' });
    expect(
      app.runtime.postgresqlEditSnapshots.snapshot(args['operationId'] as string)
    ).toBeUndefined();
  });

  it('answers accepted with no wait, then the operation and its result', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const args = await sqlArgs(mcp, connectionId, 'SELECT pg_sleep(0.3), 7 AS n', {
      presentation: { mode: 'headless' },
      waitMs: 0
    });
    const answer = await callTool(mcp, 'query_execute', args);
    expect(answer.json).toMatchObject({ state: 'accepted', operationId: args['operationId'] });
    const deadline = Date.now() + 10_000;
    let state = '';
    while (Date.now() < deadline) {
      state = (await callTool(mcp, 'operation_get', { operationId: args['operationId'] })).json
        .state;
      if (state === 'completed') break;
      await Bun.sleep(50);
    }
    expect(state).toBe('completed');
    const read = await callTool(mcp, 'result_get', { operationId: args['operationId'] });
    expect(read.json.result.payload.rows).toEqual([['', '7']]);
  });

  it('refuses a write on a read-only profile, two statements, an empty text and a missing value before any run', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const cases: Array<[string, unknown[], string]> = [
      // The read profile is read-only: a write is refused before any review.
      ['DELETE FROM write_target WHERE false', [], 'WRITE_DISABLED'],
      ['SELECT 1; SELECT 2', [], 'MULTIPLE_STATEMENTS'],
      ['  -- nothing\n', [], 'EMPTY_QUERY'],
      ['SELECT $1', [], 'STATEMENT_NOT_SUPPORTED'],
      // An assistant sends values; a gap in the numbers is still refused.
      ['SELECT $2', [{ typeOid: null, text: '1' }], 'STATEMENT_NOT_SUPPORTED']
    ];
    for (const [text, parameters, code] of cases) {
      const args = await sqlArgs(mcp, connectionId, text);
      (args['request'] as { parameters: unknown[] }).parameters = parameters;
      const answer = await callTool(mcp, 'query_execute', args);
      expect({ text, state: answer.json.state, code: answer.json.error?.code }).toEqual({
        text,
        state: 'rejected',
        code
      });
      expect(
        app.runtime.queryRunCoordinator.registry.lookup(args['operationId'] as string).kind
      ).toBe('unknown');
    }
  });

  it('refuses a MongoDB request on a PostgreSQL connection, and a database out of scope', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const mismatch = await callTool(mcp, 'query_execute', {
      operationId: await newOperationId(mcp),
      connectionId,
      request: {
        version: 1,
        providerId: 'mongodb',
        kind: 'javascript',
        database: FIXTURE_DATABASE,
        text: 'db.x.find()'
      }
    });
    expect(mismatch.json).toMatchObject({
      state: 'rejected',
      error: { code: 'PROVIDER_MISMATCH' }
    });
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['another'] }] }
    });
    const scoped = await app.connectMCP();
    const denied = await callTool(
      scoped,
      'query_execute',
      await sqlArgs(scoped, connectionId, 'SELECT 1')
    );
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('Out of MCP scope');
  });

  it('answers PASSWORD_REQUIRED for a profile that saves no password, before any run', async () => {
    const connectionId = await profile({ savePassword: false });
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const args = await sqlArgs(mcp, connectionId, 'SELECT 1');
    const answer = await callTool(mcp, 'query_execute', args);
    expect(answer.json).toMatchObject({
      state: 'rejected',
      error: { code: 'PASSWORD_REQUIRED' }
    });
    expect(
      app.runtime.queryRunCoordinator.registry.lookup(args['operationId'] as string).kind
    ).toBe('unknown');
  });

  it('keeps the row cap, refuses one out of range, and stops a run by operation_cancel', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const capped = await callTool(
      mcp,
      'query_execute',
      await sqlArgs(mcp, connectionId, 'SELECT g FROM generate_series(1, 50) AS g', {
        limits: { resultLimit: 5 },
        presentation: { mode: 'headless' }
      })
    );
    expect(capped.json.result.result.payload.rows).toHaveLength(5);
    expect(capped.json.result.result.payload.completeness).toMatchObject({
      rowsComplete: false,
      reason: 'row-limit'
    });
    const tooMany = await callTool(
      mcp,
      'query_execute',
      await sqlArgs(mcp, connectionId, 'SELECT 1', { limits: { resultLimit: 10_001 } })
    );
    expect(tooMany.json).toMatchObject({ state: 'rejected', error: { code: 'INVALID_REQUEST' } });

    const slow = await sqlArgs(mcp, connectionId, 'SELECT pg_sleep(30)', {
      presentation: { mode: 'headless' },
      waitMs: 0
    });
    expect((await callTool(mcp, 'query_execute', slow)).json.state).toBe('accepted');
    await untilRunning(slow['operationId'] as string);
    const cancel = await callTool(mcp, 'operation_cancel', { operationId: slow['operationId'] });
    expect(cancel.isError).toBe(false);
    const deadline = Date.now() + 10_000;
    let state: Record<string, unknown> = {};
    while (Date.now() < deadline) {
      state = (await callTool(mcp, 'operation_get', { operationId: slow['operationId'] })).json;
      if (state['state'] === 'completed') break;
      await Bun.sleep(50);
    }
    expect(state).toMatchObject({ state: 'completed', outcome: 'cancelled' });
  });

  it('ends a run past the profile query timeout as an error', async () => {
    const connectionId = await profile({ config: { queryTimeoutMs: 1000 } });
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const answer = await callTool(
      mcp,
      'query_execute',
      await sqlArgs(mcp, connectionId, 'SELECT pg_sleep(5)', {
        presentation: { mode: 'headless' }
      })
    );
    expect(answer.json).toMatchObject({ state: 'completed', outcome: 'error' });
    expect(answer.json.result.result.error.code).toBe('QUERY_TIMEOUT');
  });
});

/** Waits until the run's statement is active on its server: by its label, never by time. */
async function untilRunning(operationId: string): Promise<void> {
  const client = new pg.Client(fixtureConfig('pg18', 'admin'));
  await client.connect();
  try {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const { rows } = await client.query(
        "SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND state = 'active' AND query LIKE 'SELECT pg_sleep%'",
        [runLabelOf(operationId)]
      );
      if (rows.length > 0) return;
      await Bun.sleep(20);
    }
    throw new Error(`the run ${operationId} never became active`);
  } finally {
    await client.end();
  }
}

/** The policy that sends every query to the user's review. */
const ASK = { toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'ask' } } as const;

/** The draft of a review, as the user sees it now. */
async function draftOf(tabId: string): Promise<ProviderQueryTab> {
  const tab = await app.caller.tab.get({ id: tabId });
  if (tab?.type !== 'provider-query') throw new Error(`not a draft: ${tab?.type}`);
  return tab;
}

/** Approves a review the way the card does, and waits for the run to settle the review. */
async function approveDraft(
  held: { approvalId: string; tabId: string },
  over: { expectedDigest?: string; expectedRequestRevision?: number } = {}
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
    resultLimit: tab.resultLimit,
    // The card's digest holds the draft's values.
    parameters: tab.request.parameters
  });
  const accepted = await app.caller.providerApprovals.approveAndExecute({
    tabId: held.tabId,
    approvalId: held.approvalId,
    operationId: approval?.operationId ?? '',
    expectedDigest: over.expectedDigest ?? digest,
    overrideWriteProtection: false,
    expectedRequestRevision: over.expectedRequestRevision ?? tab.requestRevision
  });
  for (let i = 0; i < 300 && broker.get(held.approvalId)?.status === 'executing'; i++) {
    await Bun.sleep(10);
  }
  return accepted;
}

/** A query that waits for the user's review: its answer, its approval and its draft. */
async function reviewed(mcp: Mcp, connectionId: string, text: string, parameters: unknown[] = []) {
  const args = await sqlArgs(mcp, connectionId, text, { waitMs: 0 });
  (args['request'] as { parameters: unknown[] }).parameters = parameters;
  const answer = await callTool(mcp, 'query_execute', args);
  expect(answer.json).toMatchObject({ state: 'review-required' });
  return {
    args,
    operationId: args['operationId'] as string,
    approvalId: answer.json.approvalId as string,
    tabId: answer.json.tabId as string
  };
}

describe.skipIf(!up)("the review of an assistant's PostgreSQL read", () => {
  it('the review draft holds the values, and the approval binds them', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const held = await reviewed(mcp, connectionId, 'SELECT $1::int * 2 AS doubled', [
      { typeOid: null, text: '21' }
    ]);
    // The strip of the review draft shows the value the assistant sent.
    const draft = await draftOf(held.tabId);
    expect(draft.request.parameters).toEqual([{ typeOid: null, text: '21' }]);
    await approveDraft(held);
    const read = await callTool(mcp, 'result_get', { operationId: held.operationId });
    expect(read.json.result.payload.rows).toEqual([['42']]);
    const state = await callTool(mcp, 'operation_get', { operationId: held.operationId });
    expect(state.json.review).toMatchObject({ modifiedByUser: false });
  });

  it('opens the request in a draft with no run, and the approval runs it under its ID', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const held = await reviewed(mcp, connectionId, 'SELECT 41 + 1 AS answer');
    const draft = await draftOf(held.tabId);
    expect(draft).toMatchObject({
      origin: 'mcp',
      title: 'MCP Query (Review)',
      request: { text: 'SELECT 41 + 1 AS answer' }
    });
    expect(draft.result).toBeUndefined();
    expect(
      (await callTool(mcp, 'operation_get', { operationId: held.operationId })).json
    ).toMatchObject({
      state: 'awaiting-review'
    });
    // A retry of the ID holds the same review; another text under it is another request.
    const again = await callTool(mcp, 'query_execute', held.args);
    expect(again.json).toMatchObject({ state: 'review-required', approvalId: held.approvalId });
    const other = await callTool(mcp, 'query_execute', {
      ...held.args,
      request: { ...(held.args['request'] as object), text: 'SELECT 2' }
    });
    expect(other.json).toMatchObject({ state: 'rejected', error: { code: 'REQUEST_CONFLICT' } });
    // The user's own Run waits for the decision (as for MongoDB).
    const run = await rejection(
      app.caller.providerTabs.execute({
        tabId: held.tabId,
        expectedRequestRevision: draft.requestRevision,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0,
        operationId: `op-user-${RUN}`
      })
    );
    expect(run).toMatchObject({ code: 'FORBIDDEN' });

    expect(await approveDraft(held)).toEqual({
      state: 'accepted',
      operationId: held.operationId
    });
    const state = await callTool(mcp, 'operation_get', { operationId: held.operationId });
    expect(state.json).toMatchObject({
      state: 'completed',
      outcome: 'success',
      tabId: held.tabId
    });
    expect(state.json.review).toMatchObject({
      approvalId: held.approvalId,
      modifiedByUser: false
    });
    const read = await callTool(mcp, 'result_get', { operationId: held.operationId });
    expect(read.json.result.payload.rows).toEqual([['42']]);
    // A second click runs nothing more.
    expect(await approveDraft(held)).toEqual({
      state: 'accepted',
      operationId: held.operationId
    });
    const runs = app.sqlite
      .query('SELECT COUNT(*) AS n FROM operation_logs WHERE operation_id = ?')
      .get(held.operationId) as { n: number };
    expect(runs.n).toBe(1);
    // After the review settled, another text under its ID is still another request.
    const later = await callTool(mcp, 'query_execute', {
      ...held.args,
      request: { ...(held.args['request'] as object), text: 'SELECT 3' }
    });
    expect(later.json).toMatchObject({ state: 'rejected', error: { code: 'REQUEST_CONFLICT' } });
  });

  it('runs the text the user edited, and says so with both digests', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const held = await reviewed(mcp, connectionId, 'SELECT 1 AS n');
    const draft = await draftOf(held.tabId);
    const saved = await app.caller.providerTabs.updateRequest({
      tabId: held.tabId,
      expectedRequestRevision: draft.requestRevision,
      request: { ...draft.request, text: 'SELECT 2 AS n' }
    });
    expect(saved).toMatchObject({ status: 'saved' });
    // An approval of the revision before the edit is refused, and the review stays.
    expect(
      await rejection(approveDraft(held, { expectedRequestRevision: draft.requestRevision }))
    ).toMatchObject({ code: 'CONFLICT' });
    expect(app.runtime.approvalBroker.get(held.approvalId)?.status).toBe('pending');
    await approveDraft(held);
    const state = await callTool(mcp, 'operation_get', { operationId: held.operationId });
    expect(state.json.review.modifiedByUser).toBe(true);
    expect(state.json.review.executedDigest).not.toBe(state.json.review.submittedDigest);
    const read = await callTool(mcp, 'result_get', { operationId: held.operationId });
    expect(read.json.result.payload.rows).toEqual([['2']]);
  });

  it('an approved edit to a write on a read-only profile is refused before the claim; the review waits', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const held = await reviewed(mcp, connectionId, 'SELECT 1');
    const draft = await draftOf(held.tabId);
    await app.caller.providerTabs.updateRequest({
      tabId: held.tabId,
      expectedRequestRevision: draft.requestRevision,
      request: { ...draft.request, text: 'DELETE FROM write_target' }
    });
    // The claim refuses the edit before it takes the review: the user
    // can undo the edit and approve again, and nothing ran.
    expect(await rejection(approveDraft(held))).toMatchObject({
      code: 'BAD_REQUEST',
      message: EDIT_WRITES_READ_ONLY_TEXT
    });
    expect(app.runtime.approvalBroker.get(held.approvalId)?.status).toBe('pending');
    expect((await draftOf(held.tabId)).result).toBeUndefined();
  });

  it('settles an expired review, MCP turned off and a deleted profile with no run', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const broker = app.runtime.approvalBroker;

    // An approval of an expired review claims nothing (the broker's expiry, as at shutdown).
    const late = await reviewed(mcp, connectionId, 'SELECT 1');
    await broker.expireAll('test');
    expect(broker.get(late.approvalId)?.status).toBe('expired');
    expect(await rejection(approveDraft(late))).toMatchObject({ code: 'CONFLICT' });

    // MCP turned off settles a waiting review.
    const off = await reviewed(mcp, connectionId, 'SELECT 2');
    await app.caller.mcp.updateSettings({ enabled: false });
    expect(['expired', 'rejected']).toContain(broker.get(off.approvalId)?.status ?? 'gone');

    // A deleted profile settles its reviews. `connectMCP` turns MCP on again.
    const again = await app.connectMCP();
    await app.caller.mcp.updateSettings(ASK);
    const other = await profile();
    const doomed = await reviewed(again, other, 'SELECT 3');
    await app.caller.providerProfiles.delete({ connectionId: other, favorites: 'keep' });
    expect(['expired', 'rejected']).toContain(broker.get(doomed.approvalId)?.status ?? 'gone');

    for (const held of [late, off, doomed]) {
      const ran = app.sqlite
        .query('SELECT COUNT(*) AS n FROM operation_logs WHERE operation_id = ?')
        .get(held.operationId) as { n: number };
      expect(ran.n).toBe(0);
    }
  });

  it("keeps the call's row cap on the review draft, which the approval runs", async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const args = await sqlArgs(mcp, connectionId, 'SELECT 1 AS n', {
      waitMs: 0,
      limits: { resultLimit: 5 }
    });
    const answer = await callTool(mcp, 'query_execute', args);
    expect(answer.json).toMatchObject({ state: 'review-required' });
    expect((await draftOf(answer.json.tabId as string)).resultLimit).toBe(5);
  });

  it('runs one approval of two at once; a Run after a reject is a new operation', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const held = await reviewed(mcp, connectionId, 'SELECT 7 AS seven');
    const [first, second] = await Promise.allSettled([approveDraft(held), approveDraft(held)]);
    // The broker's claim lets one through; the other answers the same run or a conflict.
    expect([first.status, second.status]).toContain('fulfilled');
    const runs = app.sqlite
      .query('SELECT COUNT(*) AS n FROM operation_logs WHERE operation_id = ?')
      .get(held.operationId) as { n: number };
    expect(runs.n).toBe(1);

    const rejected = await reviewed(mcp, connectionId, 'SELECT 8 AS eight');
    await app.caller.mcp.resolveApproval({
      approvalId: rejected.approvalId,
      decision: 'rejected'
    });
    const draft = await draftOf(rejected.tabId);
    const userRun = `op-user-after-reject-${RUN}`;
    await app.caller.providerTabs.execute({
      tabId: rejected.tabId,
      expectedRequestRevision: draft.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId: userRun
    });
    // The user's Run is its own operation (owner and authorization the user's; the log names
    // the draft's origin), and the rejected review's ID ran nothing.
    for (let i = 0; i < 300; i++) {
      const row = app.sqlite
        .query('SELECT status FROM operation_logs WHERE operation_id = ?')
        .get(userRun) as { status: string } | null;
      if (row && row.status !== 'running' && row.status !== 'queued') {
        expect(row.status).toBe('success');
        const review = app.sqlite
          .query('SELECT COUNT(*) AS n FROM operation_logs WHERE operation_id = ?')
          .get(rejected.operationId) as { n: number };
        expect(review.n).toBe(0);
        return;
      }
      await Bun.sleep(10);
    }
    throw new Error('the user run left no log row');
  });

  it('settles a rejected, a closed and an out-of-scope review with no run', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(ASK);
    const mcp = await app.connectMCP();
    const rejected = await reviewed(mcp, connectionId, 'SELECT 1');
    await app.caller.mcp.resolveApproval({
      approvalId: rejected.approvalId,
      decision: 'rejected'
    });
    expect(
      (await callTool(mcp, 'operation_get', { operationId: rejected.operationId })).json
    ).toMatchObject({
      state: 'rejected',
      error: { code: 'REVIEW_REJECTED' }
    });

    const closed = await reviewed(mcp, connectionId, 'SELECT 2');
    await app.caller.tab.remove({ id: closed.tabId });
    expect(app.runtime.approvalBroker.get(closed.approvalId)?.status).toBe('rejected');

    const scoped = await reviewed(mcp, connectionId, 'SELECT 3');
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['another'] }] }
    });
    expect(app.runtime.approvalBroker.get(scoped.approvalId)?.status).toBe('rejected');
    expect(await rejection(approveDraft(scoped))).toMatchObject({ code: 'CONFLICT' });
    for (const held of [rejected, closed, scoped]) {
      const ran = app.sqlite
        .query('SELECT COUNT(*) AS n FROM operation_logs WHERE operation_id = ?')
        .get(held.operationId) as { n: number };
      expect(ran.n).toBe(0);
    }
  });
});

describe.skipIf(!up)('MCP saves a PostgreSQL favorite', () => {
  it('saves the SQL as the request, lists it with its request, and keeps it in scope', async () => {
    const connectionId = await profile();
    await app.caller.mcp.updateSettings(NO_REVIEW);
    const mcp = await app.connectMCP();
    const saved = await callTool(mcp, 'favorite_save', {
      name: 'Orders',
      connectionId,
      dbName: FIXTURE_DATABASE,
      code: 'SELECT id FROM orders',
      schema: 'sales'
    });
    expect(saved.isError).toBe(false);
    expect(saved.json).toMatchObject({
      providerId: 'postgresql',
      code: 'SELECT id FROM orders',
      request: { database: FIXTURE_DATABASE, schema: 'sales', text: 'SELECT id FROM orders' }
    });
    const listed = await callTool(mcp, 'favorite_list');
    expect(listed.json).toContainEqual(expect.objectContaining({ id: saved.json.id }));
    // A build with no PostgreSQL lists none of its saved queries.
    const has = providerRegistry.has.bind(providerRegistry);
    const without = spyOn(providerRegistry, 'has').mockImplementation(
      (id: string) => id !== 'postgresql' && has(id)
    );
    try {
      const bare = await callTool(mcp, 'favorite_list');
      expect(JSON.stringify(bare.json)).not.toContain(saved.json.id);
    } finally {
      without.mockRestore();
    }
    // MongoDB's view preferences do not apply; an empty SQL is refused by the request's rules.
    const empty = await callTool(mcp, 'favorite_save', {
      name: 'Empty',
      connectionId,
      dbName: '',
      code: 'SELECT 1'
    });
    expect(empty.isError).toBe(true);
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['another'] }] }
    });
    const scoped = await app.connectMCP();
    const hidden = await callTool(scoped, 'favorite_list');
    expect(JSON.stringify(hidden.json)).not.toContain(saved.json.id);
  });
});
