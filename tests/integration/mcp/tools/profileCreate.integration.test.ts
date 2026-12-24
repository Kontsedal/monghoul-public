import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * MCP `profile_create` and a profile of a provider this build does not register. The row is hidden
 * from every listing, but it is still the user's: its name stays taken, as in the tRPC twin
 * (`tests/integration/routers/connections/connectionTree.integration.test.ts`). No case connects to a database.
 */

describe('MCP profile_create with a hidden profile', () => {
  let app: TestApp;
  let mcp: Client;

  beforeEach(async () => {
    app = await createTestApp('mcp-profile-create');
    // No approval hold: these cases are about what the tool answers, as in `dataTools.integration.test.ts`.
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    mcp = await app.connectMCP();
    seedConnection(app, {
      id: 'kv-1',
      name: 'Cache',
      uri: 'kv://cache.internal:6379',
      providerId: 'test-kv'
    });
  });

  afterEach(() => app.cleanup());

  async function call(name: string, args: Record<string, unknown>) {
    const result = (await mcp.callTool({ name, arguments: args })) as {
      content: Array<{ text?: string }>;
      isError?: boolean;
    };
    return { text: result.content[0]?.text ?? '', isError: result.isError === true };
  }

  it('refuses the name of the hidden profile', async () => {
    const result = await call('profile_create', {
      profile: toMongoProfileInput({ name: 'Cache', uri: 'mongodb://localhost' })
    });

    expect(result).toEqual({ isError: true, text: 'Connection "Cache" already exists' });
  });

  it('adds a connection, and lists only MongoDB profiles', async () => {
    const result = await call('profile_create', {
      profile: toMongoProfileInput({ name: 'Second', uri: 'mongodb://localhost' })
    });
    expect(result.isError).toBe(false);

    const listed = JSON.parse((await call('profile_list', {})).text) as { name: string }[];
    expect(listed.map((c) => c.name)).toEqual(['Second']);
  });
});
