import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { executeQuery, payloadOf } from '@tests/helpers/app/mcpV2';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * Both transports run on the one provider runtime, so one service owns the newest run of every
 * tab: an assistant's run and the user's Run on the same tab supersede each other, and only the
 * newest run writes the tab.
 */

const URI = 'mongodb://localhost:27025';

describe('the shared provider runtime', () => {
  let app: TestApp;
  let mcp: Client;
  let connectionId: string;

  beforeEach(async () => {
    app = await createTestApp(`shared-runtime-${Math.random().toString(36).slice(2, 8)}`);
    // A direct run, not a tab that waits for approval: these cases are about who runs it.
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    mcp = await app.connectMCP();
    connectionId = seedConnection(app, { name: 'shared-conn', uri: URI });
  });

  afterEach(() => app.cleanup());

  async function mcpTabId(): Promise<string> {
    const tabs = await app.mcpModels.workspaceModel.getAllTabs();
    const tab = tabs.find((t) => t.type === 'query' && t.title === 'Assistant query');
    if (!tab) throw new Error('the assistant has no tab yet');
    return tab.id;
  }

  it('an MCP tool and a tRPC route run through the runtime’s one run coordinator', async () => {
    const runs = spyOn(app.runtime.queryRunCoordinator, 'run');

    await executeQuery(mcp, {
      connectionId,
      dbName: 'shared',
      code: "'from the assistant'",
      title: 'Assistant query'
    });
    expect(runs).toHaveBeenCalledTimes(1);

    await app.caller.tab.execute({ id: await mcpTabId(), operationId: 'user-run' });
    expect(runs).toHaveBeenCalledTimes(2);
    // The assistant's run took the ID it chose, of this runtime's generation;
    // the user's Run kept the renderer's own.
    const [assistantInput, userInput] = runs.mock.calls.map((call) => call[0]);
    const generation = app.runtime.queryRunCoordinator.registry.generation;
    expect(assistantInput?.operationId.startsWith(`${generation}.`)).toBe(true);
    expect(userInput?.operationId).toBe('user-run');
  });

  it('a full registry answers query_execute with JSON, not a thrown fault', async () => {
    const registry = app.runtime.queryRunCoordinator.registry;
    for (let i = registry.stats().identities; i < 10_000; i++) registry.admit(`held-${i}`, 'held');

    const answer = await executeQuery(mcp, {
      connectionId,
      dbName: 'shared',
      code: "'busy'",
      title: 'Busy query'
    });

    expect(answer.isError).toBe(true);
    expect(answer.json.state).toBe('rejected');
    expect(answer.json.error.code).toBe('PROVIDER_BUSY');
  });

  it('the user’s Run on the tab an assistant is running supersedes the assistant’s run', async () => {
    const assistant = executeQuery(mcp, {
      connectionId,
      dbName: 'shared',
      code: "await new Promise((resolve) => setTimeout(resolve, 1500)); 'from the assistant'",
      title: 'Assistant query'
    });
    let tabId: string | undefined;
    for (let i = 0; i < 50 && !tabId; i++) {
      tabId = await mcpTabId().catch(() => undefined);
      if (!tabId) await Bun.sleep(20);
    }
    if (!tabId) throw new Error('the assistant’s tab did not appear');
    await app.caller.tab.setCode({ id: tabId, code: "'from the user'" });

    await app.caller.tab.execute({ id: tabId, operationId: 'user-run' });
    const answer = (await assistant).json;

    // The assistant's run was superseded, and the tab holds the user's result. The assistant
    // answers with what its OWN run did: it was cancelled, and it never reads the user's result
    // off the tab (before the coordinator it answered with the user's result).
    expect(answer.state).toBe('completed');
    expect(answer.outcome).toBe('cancelled');
    expect(payloadOf(answer).error).toBe('Operation cancelled');
    expect(JSON.stringify(answer)).not.toContain('from the user');
    const tab = await app.mcpModels.workspaceModel.getQueryTab(tabId);
    expect(tab?.result?.executing).toBeFalsy();
    expect(JSON.stringify(tab?.result)).toContain('from the user');
    expect(JSON.stringify(tab?.result)).not.toContain('from the assistant');
  });
});
