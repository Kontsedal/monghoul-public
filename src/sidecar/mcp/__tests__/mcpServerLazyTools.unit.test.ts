import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { defaultMCPToolPolicy } from '@shared/mcp/mcpApprovals';
import { defaultMCPScope } from '@shared/mcp/mcpScope';
import { createMCPServer, type MCPDependencies } from '@sidecar/mcp/mcpServer';

// The meta-tools (discover_tools / enable_tools / disable_tools) don't touch
// any of the injected services, so a deps object carrying only the settings the
// access-scope gate reads is enough to drive them through an in-memory pair.
// Scope enforcement itself is `mcpScopeEnforcement.unit.test.ts`.
const STUB_DEPS = {
  // `toolPolicy` and the activity model are read by the tool wrapper on EVERY call, so a stub
  // without them boots but cannot answer one.
  mcpSettings: {
    get: () => ({
      scope: defaultMCPScope(),
      toolPolicy: defaultMCPToolPolicy(),
      blockedCategories: []
    })
  },
  mcpActivityModel: { record: async () => null, resolve: async () => null }
} as unknown as MCPDependencies;

const ESSENTIAL_TOOL_NAMES = new Set([
  'server_info',
  'profile_list',
  'resource_list',
  'resource_describe',
  'query_execute',
  'query_explain',
  'operation_get',
  'result_get',
  'workspace_open',
  'workspace_get',
  'workspace_update',
  'tab_activate',
  'toast_show'
]);

const META_TOOL_NAMES = new Set(['discover_tools', 'enable_tools', 'disable_tools']);

async function makeClient(): Promise<{ client: Client }> {
  const server = createMCPServer(STUB_DEPS);
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client };
}

async function listToolNames(client: Client): Promise<string[]> {
  const result = await client.listTools();
  return result.tools.map((t) => t.name);
}

function parseTextResult(result: {
  content: Array<{ type: string; text?: string }>;
  isError?: boolean;
}): any {
  const first = result.content[0];
  if (first?.type !== 'text' || !first.text) {
    throw new Error(`Expected text content in tool result, got: ${JSON.stringify(result)}`);
  }
  if (result.isError) {
    throw new Error(`Tool returned isError=true: ${first.text}`);
  }
  try {
    return JSON.parse(first.text);
  } catch {
    throw new Error(`Tool result was not JSON. Raw text: ${first.text}`);
  }
}

describe('MCP lazy tool exposure', () => {
  let client: Client;

  beforeEach(async () => {
    ({ client } = await makeClient());
  });

  describe('initial state', () => {
    it('only essentials and meta-tools are exposed by default', async () => {
      const names = await listToolNames(client);
      const exposed = new Set(names);

      for (const name of ESSENTIAL_TOOL_NAMES) {
        expect(exposed.has(name)).toBe(true);
      }
      for (const name of META_TOOL_NAMES) {
        expect(exposed.has(name)).toBe(true);
      }
      expect(exposed.has('theme_list')).toBe(false);
      expect(exposed.has('chart_set')).toBe(false);
      expect(exposed.has('mongodb_replica_status')).toBe(false);

      expect(names.length).toBe(ESSENTIAL_TOOL_NAMES.size + META_TOOL_NAMES.size);
    });
  });

  describe('discover_tools', () => {
    it('groups hidden tools by category and excludes essentials/meta', async () => {
      const raw = await client.callTool({ name: 'discover_tools', arguments: {} });
      const result = parseTextResult(raw as any);

      expect(result.categories).toBeDefined();
      expect(Array.isArray(result.categories.themes)).toBe(true);
      expect(result.categories.themes.map((t: any) => t.name)).toContain('theme_list');
      expect(result.categories.charts).toBeDefined();
      expect(result.categories.charts[0].name).toBe('chart_set');
      expect(result.categories.charts[0].summary.length).toBeGreaterThan(0);

      expect(result.categories.essentials).toBeUndefined();
      expect(result.categories.meta).toBeUndefined();
    });

    it('filters by category when provided', async () => {
      const raw = await client.callTool({
        name: 'discover_tools',
        arguments: { category: 'charts' }
      });
      const result = parseTextResult(raw as any);
      expect(Object.keys(result.categories)).toEqual(['charts']);
    });
  });

  describe('enable_tools', () => {
    it('enables a single category and tools/list reflects the change', async () => {
      const enableRaw = await client.callTool({
        name: 'enable_tools',
        arguments: { categories: ['themes'] }
      });
      const enableResult = parseTextResult(enableRaw as any);

      expect(enableResult.enabled).toContain('theme_list');
      expect(enableResult.enabled).toContain('theme_create');
      expect(enableResult.notes.themes).toBeDefined();

      const names = await listToolNames(client);
      expect(names).toContain('theme_list');
      expect(names).toContain('theme_create');
      expect(names).not.toContain('chart_set');
    });

    it('enables specific tools by name', async () => {
      const raw = await client.callTool({
        name: 'enable_tools',
        arguments: { tools: ['chart_set'] }
      });
      const result = parseTextResult(raw as any);
      expect(result.enabled).toEqual(['chart_set']);
      expect(result.notes.charts).toBeDefined();

      const names = await listToolNames(client);
      expect(names).toContain('chart_set');
      expect(names).not.toContain('theme_list');
    });

    it('enables every category when given the "*" wildcard', async () => {
      const raw = await client.callTool({
        name: 'enable_tools',
        arguments: { categories: ['*'] }
      });
      const result = parseTextResult(raw as any);

      // 98 tools are registered. Essentials (13) and meta (3) are already enabled, so the wildcard
      // enables 98 - 16 = 82.
      expect(result.enabled.length).toBe(82);

      const names = await listToolNames(client);
      expect(names.length).toBe(98);
    });

    it('reports unknown categories/tools without failing', async () => {
      const raw = await client.callTool({
        name: 'enable_tools',
        arguments: { categories: ['not-a-real-category'], tools: ['no_such_tool'] }
      });
      const result = parseTextResult(raw as any);
      expect(result.unknown).toContain('not-a-real-category');
      expect(result.unknown).toContain('no_such_tool');
      expect(result.enabled).toEqual([]);
    });
  });

  describe('disable_tools', () => {
    it('allOptional: true returns the surface to essentials + meta', async () => {
      await client.callTool({ name: 'enable_tools', arguments: { categories: ['*'] } });
      expect((await listToolNames(client)).length).toBe(98);

      const raw = await client.callTool({
        name: 'disable_tools',
        arguments: { allOptional: true }
      });
      const result = parseTextResult(raw as any);
      expect(result.disabled.length).toBe(82);

      const names = new Set(await listToolNames(client));
      expect(names.size).toBe(ESSENTIAL_TOOL_NAMES.size + META_TOOL_NAMES.size);
      for (const name of ESSENTIAL_TOOL_NAMES) expect(names.has(name)).toBe(true);
      for (const name of META_TOOL_NAMES) expect(names.has(name)).toBe(true);
    });

    it('disables a single category', async () => {
      await client.callTool({
        name: 'enable_tools',
        arguments: { categories: ['themes', 'charts'] }
      });
      const raw = await client.callTool({
        name: 'disable_tools',
        arguments: { categories: ['charts'] }
      });
      const result = parseTextResult(raw as any);
      expect(result.disabled).toContain('chart_set');

      const names = await listToolNames(client);
      expect(names).not.toContain('chart_set');
      expect(names).toContain('theme_list'); // themes still on
    });

    it('never disables essentials even when their names are passed', async () => {
      const raw = await client.callTool({
        name: 'disable_tools',
        arguments: { tools: ['query_execute', 'toast_show'] }
      });
      const result = parseTextResult(raw as any);
      expect(result.disabled).toEqual([]);

      const names = await listToolNames(client);
      expect(names).toContain('query_execute');
      expect(names).toContain('toast_show');
    });
  });
});

// MONGHOUL_MCP_EXPOSE_ALL forces every tool into the initial tools/list snapshot.
// This is the escape hatch for clients (e.g. Claude Code) that snapshot the tool
// list once at connect and never re-fetch on notifications/tools/list_changed —
// for them the lazy enable_tools flow leaves most tools permanently uncallable.
describe('MCP eager tool exposure (MONGHOUL_MCP_EXPOSE_ALL)', () => {
  const prevEnv = process.env['MONGHOUL_MCP_EXPOSE_ALL'];
  let client: Client;

  beforeEach(async () => {
    process.env['MONGHOUL_MCP_EXPOSE_ALL'] = '1';
    ({ client } = await makeClient());
  });

  afterEach(() => {
    if (prevEnv === undefined) delete process.env['MONGHOUL_MCP_EXPOSE_ALL'];
    else process.env['MONGHOUL_MCP_EXPOSE_ALL'] = prevEnv;
  });

  it('exposes every tool in the initial tools/list — no enable step needed', async () => {
    const names = await listToolNames(client);

    expect(names.length).toBe(98);

    expect(names).toContain('tab_open_markdown');
    expect(names).toContain('theme_list');
    expect(names).toContain('chart_set');
    expect(names).toContain('mongodb_replica_status');

    for (const name of ESSENTIAL_TOOL_NAMES) expect(names).toContain(name);
    for (const name of META_TOOL_NAMES) expect(names).toContain(name);

    // The instructions prompt swaps to the eager variant (the lazy "Tool
    // Loading" section is gone), confirming the prompt the AI receives matches.
    const instructions = client.getInstructions() ?? '';
    expect(instructions).toContain('All Monghoul tools are already exposed');
    expect(instructions).not.toContain('Only essential tools are loaded by default');
  });

  it('disable_tools is a no-op and never strands a callable tool', async () => {
    const raw = await client.callTool({
      name: 'disable_tools',
      arguments: { allOptional: true }
    });
    const result = parseTextResult(raw as any);

    expect(result.disabled).toEqual([]);
    expect(result.note).toContain('MONGHOUL_MCP_EXPOSE_ALL');

    // The surface is unchanged: every tool the client snapshotted stays callable.
    expect((await listToolNames(client)).length).toBe(98);
  });

  it('parses common truthy values (true/yes/on)', async () => {
    for (const truthy of ['true', 'yes', 'on', '1']) {
      process.env['MONGHOUL_MCP_EXPOSE_ALL'] = truthy;
      const { client: c } = await makeClient();
      expect((await listToolNames(c)).length).toBe(98);
    }
  });
});
