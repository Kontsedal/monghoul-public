import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { MCPDependencies } from '@sidecar/mcp/mcpServer';
import { closeAllSessions, handleMCPRequest } from '@sidecar/mcp/transport/transport';
import { logger } from '@sidecar/platform/logger';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The MCP token is a bearer secret. A client sends it in `Authorization`, or, from an older config
 * or a client that cannot set a header, in `?token=`. Neither path may write it to the log or to
 * the AI activity trail.
 */

const URL_BASE = 'http://localhost:27320/mcp';
const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'probe', version: '1' }
  }
};

let app: TestApp;
let token: string;
const lines: string[] = [];
const spies: Array<{ mockRestore(): void }> = [];

beforeEach(async () => {
  app = await createTestApp(`mcp-token-log-${Math.random().toString(36).slice(2, 8)}`);
  await app.caller.mcp.updateSettings({ enabled: true });
  token = (await app.caller.mcp.getSettings()).token;
  for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const) {
    spies.push(
      spyOn(logger, level).mockImplementation(((...args: unknown[]) => {
        lines.push(
          JSON.stringify(args, (_key, value) => (value instanceof Error ? String(value) : value))
        );
      }) as never)
    );
  }
});

afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  lines.length = 0;
  await closeAllSessions();
  await app.cleanup();
});

function deps(): MCPDependencies {
  const models = app.mcpModels;
  const services = app.runtime;
  return {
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
}

const send = (query: string, headers: Record<string, string>, body: unknown = INIT) =>
  handleMCPRequest(
    deps(),
    new Request(`${URL_BASE}${query}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...headers
      },
      body: JSON.stringify(body)
    })
  );

/** Every text value the AI activity trail holds. */
function activityText(): string {
  return JSON.stringify(app.sqlite.query('SELECT * FROM mcp_activity').all());
}

describe('the MCP token', () => {
  it('reaches no log line and no activity row, in the header or in the URL', async () => {
    const answers = [
      await send('', { Authorization: `Bearer ${token}` }),
      await send(`?token=${token}`, {}),
      await send(`?token=${token}x`, {}),
      await send('', { Authorization: `Bearer ${token}x` }),
      await send(`?token=${token}`, { Origin: 'https://evil.example' })
    ];
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 401, 401, 403]);

    expect(lines.length).toBeGreaterThan(0);
    expect(lines.filter((line) => line.includes(token))).toEqual([]);
    expect(activityText()).not.toContain(token);
  });
});
