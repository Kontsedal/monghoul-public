import { describe, expect, it } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { defaultMCPToolPolicy } from '@shared/mcp/mcpApprovals';
import type { ToolCategory } from '@shared/mcp/mcpCategories';
import { defaultMCPScope } from '@shared/mcp/mcpScope';
import { createMCPServer, type MCPDependencies } from '@sidecar/mcp/mcpServer';

/**
 * The user's half of the lazy-exposure scheme.
 *
 * Everything outside `essentials` and `meta` already starts hidden, and the assistant unhides
 * what it wants with `enable_tools` — an attack-surface control the MODEL performs on itself.
 * Until the block list, a user could not see what had been exposed and could not forbid anything,
 * while one `enable_tools({categories: ['*']})` unhid all of it.
 *
 * Three claims are pinned here, and the third is the one that matters:
 *
 * 1. `enable_tools` refuses a blocked category, and says so rather than quietly enabling less.
 * 2. `discover_tools` does not advertise what cannot be enabled.
 * 3. **A tool in a blocked category is refused at CALL time.** `toolHandles` is per session and
 *    `notifications/tools/list_changed` is not reliably deliverable mid-session, so a client that
 *    connected before the block still holds a callable handle. Without the per-call check the
 *    setting would only apply to sessions that started after it.
 */

function stubDeps(blockedCategories: ToolCategory[], blockedTools: string[] = []): MCPDependencies {
  return {
    mcpSettings: {
      get: () => ({
        scope: defaultMCPScope(),
        toolPolicy: defaultMCPToolPolicy(),
        blockedCategories,
        blockedTools
      })
    },
    mcpActivityModel: { record: async () => null, resolve: async () => null }
  } as unknown as MCPDependencies;
}

async function connect(deps: MCPDependencies) {
  const server = createMCPServer(deps);
  const client = new Client({ name: 'test', version: '1.0.0' }, { capabilities: {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, close: () => client.close() };
}

const jsonOf = (result: unknown): Record<string, unknown> => {
  const text = (result as { content: Array<{ text: string }> }).content[0]?.text ?? '{}';
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { text };
  }
};

/**
 * Whether a result is a BLOCK, rather than whether it succeeded.
 *
 * The deps here are the minimum a server needs to boot, so a tool that reaches a model this stub
 * does not carry fails on its own terms — `theme_list` answers "themesModel is undefined". That
 * is fine and is not what these cases are about: the claim is that the block gate did or did not
 * refuse the call before the handler ever ran.
 */
const isBlocked = (result: unknown): boolean =>
  (result as { isError?: boolean }).isError === true && jsonOf(result)['status'] === 'blocked';

describe('a blocked tool category', () => {
  it('is refused by enable_tools, and named back to the model', async () => {
    const { client, close } = await connect(stubDeps(['connections-admin']));

    const result = jsonOf(
      await client.callTool({
        name: 'enable_tools',
        arguments: { categories: ['connections-admin', 'themes'] }
      })
    );

    expect(result['blocked']).toEqual(['connections-admin']);
    // The category that was NOT blocked still went through — a refusal must not cost the model
    // the rest of its request.
    expect(result['enabled']).toContain('theme_list');
    expect(result['enabled']).not.toContain('profile_delete');

    await close();
  });

  /** The call this whole list exists to bound. */
  it('survives the wildcard', async () => {
    const { client, close } = await connect(stubDeps(['connections-admin']));

    const result = jsonOf(
      await client.callTool({ name: 'enable_tools', arguments: { categories: ['*'] } })
    );

    expect(result['blocked']).toEqual(['connections-admin']);
    expect(result['enabled']).not.toContain('profile_delete');
    expect(result['enabled']).not.toContain('profile_create');
    // Everything else still came through, so `'*'` is bounded rather than broken.
    expect(result['enabled']).toContain('mongodb_collection_copy');

    await close();
  });

  it('is not advertised by discover_tools', async () => {
    const { client, close } = await connect(stubDeps(['connections-admin', 'clone-data']));

    const result = jsonOf(await client.callTool({ name: 'discover_tools', arguments: {} }));
    const categories = Object.keys(result['categories'] ?? result);

    expect(categories).not.toContain('connections-admin');
    expect(categories).not.toContain('clone-data');
    expect(categories).toContain('themes');

    await close();
  });

  /**
   * The load-bearing case. Enabling happens BEFORE the block here, which is the shape of a
   * session that was already connected when the user blocked the category.
   */
  it('is refused at call time even on a handle that was already enabled', async () => {
    const blocked: ToolCategory[] = [];
    const deps = {
      mcpSettings: {
        get: () => ({
          scope: defaultMCPScope(),
          toolPolicy: defaultMCPToolPolicy(),
          blockedCategories: blocked,
          blockedTools: []
        })
      },
      mcpActivityModel: { record: async () => null, resolve: async () => null }
    } as unknown as MCPDependencies;

    const { client, close } = await connect(deps);
    await client.callTool({ name: 'enable_tools', arguments: { categories: ['themes'] } });

    // Reaches its handler while nothing is blocked (and fails there, on this stub's missing
    // themes model — which is exactly the proof that the gate let it through).
    const before = await client.callTool({ name: 'theme_list', arguments: {} });
    expect(isBlocked(before)).toBe(false);

    // The user blocks it mid-session. The client keeps the handle it already has.
    blocked.push('themes');

    const after = await client.callTool({ name: 'theme_list', arguments: {} });
    expect(isBlocked(after)).toBe(true);
    const payload = jsonOf(after);
    expect(payload['status']).toBe('blocked');
    expect(payload['category']).toBe('themes');
    // Told not to retry and not to try enabling it — otherwise a model loops on the refusal.
    expect(String(payload['message'])).toContain('do not retry');

    await close();
  });

  it('leaves an unblocked category callable', async () => {
    const { client, close } = await connect(stubDeps(['connections-admin']));

    await client.callTool({ name: 'enable_tools', arguments: { categories: ['themes'] } });
    const result = await client.callTool({ name: 'theme_list', arguments: {} });

    expect(isBlocked(result)).toBe(false);

    await close();
  });
});

/**
 * The same three claims one level down, over an individual tool inside a group that stays
 * available. Separate storage and a separate branch, because the two answers a model gets differ:
 * a blocked category says "do not ask for the group", a blocked tool leaves the rest callable.
 */
describe('a blocked individual tool', () => {
  /** A live list the test mutates, so a block can land AFTER the client connected. */
  function mutableDeps(blockedTools: string[]): MCPDependencies {
    return {
      mcpSettings: {
        get: () => ({
          scope: defaultMCPScope(),
          toolPolicy: defaultMCPToolPolicy(),
          blockedCategories: [],
          blockedTools
        })
      },
      mcpActivityModel: { record: async () => null, resolve: async () => null }
    } as unknown as MCPDependencies;
  }

  /**
   * The load-bearing case, and it has to block MID-session to be one: a tool blocked before the
   * server is constructed is never registered as enabled, so a fresh client cannot reach it at
   * all. This is the other half — the client already holds the handle.
   */
  it('is refused at CALL time, on a session that predates the block', async () => {
    const blockedTools: string[] = [];
    const { client, close } = await connect(mutableDeps(blockedTools));
    try {
      const before = await client.callTool({
        name: 'workspace_open',
        arguments: { connectionId: 'c1', dbName: 'shop', code: 'db.orders.find()' }
      });
      expect(isBlocked(before)).toBe(false);

      blockedTools.push('workspace_open');

      const after = await client.callTool({
        name: 'workspace_open',
        arguments: { connectionId: 'c1', dbName: 'shop', code: 'db.orders.find()' }
      });
      expect(isBlocked(after)).toBe(true);
      expect(jsonOf(after)['toolName']).toBe('workspace_open');
    } finally {
      await close();
    }
  });

  it('is not offered at all to a session that starts after it', async () => {
    const { client, close } = await connect(stubDeps([], ['workspace_open']));
    try {
      const names = (await client.listTools()).tools.map((tool) => tool.name);

      expect(names).not.toContain('workspace_open');
      // Its group is `essentials`, which is never hidden — so this is the tool block, not the
      // lazy-exposure default.
      expect(names).toContain('workspace_get');
    } finally {
      await close();
    }
  });

  it('leaves the rest of its group callable', async () => {
    const { client, close } = await connect(stubDeps([], ['workspace_open']));
    try {
      // Same group (`essentials`), not blocked. It fails on its own terms against these stub
      // deps — what matters is that the block gate did not refuse it first.
      const result = await client.callTool({ name: 'workspace_get', arguments: {} });

      expect(isBlocked(result)).toBe(false);
    } finally {
      await close();
    }
  });

  it('tells the model the rest of the group still works, so it does not give up on it', async () => {
    const blockedTools: string[] = [];
    const { client, close } = await connect(mutableDeps(blockedTools));
    try {
      blockedTools.push('workspace_open');

      const message = String(
        jsonOf(
          await client.callTool({
            name: 'workspace_open',
            arguments: { connectionId: 'c1', dbName: 'shop', code: 'x' }
          })
        )['message']
      );

      // The two things this message exists to say, and the second is why it is not the category
      // one: a model told "blocked" without a bound gives up on everything nearby.
      expect(message).toContain('do not retry');
      expect(message).toContain('Other tools in its group still work');
      expect(message).toContain('workspace_open');
    } finally {
      await close();
    }
  });

  it('is refused by enable_tools, named back so the model stops asking', async () => {
    const { client, close } = await connect(stubDeps([], ['theme_delete']));
    try {
      const result = jsonOf(
        await client.callTool({ name: 'enable_tools', arguments: { categories: ['themes'] } })
      );

      expect(result['blockedTools']).toEqual(['theme_delete']);
      // The rest of the group is enabled in the same call, rather than the whole request failing.
      expect(result['enabled']).toContain('theme_list');
      expect(result['enabled']).not.toContain('theme_delete');
    } finally {
      await close();
    }
  });

  it('is not advertised by discover_tools', async () => {
    const { client, close } = await connect(stubDeps([], ['theme_delete']));
    try {
      const listed = jsonOf(await client.callTool({ name: 'discover_tools', arguments: {} }));
      const themes = (listed['categories'] as Record<string, Array<{ name: string }>>)['themes'];

      expect(themes?.map((tool) => tool.name)).not.toContain('theme_delete');
      expect(themes?.map((tool) => tool.name)).toContain('theme_list');
    } finally {
      await close();
    }
  });

  /** A name matching no tool blocks nothing — the harmless direction, and the reason it is kept. */
  it('ignores a name that is not a tool', async () => {
    const { client, close } = await connect(stubDeps([], ['a_tool_from_a_later_release']));
    try {
      expect(isBlocked(await client.callTool({ name: 'workspace_get', arguments: {} }))).toBe(
        false
      );
    } finally {
      await close();
    }
  });
});

describe('a group and one of its tools both off', () => {
  it('enable_tools names the group, and does not say the rest of the group still works', async () => {
    const { client, close } = await connect(stubDeps(['charts'], ['chart_set']));
    try {
      const answer = jsonOf(
        await client.callTool({ name: 'enable_tools', arguments: { categories: ['charts'] } })
      );
      expect(answer['blocked']).toEqual(['charts']);
      expect(answer['blockedTools']).toBeUndefined();
    } finally {
      await close();
    }
  });

  it('the call check names the group too, on a session that predates both switches', async () => {
    const blockedCategories: string[] = [];
    const blockedTools: string[] = [];
    const deps = {
      mcpSettings: {
        get: () => ({
          scope: defaultMCPScope(),
          toolPolicy: defaultMCPToolPolicy(),
          blockedCategories,
          blockedTools
        })
      },
      mcpActivityModel: { record: async () => null, resolve: async () => null }
    } as unknown as MCPDependencies;
    const { client, close } = await connect(deps);
    try {
      await client.callTool({ name: 'enable_tools', arguments: { categories: ['themes'] } });
      blockedCategories.push('themes');
      blockedTools.push('theme_list');
      const answer = jsonOf(await client.callTool({ name: 'theme_list', arguments: {} }));
      expect(answer['status']).toBe('blocked');
      expect(answer['category']).toBe('themes');
    } finally {
      await close();
    }
  });

  it('a session that exposes every tool still lists no blocked tool or group', async () => {
    const previous = process.env['MONGHOUL_MCP_EXPOSE_ALL'];
    process.env['MONGHOUL_MCP_EXPOSE_ALL'] = 'true';
    try {
      const { client, close } = await connect(stubDeps(['themes'], ['chart_set']));
      try {
        const names = (await client.listTools()).tools.map((tool) => tool.name);
        expect(names).not.toContain('chart_set');
        expect(names).not.toContain('theme_list');
        // The eager switch did expose the rest: a tool of an open, non-essential group is there.
        expect(names).toContain('pin_set');
      } finally {
        await close();
      }
    } finally {
      if (previous === undefined) delete process.env['MONGHOUL_MCP_EXPOSE_ALL'];
      else process.env['MONGHOUL_MCP_EXPOSE_ALL'] = previous;
    }
  });
});
