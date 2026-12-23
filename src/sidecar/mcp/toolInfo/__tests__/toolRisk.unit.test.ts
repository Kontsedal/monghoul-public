import { describe, expect, it } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { defaultMCPToolPolicy, type MCPRiskClass } from '@shared/mcp/mcpApprovals';
import { defaultMCPScope } from '@shared/mcp/mcpScope';
import { createMCPServer, type MCPDependencies } from '@sidecar/mcp/mcpServer';
import { riskOf, TOOL_RISK } from '@sidecar/mcp/toolInfo/toolRisk';

/** The map read by a name known only at run time. */
const TOOL_RISK_BY_NAME: Readonly<Record<string, string | undefined>> = TOOL_RISK;

/**
 * The same drift check `toolCategories.unit.test.ts` runs, over the map that decides whether a call is
 * gated. A gap here fails safe: `riskOf` answers `destructive` for an unclassified tool, so the
 * failure a gap produces is a harmless read that starts asking the user for approval, and the
 * user learns to click through prompts.
 */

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

/** Every tool name the server actually registers — see `toolCategories.unit.test.ts` for the switch. */
async function listAllRegisteredToolNames(): Promise<string[]> {
  const previous = process.env['MONGHOUL_MCP_EXPOSE_ALL'];
  process.env['MONGHOUL_MCP_EXPOSE_ALL'] = 'true';
  try {
    const server = createMCPServer(STUB_DEPS);
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'risk-drift-check', version: '0.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const result = await client.listTools();
    return result.tools.map((t) => t.name);
  } finally {
    if (previous === undefined) delete process.env['MONGHOUL_MCP_EXPOSE_ALL'];
    else process.env['MONGHOUL_MCP_EXPOSE_ALL'] = previous;
  }
}

describe('TOOL_RISK', () => {
  describe('drift against the registered tools', () => {
    it('classifies every tool the server registers', async () => {
      const registered = await listAllRegisteredToolNames();

      const unclassified = registered.filter((name) => !TOOL_RISK_BY_NAME[name]);

      // Named in the message because the fix is "add it to toolRisk.ts", and knowing WHICH tool
      // is the entire diagnostic.
      expect(unclassified, `unclassified MCP tools: ${unclassified.join(', ')}`).toEqual([]);
    });

    it('classifies no tool the server does not register', async () => {
      const registered = new Set(await listAllRegisteredToolNames());

      const stale = Object.keys(TOOL_RISK).filter((name) => !registered.has(name));

      expect(stale, `stale TOOL_RISK entries: ${stale.join(', ')}`).toEqual([]);
    });

    /** Belt and braces: name-for-name, not just count-for-count. */
    it('matches the registered surface exactly', async () => {
      const registered = [...new Set(await listAllRegisteredToolNames())].sort();

      expect(Object.keys(TOOL_RISK).sort()).toEqual(registered);
    });
  });

  describe('the map itself', () => {
    it('assigns only classes in the MCPRiskClass union', () => {
      const declared = new Set<string>(['read', 'write', 'destructive']);

      const unknown = Object.values(TOOL_RISK).filter((risk) => !declared.has(risk));

      expect(unknown).toEqual([]);
    });

    /**
     * Pinned as numbers so a reclassification is a deliberate decision rather than a side effect.
     * The destructive count is the one that matters most: growing the set silently changes the
     * product's noise level for everyone who left the default on. Which of the two permanent ROWS
     * each of the nine lands in is `toolTouches.unit.test.ts`'s business.
     */
    it('keeps the split at 44 read / 45 write / 9 destructive', () => {
      const byClass = (risk: MCPRiskClass) =>
        Object.entries(TOOL_RISK).filter(([, value]) => value === risk);

      // `enable_tools` and `disable_tools` are writes: they mutate which tools the session exposes,
      // the model changing its own reach, so the one call that widens the surface must be gated.
      // `query_explain` reads a plan and gates its analyze itself.
      expect(byClass('read')).toHaveLength(44);
      expect(byClass('write')).toHaveLength(45);
      expect(byClass('destructive')).toHaveLength(9);
    });

    it('names exactly the nine destructive tools', () => {
      const destructive = Object.entries(TOOL_RISK)
        .filter(([, risk]) => risk === 'destructive')
        .map(([name]) => name)
        .sort();

      expect(destructive).toEqual([
        'activity_clear',
        'favorite_remove',
        'mongodb_collection_copy',
        'mongodb_database_copy',
        'operation_cancel',
        'profile_delete',
        'query_execute',
        'sidebar_node_remove',
        'theme_delete'
      ]);
    });
  });

  describe('riskOf', () => {
    it('answers the mapped class for a known tool', () => {
      expect(riskOf('profile_list')).toBe('read');
      expect(riskOf('workspace_open')).toBe('write');
      expect(riskOf('query_execute')).toBe('destructive');
    });

    /** Fails CLOSED — the opposite of the category map's stay-enabled default, deliberately. */
    it('answers destructive for a tool nobody classified', () => {
      expect(riskOf('never_registered')).toBe('destructive');
    });
  });
});
