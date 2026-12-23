import { describe, expect, it, mock } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { defaultMCPToolPolicy } from '@shared/mcp/mcpApprovals';
import { defaultMCPScope } from '@shared/mcp/mcpScope';
import { V1_TOOL_MAP } from '@shared/mcp/mcpToolNames';
import { toolArgsView } from '@sidecar/mcp/access/mcpTargetArgs';
import {
  MCP_INSTRUCTIONS,
  MCP_INSTRUCTIONS_EAGER,
  MCP_SCOPE_INSTRUCTIONS
} from '@sidecar/mcp/instructions';
import { createMCPServer, type MCPDependencies } from '@sidecar/mcp/mcpServer';
import { CATEGORY_NOTES } from '@sidecar/mcp/toolInfo/toolCategories';
import { TOOL_NAMES } from '@sidecar/mcp/toolInfo/toolNames';
import { toolSummary } from '@sidecar/mcp/toolInfo/toolSummaries';
import type { ZodType } from 'zod';

/**
 * The v2 catalog as a client sees it: each retired name answers not found with no audit row, no
 * assistant-facing text names a v1 tool, and every example parses against its tool's schema.
 */

const GENERATION = 'GENERATION';

function deps(settings: Record<string, unknown> = {}) {
  const record = mock(async () => null);
  return {
    record,
    deps: {
      mcpSettings: {
        get: () => ({
          scope: defaultMCPScope(),
          toolPolicy: defaultMCPToolPolicy(),
          blockedCategories: [],
          blockedTools: [],
          ...settings
        })
      },
      mcpActivityModel: { record, resolve: async () => null },
      queryRunCoordinator: { registry: { generation: GENERATION } }
    } as unknown as MCPDependencies
  };
}

async function connect(settings: Record<string, unknown> = {}) {
  const made = deps(settings);
  const server = createMCPServer(made.deps);
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  await client.callTool({ name: 'enable_tools', arguments: { categories: ['*'] } });
  return { client, server, record: made.record };
}

/** The input schema each tool registered with. The SDK keeps them on the server. */
function inputSchemas(server: unknown): Record<string, ZodType> {
  const tools = (server as { _registeredTools: Record<string, { inputSchema?: ZodType }> })
    ._registeredTools;
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => [name, tool.inputSchema as ZodType])
  );
}

const RETIRED = Object.keys(V1_TOOL_MAP).filter(
  (name) => !(TOOL_NAMES as readonly string[]).includes(name)
);

describe('the v2 catalog', () => {
  it('registers the 98 tools of TOOL_NAMES, each with a strict input schema', async () => {
    const { client, server } = await connect();
    const listed = (await client.listTools()).tools.map((tool) => tool.name).sort();
    expect(listed).toEqual([...TOOL_NAMES].sort());
    expect(listed).toHaveLength(98);

    // Strict: an unknown key fails instead of being dropped.
    const schemas = inputSchemas(server);
    for (const name of TOOL_NAMES) {
      const schema = schemas[name];
      expect(schema, name).toBeDefined();
      expect(schema?.safeParse({ notAnArgument: 1 }).success, name).toBe(false);
    }
  });

  it('answers each retired v1 name as an unknown tool, and writes no audit row', async () => {
    expect(RETIRED.length).toBe(79);
    const { client, record } = await connect();
    // `connect` enables every group, which writes its own row.
    record.mockClear();
    for (const name of RETIRED) {
      const answer = await client
        .callTool({ name, arguments: {} })
        .then((result) => (result as { content: Array<{ text?: string }> }).content[0]?.text ?? '')
        .catch((error: Error) => error.message);
      expect(answer, name).toContain('not found');
    }
    expect(record).not.toHaveBeenCalled();
  });
});

describe('server_info', () => {
  it('publishes the API version, the generation, the providers and the catalog', async () => {
    const { client } = await connect();
    const raw = (await client.callTool({ name: 'server_info', arguments: {} })) as {
      structuredContent?: Record<string, any>;
    };
    const info = raw.structuredContent as Record<string, any>;

    expect(info['apiVersion']).toBe(2);
    expect(info['runtimeGeneration']).toBe(GENERATION);
    expect(info['providers']).toEqual([
      expect.objectContaining({ id: 'mongodb', requestVersions: [1], resultVersions: [1] }),
      // MCP uses the PostgreSQL catalog, takes a PostgreSQL request and serves its Database Map.
      {
        id: 'postgresql',
        features: ['catalog', 'databaseMap'],
        requestVersions: [1],
        resultVersions: [1]
      },
      // ClickHouse: MCP serves its catalog, query_execute takes its request, and it has a map.
      {
        id: 'clickhouse',
        features: ['catalog', 'databaseMap'],
        requestVersions: [1],
        resultVersions: [1]
      },
      // SQLite: MCP serves its catalog, its requests and its map.
      {
        id: 'sqlite',
        features: ['catalog', 'databaseMap'],
        requestVersions: [1],
        resultVersions: [1]
      },
      // Redis: MCP serves its catalog and takes its command request; it has no map.
      { id: 'redis', features: ['catalog'], requestVersions: [1], resultVersions: [1] }
    ]);
    expect(info['providers'][0].features).toContain('catalog');
    expect(info['tools']).toHaveLength(98);
    expect(info['renamedTools']['execute_query']).toEqual(['query_execute']);
    expect(info['renamedTools']['get_tab_result']).toEqual(['operation_get', 'result_get']);
  });

  it('names no tool the block filter refuses, in the catalog or in the name map', async () => {
    const { client } = await connect({
      blockedCategories: ['themes'],
      blockedTools: ['profile_delete']
    });
    const raw = (await client.callTool({ name: 'server_info', arguments: {} })) as {
      structuredContent?: Record<string, any>;
    };
    const info = raw.structuredContent as Record<string, any>;
    const names = (info['tools'] as Array<{ name: string }>).map((tool) => tool.name);

    expect(names).not.toContain('profile_delete');
    expect(names.some((name) => name.startsWith('theme_'))).toBe(false);
    expect(names).toContain('query_execute');
    const mapped = Object.values(info['renamedTools'] as Record<string, string[]>).flat();
    expect(mapped).not.toContain('profile_delete');
    expect(mapped.some((name) => name.startsWith('theme_'))).toBe(false);
    expect(info['renamedTools']['delete_connection']).toBeUndefined();
  });
});

/** Every `` `tool_name({...})` `` call a client is shown, with its JSON arguments. */
function examplesIn(text: string): Array<{ tool: string; args: string }> {
  // Only tool names: `print()` in the prompt is a query sandbox function.
  return [...text.matchAll(/`([a-z_]+)\(([^`]*)\)`/g)]
    .filter((match) => (TOOL_NAMES as readonly string[]).includes(match[1] as string))
    .map((match) => ({ tool: match[1] as string, args: match[2] as string }));
}

describe('the examples a client is shown', () => {
  const texts = [MCP_INSTRUCTIONS, ...Object.values(CATEGORY_NOTES)];

  it('finds the examples, so the check below is not empty', () => {
    expect(texts.flatMap(examplesIn).length).toBeGreaterThanOrEqual(10);
  });

  it('parses every example against its tool schema', async () => {
    const { server } = await connect();
    const schemas = inputSchemas(server);
    const failed: string[] = [];
    for (const { tool, args } of texts.flatMap(examplesIn)) {
      const schema = schemas[tool];
      const parsed = args.trim() === '' ? {} : JSON.parse(args);
      if (!schema?.safeParse(parsed).success) failed.push(`${tool}(${args})`);
    }
    expect(failed).toEqual([]);
  });
});

describe('the scope note', () => {
  it('says that a ClickHouse allowlist names databases, not where an INSERT writes', () => {
    expect(MCP_SCOPE_INSTRUCTIONS).toContain('not where the data goes');
    expect(MCP_SCOPE_INSTRUCTIONS).toContain('Buffer, Distributed or materialized view');
  });
});

describe('no assistant-facing text names a v1 tool', () => {
  const v1 = new RegExp(`\\b(${RETIRED.join('|')})\\b`);

  it('holds for the prompt, the scope note and the category notes', () => {
    for (const text of [
      MCP_INSTRUCTIONS,
      MCP_INSTRUCTIONS_EAGER,
      MCP_SCOPE_INSTRUCTIONS,
      ...Object.values(CATEGORY_NOTES)
    ]) {
      expect(text.match(v1)?.[0]).toBeUndefined();
    }
  });

  it('holds for every tool description and argument description', async () => {
    const { client } = await connect();
    for (const tool of (await client.listTools()).tools) {
      const shown = `${tool.description ?? ''} ${JSON.stringify(tool.inputSchema)}`;
      expect(shown.match(v1)?.[0], tool.name).toBeUndefined();
    }
  });
});

describe('resource_describe', () => {
  it('refuses a collection with no database before it reads anything', async () => {
    const { client } = await connect();
    const answer = (await client.callTool({
      name: 'resource_describe',
      arguments: { connectionId: 'c1', collectionName: 'orders' }
    })) as { content: Array<{ text?: string }>; isError?: boolean };
    expect(answer.isError).toBe(true);
    expect(answer.content[0]?.text).toBe('collectionName needs dbName.');
  });
});

describe('toolArgsView', () => {
  it('lifts query_execute’s request to the names the wrapper reads', () => {
    expect(
      toolArgsView('query_execute', {
        operationId: 'G.q1',
        connectionId: 'c1',
        request: {
          version: 1,
          providerId: 'mongodb',
          kind: 'javascript',
          database: 'shop',
          text: 'x'
        },
        limits: { resultLimit: 5 },
        presentation: { mode: 'tab', title: 'T' }
      })
    ).toEqual({
      operationId: 'G.q1',
      connectionId: 'c1',
      dbName: 'shop',
      code: 'x',
      // The code's engine, for the trail's redaction.
      providerId: 'mongodb',
      title: 'T',
      resultLimit: 5
    });
  });

  it('lifts the ID of favorite_remove to favoriteId, and only when it is a string', () => {
    expect(toolArgsView('favorite_remove', { id: 'f1', connectionId: 'c1' })).toEqual({
      id: 'f1',
      connectionId: 'c1',
      favoriteId: 'f1'
    });
    const wrong = { id: 7 };
    expect(toolArgsView('favorite_remove', wrong)).toBe(wrong);
    const absent = { connectionId: 'c1' };
    expect(toolArgsView('favorite_remove', absent)).toBe(absent);
  });

  it('lifts favorites.moveTo of profile_delete to moveToConnectionId', () => {
    expect(
      toolArgsView('profile_delete', { connectionId: 'c1', favorites: { moveTo: 'c2' } })
    ).toEqual({
      connectionId: 'c1',
      favorites: { moveTo: 'c2' },
      moveToConnectionId: 'c2'
    });
  });

  it('leaves profile_delete as it is when favorites.moveTo is absent or not a string', () => {
    for (const args of [
      { connectionId: 'c1' },
      { connectionId: 'c1', favorites: 'delete' },
      { connectionId: 'c1', favorites: null },
      { connectionId: 'c1', favorites: {} },
      { connectionId: 'c1', favorites: { moveTo: 3 } }
    ]) {
      expect(toolArgsView('profile_delete', args)).toBe(args);
    }
  });

  it('lifts the name of profile_create’s profile, keeping the profile nested', () => {
    expect(
      toolArgsView('profile_create', { profile: { name: 'Local', uri: 'mongodb://x' } })
    ).toEqual({ profile: { name: 'Local', uri: 'mongodb://x' }, name: 'Local' });
  });

  it('leaves profile_create as it is when the profile has no string name', () => {
    for (const args of [
      {},
      { profile: 'x' },
      { profile: null },
      { profile: {} },
      { profile: { name: 4 } }
    ]) {
      expect(toolArgsView('profile_create', args)).toBe(args);
    }
  });

  it('lifts locator.database to dbName for a tool other than query_execute', () => {
    expect(
      toolArgsView('resource_describe', {
        connectionId: 'c1',
        locator: { providerId: 'postgresql', database: 'shop', name: 't' }
      })
    ).toEqual({
      connectionId: 'c1',
      locator: { providerId: 'postgresql', database: 'shop', name: 't' },
      dbName: 'shop'
    });
  });

  it('names main for a SQLite locator, whatever database it carries', () => {
    expect(
      toolArgsView('pin_set', { locator: { providerId: 'sqlite', database: 'other' } })
    ).toEqual({ locator: { providerId: 'sqlite', database: 'other' }, dbName: 'main' });
    expect(toolArgsView('pin_set', { locator: { providerId: 'sqlite' } })).toEqual({
      locator: { providerId: 'sqlite' },
      dbName: 'main'
    });
  });

  it('lets an explicit dbName win over the locator', () => {
    const args = { dbName: 'chosen', locator: { providerId: 'postgresql', database: 'shop' } };
    expect(toolArgsView('resource_describe', args)).toBe(args);
    const sqlite = { dbName: 'chosen', locator: { providerId: 'sqlite' } };
    expect(toolArgsView('resource_describe', sqlite)).toBe(sqlite);
  });

  it('leaves a call as it is when the locator is absent or has no string database', () => {
    for (const args of [
      { connectionId: 'c1' },
      { locator: 'x' },
      { locator: null },
      { locator: { providerId: 'postgresql' } },
      { locator: { providerId: 'postgresql', database: 9 } }
    ]) {
      expect(toolArgsView('resource_describe', args)).toBe(args);
    }
  });

  it('leaves every other tool’s arguments as they are', () => {
    const args = { connectionId: 'c1', dbName: 'shop', request: { database: 'other' } };
    expect(toolArgsView('resource_list', args)).toBe(args);
    expect(toolArgsView('query_execute', undefined)).toBeUndefined();
  });
});

describe('an activity row with a v1 name', () => {
  it('reads as the v2 tool that carries it, with the direction a merge made an argument', () => {
    expect(toolSummary('execute_query')).toBe(toolSummary('query_execute'));
    expect(toolSummary('unpin_collection', { args: {} })).toContain('Unpin');
    expect(toolSummary('pin_collection', { args: {} })).toContain('Pin');
    expect(toolSummary('collapse_in_sidebar', { args: {} })).toContain('Collapse');
    expect(toolSummary('expand_in_sidebar', { args: {} })).toContain('Expand');
    expect(toolSummary('no_such_tool')).toBeNull();
  });
});
