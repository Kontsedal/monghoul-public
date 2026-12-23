import { describe, expect, it } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { defaultMCPToolPolicy } from '@shared/mcp/mcpApprovals';
import { compareCategoryTools, type MCPCategoryTool } from '@shared/mcp/mcpCategories';
import { defaultMCPScope } from '@shared/mcp/mcpScope';
import { createMCPServer, type MCPDependencies } from '@sidecar/mcp/mcpServer';
import {
  CATEGORY_NOTES,
  deriveToolSummary,
  TOOL_CATEGORIES,
  type ToolCategory
} from '@sidecar/mcp/toolInfo/toolCategories';

/** The map read by a name known only at run time. */
const TOOL_CATEGORIES_BY_NAME: Readonly<Record<string, string | undefined>> = TOOL_CATEGORIES;

/**
 * `toolCategories.ts` opens with "Every tool registered with `server.tool(...)` below MUST appear
 * here", an invariant with no enforcement. Breaking it is quiet: `mcpServer.ts` logs a warning
 * and leaves an uncategorised tool ENABLED, so a new tool that nobody added to the map ships
 * permanently visible, outside the lazy-loading scheme, and inflates every AI client's context.
 *
 * The drift check below boots the real server with the `MONGHOUL_MCP_EXPOSE_ALL` escape hatch
 * (so `tools/list` returns the complete surface) and compares that against the map in both
 * directions. A stale entry for a deleted tool is the other half: `discover_tools` would
 * advertise a name `enable_tools` can never expose.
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

/**
 * Every tool name the server actually registers. `MONGHOUL_MCP_EXPOSE_ALL` is the only way to see
 * the hidden categories without enabling them one by one, which would itself depend on the map
 * being correct.
 */
async function listAllRegisteredToolNames(): Promise<string[]> {
  const previous = process.env['MONGHOUL_MCP_EXPOSE_ALL'];
  process.env['MONGHOUL_MCP_EXPOSE_ALL'] = 'true';
  try {
    const server = createMCPServer(STUB_DEPS);
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'drift-check', version: '0.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const result = await client.listTools();
    return result.tools.map((t) => t.name);
  } finally {
    if (previous === undefined) delete process.env['MONGHOUL_MCP_EXPOSE_ALL'];
    else process.env['MONGHOUL_MCP_EXPOSE_ALL'] = previous;
  }
}

describe('TOOL_CATEGORIES', () => {
  describe('drift against the registered tools', () => {
    it('categorises every tool the server registers', async () => {
      const registered = await listAllRegisteredToolNames();

      const uncategorised = registered.filter((name) => !TOOL_CATEGORIES_BY_NAME[name]);

      // Named in the message because the fix is "add it to toolCategories.ts", and knowing
      // WHICH tool is the entire diagnostic.
      expect(uncategorised, `uncategorised MCP tools: ${uncategorised.join(', ')}`).toEqual([]);
    });

    it('lists no tool the server does not register', async () => {
      const registered = new Set(await listAllRegisteredToolNames());

      const stale = Object.keys(TOOL_CATEGORIES).filter((name) => !registered.has(name));

      expect(stale, `stale TOOL_CATEGORIES entries: ${stale.join(', ')}`).toEqual([]);
    });

    /** Belt and braces: the two sets being subsets of each other means they are equal. */
    it('matches the registered surface exactly', async () => {
      const registered = await listAllRegisteredToolNames();

      expect(new Set(Object.keys(TOOL_CATEGORIES)).size).toBe(new Set(registered).size);
    });

    it('registers no tool twice', async () => {
      const registered = await listAllRegisteredToolNames();

      expect(registered.length).toBe(new Set(registered).size);
    });
  });

  describe('the map itself', () => {
    it('assigns only categories declared in the ToolCategory union', async () => {
      // The union has no runtime representation, so the declared set is the one the notes and
      // the map agree on — every value must be one the map itself uses as a key elsewhere.
      const declared = new Set<string>([
        'essentials',
        'meta',
        'schema',
        'redis',
        'tabs',
        'panels',
        'windows',
        'charts',
        'connections-admin',
        'pinned',
        'favorites',
        'logs',
        'tasks',
        'clone-data',
        'themes',
        'sidebar',
        'replica'
      ]);

      const unknown = Object.values(TOOL_CATEGORIES).filter((c) => !declared.has(c));

      expect(unknown).toEqual([]);
    });

    /**
     * Every category in the union must actually own a tool. An empty category is a name
     * `enable_tools` accepts and `discover_tools` shows, which then exposes nothing.
     */
    it("puts each PostgreSQL map tool in its MongoDB twin's category", () => {
      const twins = Object.keys(TOOL_CATEGORIES_BY_NAME).filter((name) =>
        name.startsWith('postgresql_map_')
      );
      expect(twins).toHaveLength(6);
      for (const name of twins) {
        expect([name, TOOL_CATEGORIES_BY_NAME[name]]).toEqual([
          name,
          TOOL_CATEGORIES_BY_NAME[name.replace('postgresql_', 'mongodb_')]
        ]);
      }
      expect(TOOL_CATEGORIES_BY_NAME['postgresql_map_findings']).toBe('schema');
    });

    it('leaves no category empty', () => {
      const used = new Set(Object.values(TOOL_CATEGORIES));

      for (const category of [
        'essentials',
        'meta',
        'schema',
        'redis',
        'tabs',
        'panels',
        'windows',
        'charts',
        'connections-admin',
        'pinned',
        'favorites',
        'logs',
        'tasks',
        'clone-data',
        'themes',
        'sidebar',
        'replica'
      ] as ToolCategory[]) {
        expect(used.has(category), `category "${category}" owns no tools`).toBe(true);
      }
    });

    /**
     * `essentials` and `meta` are the always-visible surface, so their size is the default
     * context cost imposed on every MCP client. Pinned as a number so growing it is a deliberate
     * decision rather than a side effect of adding a tool.
     */
    it('keeps the always-visible surface at 13 essentials and 3 meta-tools', () => {
      const byCategory = (c: ToolCategory) =>
        Object.entries(TOOL_CATEGORIES).filter(([, v]) => v === c);

      // `server_info` and `resource_describe` are essentials, as are `result_get` and
      // `operation_get`; `query_explain` sits beside `query_execute`, so a client reads a plan with
      // no enable step. The meta tools are `discover_tools`, `enable_tools` and `disable_tools`.
      expect(byCategory('essentials')).toHaveLength(13);
      expect(byCategory('meta')).toHaveLength(3);
    });

    it('gives every hidden category an explanatory note', () => {
      const hidden = new Set(
        Object.values(TOOL_CATEGORIES).filter((c) => c !== 'essentials' && c !== 'meta')
      );

      const missing = [...hidden].filter((c) => !CATEGORY_NOTES[c]);

      expect(missing, `categories with no note: ${missing.join(', ')}`).toEqual([]);
    });

    /**
     * The always-visible categories deliberately have NO note — `discover_tools` only describes
     * what the client cannot already see, so a note here would be dead text.
     */
    it('gives the always-visible categories no note', () => {
      expect(CATEGORY_NOTES.essentials).toBeUndefined();
      expect(CATEGORY_NOTES.meta).toBeUndefined();
    });

    it('notes nothing for a category that does not exist', () => {
      const declared = new Set(Object.values(TOOL_CATEGORIES));

      const orphaned = Object.keys(CATEGORY_NOTES).filter((c) => !declared.has(c as ToolCategory));

      expect(orphaned).toEqual([]);
    });
  });

  describe('deriveToolSummary', () => {
    it('returns an empty string for a missing description', () => {
      expect(deriveToolSummary(undefined)).toBe('');
      expect(deriveToolSummary('')).toBe('');
    });

    it('keeps a short single-sentence description whole', () => {
      expect(deriveToolSummary('Lists every saved connection.')).toBe(
        'Lists every saved connection.'
      );
    });

    it('takes only the first sentence', () => {
      expect(deriveToolSummary('Runs a query. Then does more. And more.')).toBe('Runs a query.');
    });

    it('splits on question and exclamation marks too', () => {
      expect(deriveToolSummary('Which tab? The active one.')).toBe('Which tab?');
      expect(deriveToolSummary('Careful! This drops data.')).toBe('Careful!');
    });

    /** No sentence-ending punctuation at all — the whole string is the first sentence. */
    it('returns the whole string when there is no sentence break', () => {
      expect(deriveToolSummary('Lists every saved connection')).toBe(
        'Lists every saved connection'
      );
    });

    /**
     * The split requires WHITESPACE after the punctuation, so a decimal or an abbreviation does
     * not cut the sentence short. Worth pinning — `1.5` reads as a sentence break to a naive
     * `split('.')`.
     */
    it('does not split on a period with no following space', () => {
      expect(deriveToolSummary('Samples 1.5% of documents. Then stops.')).toBe(
        'Samples 1.5% of documents.'
      );
    });

    it('truncates a long first sentence to 110 characters including the ellipsis', () => {
      const long = `${'a'.repeat(200)}.`;

      const summary = deriveToolSummary(long);

      expect(summary).toHaveLength(110);
      expect(summary.endsWith('...')).toBe(true);
    });

    it('does not truncate a sentence exactly at the limit', () => {
      const exact = 'b'.repeat(110);

      expect(deriveToolSummary(exact)).toBe(exact);
    });

    it('truncates one character past the limit', () => {
      const overBy1 = 'c'.repeat(111);

      expect(deriveToolSummary(overBy1)).toHaveLength(110);
    });

    /**
     * Every real tool description must survive this unchanged in the sense that matters: the
     * summary `discover_tools` shows an AI client is never empty, or the tool is undiscoverable
     * in practice even once its category is enabled.
     */
    it('produces a non-empty summary for every registered tool description', async () => {
      const previous = process.env['MONGHOUL_MCP_EXPOSE_ALL'];
      process.env['MONGHOUL_MCP_EXPOSE_ALL'] = 'true';
      try {
        const server = createMCPServer(STUB_DEPS);
        const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: 'summary-check', version: '0.0.0' });
        await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
        const { tools } = await client.listTools();

        const blank = tools
          .filter((t) => deriveToolSummary(t.description).trim() === '')
          .map((t) => t.name);

        expect(blank, `tools with no usable summary: ${blank.join(', ')}`).toEqual([]);
      } finally {
        if (previous === undefined) delete process.env['MONGHOUL_MCP_EXPOSE_ALL'];
        else process.env['MONGHOUL_MCP_EXPOSE_ALL'] = previous;
      }
    });
  });

  /**
   * The order an opened tool group lists its tools in. Sorted server-side rather than in the
   * renderer so two reads of the same group cannot disagree — and most-dangerous-first because
   * someone who opened the group is looking for the one that would worry them, not for `a`.
   */
  describe('compareCategoryTools', () => {
    const tool = (name: string, risk: MCPCategoryTool['risk']): MCPCategoryTool => ({
      name,
      risk,
      // Irrelevant to the ordering, which is the whole point: the comparator reads risk and name
      // and nothing else, so a copy change can never reshuffle a list.
      summary: 'unused by the comparator',
      blocked: false,
      tier: null
    });

    it('puts the most dangerous first', () => {
      const sorted = [
        tool('profile_list', 'read'),
        tool('profile_create', 'write'),
        tool('profile_delete', 'destructive')
      ]
        .sort(compareCategoryTools)
        .map((entry) => entry.name);

      expect(sorted).toEqual(['profile_delete', 'profile_create', 'profile_list']);
    });

    it('breaks a tie by name, so the order is total', () => {
      const sorted = [tool('profile_test', 'write'), tool('profile_create', 'write')]
        .sort(compareCategoryTools)
        .map((entry) => entry.name);

      expect(sorted).toEqual(['profile_create', 'profile_test']);
    });

    /** A comparator that is not stable across equal inputs makes a list jump between renders. */
    it('answers zero only for the same tool', () => {
      expect(compareCategoryTools(tool('a', 'write'), tool('a', 'write'))).toBe(0);
      expect(compareCategoryTools(tool('a', 'write'), tool('b', 'write'))).toBeLessThan(0);
      expect(compareCategoryTools(tool('b', 'read'), tool('a', 'destructive'))).toBeGreaterThan(0);
    });
  });
});
