import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import type { QueryTab } from '@shared/types';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import type { ApprovalBroker } from '@sidecar/mcp/approval/approvalContract';
import type { MCPDependencies } from '@sidecar/mcp/mcpServer';
import { handleMCPRequest } from '@sidecar/mcp/transport/transport';
import { subscribe } from '@sidecar/platform/eventBus';
import { activityRows } from '@tests/helpers/app/activityRows';
import { queryArgs } from '@tests/helpers/app/mcpV2';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

const URI = 'mongodb://localhost:27025';
const DB = 'monghoul_mcp_audit_test';

/**
 * The audit trail, asserted from the outside: call a tool, then read what the app kept.
 *
 * The case this file exists for is the third one down. An MCP tool that fails answers HTTP 200
 * carrying `isError: true`, so a log that read the status code would record every failed call as
 * a success. The outcome is taken from the tool RESULT, in the wrapper, and the sweep in
 * `toolErrorContract.integration.test.ts` holds that shut across the whole registry; this file holds the rest
 * of the row honest: the target, the duration, the links, and the two outcomes that are neither
 * success nor error.
 */
describe('MCP activity audit', () => {
  let app: TestApp;
  /** The app runtime's broker. */
  let approvalBroker: ApprovalBroker;
  let mcp: Client;
  let connectionId: string;
  let client: MongoClient;

  beforeAll(async () => {
    client = new MongoClient(URI, { serverSelectionTimeoutMS: 5000 });
    await client.connect();
    await client
      .db(DB)
      .dropDatabase()
      .catch(() => {});
    await client
      .db(DB)
      .collection('orders')
      .insertMany([{ n: 1 }, { n: 2 }] as never[]);
  });

  afterAll(async () => {
    // Each app's cleanup disposes its runtime, and with it the pool.
    await client
      .db(DB)
      .dropDatabase()
      .catch(() => {});
    await client.close();
  });

  beforeEach(async () => {
    app = await createTestApp(`mcp-audit-${Math.random().toString(36).slice(2, 8)}`);
    approvalBroker = app.runtime.approvalBroker;
    // Ungated by default here: this file is about what gets RECORDED, and the one gated case
    // turns the policy back on for itself.
    await app.caller.mcp.updateSettings({
      enabled: true,
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    mcp = await app.connectMCP();
    connectionId = seedConnection(app, { name: 'audit-conn', uri: URI });
  });

  // Each case owns its app; cleanup is per case so the trail starts empty.
  const trail = () => app.mcpModels.mcpActivityModel.list({ limit: 1000 });
  const rowFor = async (toolName: string) => (await trail()).find((r) => r.toolName === toolName);

  function jsonOf(result: unknown): any {
    return JSON.parse((result as { content: Array<{ text?: string }> }).content[0]?.text ?? '{}');
  }

  /**
   * A frame the JSON-RPC layer refuses reaches no handler, so the tool wrapper that writes the
   * audit trail never runs. Those calls were recorded nowhere: a user saw the assistant report a
   * failure and found no row to match it.
   *
   * The row is written from the `error` MEMBER of the response, never from its status. That is
   * the distinction that let recording come back to this layer at all — reading the status is
   * what once marked every failed tool call successful, because a tool that fails answers 200.
   */
  it('records a request the protocol refused before any handler saw it', async () => {
    const models = app.mcpModels;
    const services = app.runtime;
    const deps: MCPDependencies = {
      mcpSettings: models.mcpSettings,
      mcpActivityModel: models.mcpActivityModel,
      connectionService: services.connectionService,
      profileService: services.profileService,
      catalogService: services.catalogService,
      features: services.features,
      exportService: services.exportService,
      queryRunCoordinator: services.queryRunCoordinator,
      operationResults: services.operationResults,
      approvalBroker: services.approvalBroker,
      workspaceModel: models.workspaceModel,
      operationsModel: models.operationsModel,
      pinnedCollectionsModel: models.pinnedCollectionsModel,
      postgresqlPins: services.postgresqlPins,
      favoriteQueriesModel: models.favoriteQueriesModel,
      uiStateModel: models.uiStateModel,
      operationLogsModel: models.operationLogsModel,
      themesModel: models.themesModel,
      sidebarTreeModel: models.sidebarTreeModel,
      databaseMapModel: models.databaseMapModel
    };
    const token = (await app.caller.mcp.getSettings()).token;
    const url = `http://localhost:27320/mcp?token=${token}`;

    const handshake = await handleMCPRequest(
      deps,
      new Request(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'refused', version: '1.0.0' }
          }
        })
      })
    );
    const session = handshake.headers.get('mcp-session-id') ?? '';
    expect(session).not.toBe('');

    const refused = await handleMCPRequest(
      deps,
      new Request(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'mcp-session-id': session
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'no/such/method', params: {} })
      })
    );
    // The client is answered either way. The claim here is about the TRAIL.
    expect(refused.status).toBe(200);

    const errors = (await trail()).filter((row) => row.outcome === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.type).toBe('tool_call');
    expect(errors[0]?.error).toContain('Refused before it ran');
    // The method is named, so a reader can match the row to what the assistant said it tried.
    expect(errors[0]?.error).toContain('no/such/method');
    expect(errors[0]?.sessionId).toBe(session);

    await app.cleanup();
  });

  /**
   * The guard on the guard, and the reason this recording is safe to do here at all.
   *
   * A tool that RUNS and fails answers HTTP 200 with `result: { isError: true }` and no `error`
   * member, so the transport must stay silent and let the wrapper's row stand alone. Without this
   * case a change that keys on the status instead would pass every assertion above while writing
   * a second row for every failed call.
   */
  it('writes no second row when a tool runs and fails', async () => {
    // A tool that reaches its handler and fails. It answers HTTP 200 with `isError: true` and no
    // JSON-RPC `error` member, which is the shape the transport must stay silent about.
    await mcp.callTool({ name: 'result_get', arguments: { operationId: 'no-such-operation' } });

    const rows = (await trail()).filter((row) => row.toolName === 'result_get');
    // ONE row, written by the wrapper. A transport-level row would make it two.
    expect(rows).toHaveLength(1);
    expect(rows[0]?.outcome).toBe('error');
    expect(rows[0]?.error ?? '').not.toContain('Refused before it ran');
    await app.cleanup();
  });

  it('records the handshake as a session_init', async () => {
    const models = app.mcpModels;
    const services = app.runtime;
    const deps: MCPDependencies = {
      mcpSettings: models.mcpSettings,
      mcpActivityModel: models.mcpActivityModel,
      connectionService: services.connectionService,
      profileService: services.profileService,
      catalogService: services.catalogService,
      features: services.features,
      exportService: services.exportService,
      queryRunCoordinator: services.queryRunCoordinator,
      operationResults: services.operationResults,
      approvalBroker: services.approvalBroker,
      workspaceModel: models.workspaceModel,
      operationsModel: models.operationsModel,
      pinnedCollectionsModel: models.pinnedCollectionsModel,
      postgresqlPins: services.postgresqlPins,
      favoriteQueriesModel: models.favoriteQueriesModel,
      uiStateModel: models.uiStateModel,
      operationLogsModel: models.operationLogsModel,
      themesModel: models.themesModel,
      sidebarTreeModel: models.sidebarTreeModel,
      databaseMapModel: models.databaseMapModel
    };
    const token = (await app.caller.mcp.getSettings()).token;

    const response = await handleMCPRequest(
      deps,
      new Request(`http://localhost:27320/mcp?token=${token}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'audit', version: '1.0.0' }
          }
        })
      })
    );
    expect(response.status).toBe(200);

    const init = (await trail()).find((entry) => entry.type === 'session_init');
    expect(init?.outcome).toBe('success');
    expect(init?.sessionId).toBe(response.headers.get('mcp-session-id') ?? '');
    expect(init?.durationMs).toBeNumber();
    await app.cleanup();
  });

  /**
   * The row is the AUDIT; this is the announcement.
   *
   * They are separate claims and only one of them is visible to someone who is not looking at the
   * AI panel. Without the toast, a handshake would only write the row and move a chip inside a
   * drawer, so the first thing an assistant does to a database would happen without the app saying
   * anything. That is why the toast exists, and why it is asserted rather than left to the audit
   * test above.
   *
   * `source: 'mcp'` is part of the claim, not decoration: it is what puts the robot marker on the
   * toast, and an unmarked message reads as something the app decided by itself.
   */
  it('announces the handshake with an AI-marked toast', async () => {
    const models = app.mcpModels;
    const services = app.runtime;
    const deps: MCPDependencies = {
      mcpSettings: models.mcpSettings,
      mcpActivityModel: models.mcpActivityModel,
      connectionService: services.connectionService,
      profileService: services.profileService,
      catalogService: services.catalogService,
      features: services.features,
      exportService: services.exportService,
      queryRunCoordinator: services.queryRunCoordinator,
      operationResults: services.operationResults,
      approvalBroker: services.approvalBroker,
      workspaceModel: models.workspaceModel,
      operationsModel: models.operationsModel,
      pinnedCollectionsModel: models.pinnedCollectionsModel,
      postgresqlPins: services.postgresqlPins,
      favoriteQueriesModel: models.favoriteQueriesModel,
      uiStateModel: models.uiStateModel,
      operationLogsModel: models.operationLogsModel,
      themesModel: models.themesModel,
      sidebarTreeModel: models.sidebarTreeModel,
      databaseMapModel: models.databaseMapModel
    };
    const token = (await app.caller.mcp.getSettings()).token;

    const toasts: { message?: string; level?: string; source?: string }[] = [];
    const unsubscribe = subscribe((event) => {
      if (event.type === 'toast:show') {
        toasts.push(event.payload as { message?: string; level?: string; source?: string });
      }
    });

    const initialize = (clientName: string) =>
      handleMCPRequest(
        deps,
        new Request(`http://localhost:27320/mcp?token=${token}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream'
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              // `version` is required by the protocol — an `initialize` without it is answered
              // 400 and never reaches the handshake at all, which is how the first version of
              // this case discovered that a nameless client is not a thing the SDK can produce.
              clientInfo: { name: clientName, version: '1.0.0' }
            }
          })
        })
      );

    expect((await initialize('claude-code')).status).toBe(200);
    expect(toasts).toEqual([{ message: 'claude-code connected', level: 'info', source: 'mcp' }]);

    // A client whose name is BLANK gets the same words the session list gives it, rather than a
    // sentence with a gap in it. Blank rather than absent, because absent is a protocol error.
    toasts.length = 0;
    expect((await initialize('   ')).status).toBe(200);
    expect(toasts[0]?.message).toBe('Unnamed assistant connected');

    // An UNAUTHORISED request never reaches the handshake, so it must announce nothing: a toast
    // for every rejected probe would turn a port scan into a notification storm.
    toasts.length = 0;
    const rejected = await handleMCPRequest(
      deps,
      new Request('http://localhost:27320/mcp?token=not-the-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
      })
    );
    expect(rejected.status).toBe(401);
    expect(toasts).toEqual([]);

    unsubscribe();
    await app.cleanup();
  });

  it('records a successful read with its arguments summarised and its duration', async () => {
    await mcp.callTool({ name: 'resource_list', arguments: { connectionId } });

    const row = await rowFor('resource_list');
    expect(row?.outcome).toBe('success');
    expect(row?.riskClass).toBe('read');
    expect(row?.connectionId).toBe(connectionId);
    // Resolved by the repository from the id, so a row stays readable after the connection goes.
    expect(row?.connectionName).toBe('audit-conn');
    expect(row?.argsSummary).toEqual({ connectionId });
    expect(row?.durationMs).toBeNumber();
    expect(row?.error).toBeUndefined();
    await app.cleanup();
  });

  /**
   * The false-green regression test. `isError: true` on a 200 is what an MCP failure looks like,
   * and every layer that reads the status code instead of the result gets this wrong.
   */
  it('records a tool that reported failure as an error, not a success', async () => {
    const result = await mcp.callTool({
      name: 'resource_list',
      arguments: { connectionId: 'no-such-connection' }
    });

    expect((result as { isError?: boolean }).isError).toBe(true);
    const row = await rowFor('resource_list');
    expect(row?.outcome).toBe('error');
    expect(row?.error).toContain('onnection');
    // Recorded against the id it named, even though nothing by that id exists — which is why the
    // column carries no foreign key.
    expect(row?.connectionId).toBe('no-such-connection');
    expect(row?.connectionName).toBeUndefined();
    await app.cleanup();
  });

  it('records a scope denial without running the handler', async () => {
    const hidden = seedConnection(app, { name: 'hidden', uri: URI });
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: null }] }
    });
    const before = (await app.caller.tab.search({})).length;

    const result = await mcp.callTool({
      name: 'workspace_open',
      arguments: { connectionId: hidden, dbName: DB, code: '1' }
    });

    expect((result as { isError?: boolean }).isError).toBe(true);
    const row = await rowFor('workspace_open');
    expect(row?.outcome).toBe('denied_scope');
    expect(row?.error).toContain('Out of MCP scope');
    // The denial is the whole of it: no tab, and no approval card either.
    expect((await app.caller.tab.search({})).length).toBe(before);
    await app.cleanup();
  });

  it('links a headless execution to its operation log', async () => {
    await app.caller.mcp.updateSettings({ skipQueryTabs: true });
    const executed = jsonOf(
      await mcp.callTool({
        name: 'query_execute',
        arguments: await queryArgs(mcp, {
          connectionId,
          dbName: DB,
          code: "db.collection('orders').countDocuments()"
        })
      })
    );
    expect(executed.state).toBe('completed');
    expect(executed.outcome).toBe('success');

    const row = await rowFor('query_execute');
    expect(row?.operationLogId).toBeString();
    const log = await app.caller.operationLogs.getActivity({ logId: row?.operationLogId ?? '' });
    expect(log.activity.origin).toBe('mcp');
    await app.cleanup();
  });

  it('links a direct execution to its tab and its operation log, both marked AI', async () => {
    const executed = jsonOf(
      await mcp.callTool({
        name: 'query_execute',
        arguments: await queryArgs(mcp, {
          connectionId,
          dbName: DB,
          code: "db.collection('orders').countDocuments()"
        })
      })
    );
    expect(executed.state).toBe('completed');
    expect(executed.outcome).toBe('success');

    const row = await rowFor('query_execute');
    expect(row?.outcome).toBe('success');
    expect(row?.riskClass).toBe('destructive');
    // The code is inside `request`; the audit summary reads it through the argument view.
    expect(row?.argsSummary?.['code']).toContain('countDocuments');
    expect(row?.argsSummary?.['dbName']).toBe(DB);
    expect(row?.tabId).toBe(executed.tabId);
    expect(row?.operationLogId).toBeString();

    // The soft link resolves, and the row it points at is attributed to the assistant.
    const log = await app.caller.operationLogs.getActivity({ logId: row?.operationLogId ?? '' });
    expect(log.activity.origin).toBe('mcp');
    expect(log.request?.text).toContain('countDocuments');

    // And so is the tab it opened, which is what the tab strip's badge reads.
    const tab = await app.caller.tab.get({ id: executed.tabId });
    expect((tab as { origin?: string }).origin).toBe('mcp');
    await app.cleanup();
  });

  it('marks a tab the assistant opened without running anything', async () => {
    const created = jsonOf(
      await mcp.callTool({
        name: 'tab_open_markdown',
        arguments: { content: '# notes', title: 'AI notes' }
      })
    );

    const tab = await app.caller.tab.get({ id: created.id });
    expect((tab as { origin?: string }).origin).toBe('mcp');
    expect((await rowFor('tab_open_markdown'))?.tabId).toBe(created.id);
    await app.cleanup();
  });

  /** No MCP tool erases the AI's own audit trail — that asymmetry is the point of a second table. */
  it('leaves the audit trail alone when the assistant clears the operation log', async () => {
    await mcp.callTool({
      name: 'query_execute',
      arguments: await queryArgs(mcp, {
        connectionId,
        dbName: DB,
        code: "db.collection('orders').countDocuments()"
      })
    });
    expect((await activityRows(app.caller.operationLogs)).length).toBeGreaterThan(0);

    await mcp.callTool({ name: 'activity_clear', arguments: {} });

    expect(await activityRows(app.caller.operationLogs)).toEqual([]);
    const rows = await trail();
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.some((entry) => entry.toolName === 'activity_clear')).toBe(true);
    await app.cleanup();
  });

  /**
   * One row per call, whatever route it took. A gated call is recorded `pending` the moment the
   * user is asked and the SAME row is settled by their answer — two rows would make the trail
   * count one operation twice.
   */
  it('records a gated query as pending, then settles that same row on the decision', async () => {
    const previousHold = process.env['MONGHOUL_MCP_HOLD_MS'];
    process.env['MONGHOUL_MCP_HOLD_MS'] = '20';
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' }
    });

    try {
      const held = jsonOf(
        await mcp.callTool({
          name: 'query_execute',
          arguments: await queryArgs(mcp, {
            connectionId,
            dbName: DB,
            code: "db.collection('orders').deleteMany({})"
          })
        })
      );
      expect(held.state).toBe('review-required');

      const pending = await rowFor('query_execute');
      expect(pending?.outcome).toBe('pending');
      expect(pending?.tabId).toBe(held.tabId);
      // The code is kept verbatim — a query nobody ran is exactly what an auditor has to read.
      expect(pending?.argsSummary?.['code']).toContain('deleteMany');

      await app.caller.mcp.resolveApproval({
        approvalId: held.approvalId,
        decision: 'rejected'
      });

      const rows = (await trail()).filter((entry) => entry.toolName === 'query_execute');
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe(pending?.id ?? '');
      expect(rows[0]?.outcome).toBe('rejected');
      expect(rows[0]?.approvalDecision).toBe('rejected');
      expect(rows[0]?.approvalLatencyMs).toBeNumber();
      expect(await client.db(DB).collection('orders').countDocuments()).toBe(2);
    } finally {
      if (previousHold === undefined) delete process.env['MONGHOUL_MCP_HOLD_MS'];
      else process.env['MONGHOUL_MCP_HOLD_MS'] = previousHold;
      await app.cleanup();
    }
  });

  /**
   * The false-green regression test on the SHIPPED DEFAULT path. Approving a query is not running
   * it: the row has to stay open until the app executes the tab, or a query the user approved and
   * that then failed is filed as a success and never corrected.
   */
  it('holds an approved query open until the run settles it, failure included', async () => {
    const previousHold = process.env['MONGHOUL_MCP_HOLD_MS'];
    process.env['MONGHOUL_MCP_HOLD_MS'] = '20';
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' }
    });

    try {
      const held = jsonOf(
        await mcp.callTool({
          name: 'query_execute',
          arguments: await queryArgs(mcp, { connectionId, dbName: DB, code: 'db.collection(' })
        })
      );
      // Before the decision the row is open.
      const midway = await rowFor('query_execute');
      expect(midway?.outcome).toBe('pending');

      // The approve claims the review and runs it; its run settles the row.
      const approval = approvalBroker.get(held.approvalId);
      const tab = (await app.caller.tab.get({ id: held.tabId })) as QueryTab;
      await app.caller.providerApprovals.approveAndExecute({
        tabId: held.tabId,
        approvalId: held.approvalId,
        operationId: approval?.operationId ?? '',
        expectedDigest: await writeConfirmationDigest({
          connectionId: tab.connectionId,
          configRevision: approval?.configRevision ?? 1,
          database: tab.dbName,
          code: tab.code
        }),
        overrideWriteProtection: false
      });
      for (let i = 0; i < 300 && approvalBroker.get(held.approvalId)?.status === 'executing'; i++) {
        await Bun.sleep(10);
      }

      const rows = (await trail()).filter((entry) => entry.toolName === 'query_execute');
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe(midway?.id ?? '');
      expect(rows[0]?.approvalDecision).toBe('approved');
      expect(rows[0]?.approvalLatencyMs).toBeNumber();
      expect(rows[0]?.outcome).toBe('error');
      expect(rows[0]?.error).toBeString();
      expect(rows[0]?.operationLogId).toBeString();
    } finally {
      if (previousHold === undefined) delete process.env['MONGHOUL_MCP_HOLD_MS'];
      else process.env['MONGHOUL_MCP_HOLD_MS'] = previousHold;
      await app.cleanup();
    }
  });

  /** The other gated shape: a wrapper-gated tool, whose thunk the broker runs itself. */
  it('keeps a wrapper-gated tool call to one row, from pending to its result', async () => {
    const previousHold = process.env['MONGHOUL_MCP_HOLD_MS'];
    process.env['MONGHOUL_MCP_HOLD_MS'] = '20';
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'ask', database: 'ask' }
    });

    try {
      const doomed = seedConnection(app, { name: 'wrapper-gated', uri: URI });
      const held = jsonOf(
        await mcp.callTool({ name: 'profile_delete', arguments: { connectionId: doomed } })
      );
      expect(held.status).toBe('pending_approval');

      const pending = await rowFor('profile_delete');
      expect(pending?.outcome).toBe('pending');
      expect(pending?.connectionId).toBe(doomed);

      await app.caller.mcp.resolveApproval({
        approvalId: held.approvalId,
        decision: 'approved'
      });
      await new Promise((resolve) => setTimeout(resolve, 50));

      const rows = (await trail()).filter((entry) => entry.toolName === 'profile_delete');
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe(pending?.id ?? '');
      expect(rows[0]?.outcome).toBe('success');
      expect(rows[0]?.approvalDecision).toBe('approved');
      expect(rows[0]?.durationMs).toBeNumber();
    } finally {
      if (previousHold === undefined) delete process.env['MONGHOUL_MCP_HOLD_MS'];
      else process.env['MONGHOUL_MCP_HOLD_MS'] = previousHold;
      await app.cleanup();
    }
  });

  /** Polls are the one thing the trail does not keep — see NO_AUDIT_ON_SUCCESS. */
  it('does not fill the trail with successful polls', async () => {
    const executed = jsonOf(
      await mcp.callTool({
        name: 'query_execute',
        arguments: await queryArgs(mcp, {
          connectionId,
          dbName: DB,
          code: "db.collection('orders').countDocuments()"
        })
      })
    );

    for (let i = 0; i < 5; i++) {
      await mcp.callTool({ name: 'result_get', arguments: { operationId: executed.operationId } });
      await mcp.callTool({ name: 'operation_get', arguments: {} });
      await mcp.callTool({
        name: 'operation_get',
        arguments: { operationId: executed.operationId }
      });
    }

    const rows = await trail();
    expect(rows.some((entry) => entry.toolName === 'result_get')).toBe(false);
    expect(rows.some((entry) => entry.toolName === 'operation_get')).toBe(false);

    // A poll that FAILS is still recorded — an out-of-scope read is not noise.
    await mcp.callTool({ name: 'result_get', arguments: { operationId: 'no-such-operation' } });
    expect((await rowFor('result_get'))?.outcome).toBe('error');
    await app.cleanup();
  });

  it('never records a credential, whatever the tool was handed', async () => {
    await mcp.callTool({
      name: 'profile_create',
      arguments: {
        profile: toMongoProfileInput({
          name: 'secret-conn',
          uri: 'mongodb://user:hunter2@localhost:27025'
        })
      }
    });

    const row = await rowFor('profile_create');
    // The URI is nested in `profile`; the row names the connection and keeps no secret.
    expect(row?.argsSummary?.['name']).toBe('secret-conn');
    expect(JSON.stringify(row?.argsSummary)).not.toContain('hunter2');
    await app.cleanup();
  });
});
