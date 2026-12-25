/**
 * An assistant, for the MCP scene — a real MCP client talking to the sidecar's real MCP server.
 *
 * ## Why a client and not a fake
 *
 * The whole claim of the approval flow is that something OUTSIDE the app asked for something and
 * the app made a person decide. Simulating that from inside would record the interface reacting to
 * itself. So this connects the same SDK the sidecar serves, over real HTTP, to the URL and token
 * the app's own MCP settings hand out — the pair a user pastes into an assistant's config.
 * `tests/clientIntegration/mcpClient.ts` established that this works and carries the longer
 * explanation of the `enable_tools` opt-in for non-essential categories.
 *
 * ## The difference from the test helper
 *
 * A test calls a tool and awaits the answer. This must call one and NOT await it: the point is
 * that the call hangs while a human looks at it. So `ask()` fires the call and hands back a
 * promise to settle later, which is what leaves an approval sitting in the interface with the
 * camera running.
 *
 * `query_execute` is the tool worth filming. It is `essentials`, so no category has to be enabled
 * first; it is `destructive` + `database`, so a `database: 'ask'` policy gates it; and under that
 * policy it does not execute — it opens a REVIEWABLE TAB carrying the code it wants to run, which
 * is a far better thing to put on screen than a modal, because the viewer can read the query.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { MCPToolPolicy } from '@shared/mcp/mcpApprovals';
import type { ArrangeClient } from './arrange';

export type Assistant = {
  /**
   * Call a tool and DO NOT wait for it. A tool that answers with an error rejects, so a scene
   * cannot film a step that the app refused.
   *
   * The returned promise settles when the human decides, which is minutes of video later — or
   * never, if the take ends first. `close()` is what stops caring about it.
   */
  ask(name: string, args: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
};

/** Where an assistant attaches, and the bearer token it needs. What the MCP modal shows a user. */
export type McpEndpoint = { url: string; token: string };

/**
 * Turn the MCP server on with the given policy, and report where it is listening.
 *
 * This half is SETUP and belongs in `arrange`: switching the server on and choosing a policy is
 * something the user did last week, not part of any demonstration.
 *
 * The policy defaults to the one the scene wants: everything inside Monghoul allowed, anything
 * that reaches a database asked about. The shipped default (`defaultMCPToolPolicy`) differs in one
 * row: it asks before an app delete too. Both ask before a query, so a scene's claim that a query
 * waits for a person holds on a new installation.
 */
export async function enableMcp(trpc: ArrangeClient, policy?: MCPToolPolicy): Promise<McpEndpoint> {
  const settings = await trpc.mcp.updateSettings.mutate({
    enabled: true,
    toolPolicy: policy ?? { workspace: 'allow', appDelete: 'allow', database: 'ask' }
  });
  const { url, token } = settings as { url?: string; token?: string };
  if (!url) throw new Error('the MCP server reported no URL — did it fail to start?');
  return { url, token: token ?? '' };
}

/**
 * Attach an assistant to a server that is already listening.
 *
 * This half happens ON CAMERA, and the split exists for one reason: connecting raises a toast in
 * the app, and a toast raised before the browser context exists is a toast nobody ever sees.
 * `arrange` runs before the page, so an assistant connected there arrives in an empty room — the
 * first take of this scene had the whole handshake happen off screen and opened on a workspace
 * that was already being watched by something, with nothing to say so.
 */
export async function attachAssistant(
  endpoint: McpEndpoint,
  options: { name?: string } = {}
): Promise<Assistant> {
  const client = new Client({
    name: options.name ?? 'claude-code',
    version: '1.0.0'
  });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(`${endpoint.url}?token=${encodeURIComponent(endpoint.token)}`)
    )
  );

  return {
    ask: async (name, args) => {
      const result = (await client.callTool({ name, arguments: args })) as {
        content?: { text?: string }[];
        isError?: boolean;
      };
      const text = (result.content ?? [])
        .map((part) => part.text ?? '')
        .join('\n')
        .trim();
      if (result.isError) throw new Error(`${name} answered an error: ${text.slice(0, 400)}`);
      return text;
    },
    close: async () => {
      await client.close().catch(() => {});
    }
  };
}
