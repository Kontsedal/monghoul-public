import { describe, expect, it } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { defaultMCPToolPolicy } from '@shared/mcp/mcpApprovals';
import { defaultMCPScope } from '@shared/mcp/mcpScope';
import { toolBlockOf } from '@sidecar/mcp/access/toolBlocks';
import { createMCPServer, type MCPDependencies } from '@sidecar/mcp/mcpServer';
import { isToolName, TOOL_NAMES } from '@sidecar/mcp/toolInfo/toolNames';

/**
 * The one block predicate and the closed name list it reads.
 *
 * `toolCategoryBlocks.unit.test.ts` holds each caller's refusal through a real session; this file holds
 * the predicate's own answers, and that the server registers exactly `TOOL_NAMES`.
 */

describe('toolBlockOf', () => {
  it('answers the tool switch for a tool switched off by name', () => {
    expect(toolBlockOf({ blockedTools: ['chart_set'] }, 'chart_set')).toEqual({
      kind: 'tool'
    });
  });

  it('answers the group for a tool whose category is blocked', () => {
    expect(toolBlockOf({ blockedCategories: ['charts'] }, 'chart_set')).toEqual({
      kind: 'category',
      category: 'charts'
    });
  });

  it('answers the group when both are off, so no reader says the rest of the group works', () => {
    expect(
      toolBlockOf({ blockedTools: ['chart_set'], blockedCategories: ['charts'] }, 'chart_set')
    ).toEqual({ kind: 'category', category: 'charts' });
  });

  it('answers nothing for a tool of another blocked group, or with nothing blocked', () => {
    expect(toolBlockOf({ blockedCategories: ['themes'] }, 'chart_set')).toBeNull();
    expect(toolBlockOf({ blockedTools: [], blockedCategories: [] }, 'chart_set')).toBeNull();
  });

  it('keeps the v1 effect of a stored essentials name, which the screen offers no switch for', () => {
    expect(toolBlockOf({ blockedTools: ['query_execute'] }, 'query_execute')).toEqual({
      kind: 'tool'
    });
  });

  it('blocks nothing for a name that is not a tool, unless that name is stored', () => {
    expect(toolBlockOf({ blockedCategories: ['charts'] }, 'no_such_tool')).toBeNull();
    expect(toolBlockOf({ blockedTools: ['no_such_tool'] }, 'no_such_tool')).toEqual({
      kind: 'tool'
    });
  });

  it('reads missing lists as empty, so an unreadable setting blocks nothing and throws nothing', () => {
    expect(toolBlockOf({}, 'chart_set')).toBeNull();
  });
});

describe('TOOL_NAMES', () => {
  it('holds each name once', () => {
    expect(new Set(TOOL_NAMES).size).toBe(TOOL_NAMES.length);
  });

  it('is exactly what the server registers', async () => {
    const previous = process.env['MONGHOUL_MCP_EXPOSE_ALL'];
    process.env['MONGHOUL_MCP_EXPOSE_ALL'] = 'true';
    try {
      const deps = {
        mcpSettings: {
          get: () => ({
            scope: defaultMCPScope(),
            toolPolicy: defaultMCPToolPolicy(),
            blockedCategories: [],
            blockedTools: []
          })
        },
        mcpActivityModel: { record: async () => null, resolve: async () => null }
      } as unknown as MCPDependencies;
      const server = createMCPServer(deps);
      const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: 'tool-names-check', version: '0.0.0' });
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      const registered = (await client.listTools()).tools.map((tool) => tool.name).sort();
      await client.close();

      expect(registered).toEqual([...TOOL_NAMES].sort());
    } finally {
      if (previous === undefined) delete process.env['MONGHOUL_MCP_EXPOSE_ALL'];
      else process.env['MONGHOUL_MCP_EXPOSE_ALL'] = previous;
    }
  });

  it('knows its own names and nothing else', () => {
    expect(isToolName('query_execute')).toBe(true);
    // A v1 name is retired: it is not in the list.
    expect(isToolName('execute_query')).toBe(false);
    expect(isToolName('')).toBe(false);
  });
});
