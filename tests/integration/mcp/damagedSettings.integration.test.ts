import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { __clearSessionTrustForTests } from '@sidecar/mcp/access/sessionTrust';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * A damaged block list or tool policy reaches an assistant as less access: each damaged state is
 * written into the store, the settings are read again as at a launch, and a call is refused or asks.
 */

let app: TestApp;
let mcp: Client;
let connectionId: string;
const restoreEnv: Array<[string, string | undefined]> = [];

beforeEach(async () => {
  app = await createTestApp(`mcp-damaged-${Math.random().toString(36).slice(2, 8)}`);
  connectionId = seedConnection(app, { name: 'damaged', uri: 'mongodb://localhost:27025' });
  restoreEnv.push(['MONGHOUL_MCP_HOLD_MS', process.env['MONGHOUL_MCP_HOLD_MS']]);
  // A call that asks answers `pending_approval` at once.
  process.env['MONGHOUL_MCP_HOLD_MS'] = '20';
});

afterEach(async () => {
  for (const [name, value] of restoreEnv.reverse()) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  restoreEnv.length = 0;
  __clearSessionTrustForTests();
  await app.cleanup();
});

function jsonOf(result: unknown): Record<string, unknown> {
  const text = (result as { content: { text: string }[] }).content[0]?.text ?? '';
  return JSON.parse(text) as Record<string, unknown>;
}

/**
 * Writes the damaged text, then reads the settings again as a launch would. `mcp` is a session
 * that started before, so a call meets the per-call check; `fresh` started after, so the session
 * start hides what is blocked.
 */
let fresh: Client;
async function damage(column: string, text: string): Promise<void> {
  mcp = await app.connectMCP({ sessionId: `before-${column}` });
  app.sqlite.query(`UPDATE mcp_settings SET ${column} = ? WHERE id = 1`).run(text);
  await app.mcpModels.mcpSettings.init();
  fresh = await app.connectMCP({ sessionId: `after-${column}` });
}

/** The session start hid the tool: the SDK refuses it by name. */
function hidden(result: unknown): boolean {
  const answer = result as { isError?: boolean; content: { text: string }[] };
  return answer.isError === true && (answer.content[0]?.text ?? '').includes('disabled');
}

const pinSet = (client: Client = mcp) =>
  client.callTool({
    name: 'pin_set',
    arguments: { connectionId, dbName: 'shop', collectionName: 'orders', pinned: true }
  });

describe('a damaged access column, through MCP', () => {
  it('runs a workspace write unasked while nothing is damaged', async () => {
    mcp = await app.connectMCP({ sessionId: 'damaged-none' });
    expect(jsonOf(await pinSet())['status']).not.toBe('blocked');
    expect(jsonOf(await pinSet())['status']).not.toBe('pending_approval');
  });

  for (const text of ['[', '"pinned"', '[5]', 'null']) {
    it(`refuses a tool of a switchable group when blocked_categories is ${text}`, async () => {
      await damage('blocked_categories', text);

      const answer = jsonOf(await pinSet());

      expect(answer['status']).toBe('blocked');
      expect(String(answer['message'])).toContain('cannot read');
      expect(hidden(await pinSet(fresh))).toBe(true);
      expect(await app.caller.mcp.getSettings()).toMatchObject({
        unreadable: ['blockedCategories']
      });
    });
  }

  for (const text of ['}', '{"pin_set":true}', '["pin_set",null]']) {
    it(`refuses every tool, server_info included, when blocked_tools is ${text}`, async () => {
      await damage('blocked_tools', text);

      for (const name of ['server_info', 'profile_list']) {
        const answer = jsonOf(await mcp.callTool({ name, arguments: {} }));
        expect(answer['status']).toBe('blocked');
        expect(hidden(await fresh.callTool({ name, arguments: {} }))).toBe(true);
      }
      expect(jsonOf(await pinSet())['status']).toBe('blocked');
    });
  }

  for (const text of [
    'x',
    '{"workspace":"allow"}',
    '{"workspace":"allow","appDelete":"allow","database":"allow","toolOverides":{}}'
  ]) {
    it(`asks before a workspace write when tool_policy is ${text}`, async () => {
      await damage('tool_policy', text);

      expect(jsonOf(await pinSet())['status']).toBe('pending_approval');
      // `enable_tools` is a workspace write too: a new session asks before it loads a group.
      const enable = await fresh.callTool({
        name: 'enable_tools',
        arguments: { tools: ['pin_set'] }
      });
      expect(jsonOf(enable)['status']).toBe('pending_approval');
    });
  }

  it('lets the user replace a damaged list, and the tool runs again', async () => {
    await damage('blocked_categories', '[');
    expect(jsonOf(await pinSet())['status']).toBe('blocked');

    const saved = await app.caller.mcp.updateSettings({ blockedCategories: [] });

    expect(saved.unreadable).toBeUndefined();
    const after = await app.connectMCP({ sessionId: 'after-save' });
    expect(jsonOf(await pinSet(after))['status']).not.toBe('blocked');
  });
});

describe('the mcp.updateSettings door', () => {
  /** The input check's refusal: tRPC's BAD_REQUEST, before anything is saved. */
  const refused = async (write: Promise<unknown>) =>
    expect((await rejection<{ code: string }>(write)).code).toBe('BAD_REQUEST');

  it('refuses a block list with an entry that is not a name', async () => {
    await refused(
      app.caller.mcp.updateSettings({ blockedTools: ['pin_set', 5 as unknown as string] })
    );
    await refused(app.caller.mcp.updateSettings({ blockedCategories: ['pinned', ''] }));
    expect((await app.caller.mcp.getSettings()).blockedTools).toEqual([]);
  });

  it('refuses a policy with an unknown key or decision', async () => {
    const rows = { workspace: 'ask', appDelete: 'ask', database: 'ask' } as const;
    await refused(
      app.caller.mcp.updateSettings({ toolPolicy: { ...rows, toolOverides: {} } as typeof rows })
    );
    await refused(
      app.caller.mcp.updateSettings({
        toolPolicy: { ...rows, toolOverrides: { pin_set: 'deny' as 'ask' } }
      })
    );
    expect((await app.caller.mcp.getSettings()).toolPolicy).toEqual({
      workspace: 'allow',
      appDelete: 'ask',
      database: 'ask'
    });
  });
});
