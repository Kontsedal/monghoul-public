/**
 * Driving the sidecar's own MCP server — the last unreached push source.
 *
 * Twelve of `serverPush.controller`'s event cases have **no tRPC emitter at all**: the sidebar
 * navigations, the sidebar show/hide, `window:set-bounds`, the folder / favourite / pinned /
 * theme / operation-log invalidations and `mcp:activity` are broadcast by the MCP tools and by
 * nothing else (`src/sidecar/mcp/tools/*`). They are not a fringe: they are how the app follows an
 * AI assistant, and the branch behind each one is a real user-visible reaction.
 *
 * So this connects the **real MCP client** from the same SDK the sidecar serves, over real HTTP,
 * to the sidecar's own MCP server — no protocol reimplementation, no fake transport.
 *
 * One gate, the app's own: **only `essentials` and `meta` tools are visible at first.**
 * Everything else starts disabled and is turned on through the `enable_tools` meta-tool — which
 * is exactly what an assistant does, and what `enable()` below does.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { MCPToolPolicy } from '@shared/mcp/mcpApprovals';
import type { IntegrationHarness } from './harness';

export interface McpDriver {
  /** Call a tool by name; returns its text content, joined. Throws on `isError`. */
  call(name: string, args?: Record<string, unknown>): Promise<string>;
  /**
   * The same call without the `isError` throw — for the approval cases, where a rejection IS
   * the expected answer and its text is the assertion.
   */
  callRaw(
    name: string,
    args?: Record<string, unknown>
  ): Promise<{ text: string; isError: boolean }>;
  /**
   * A v2 `query_execute` call: a new operation ID of the runtime's generation, which `server_info`
   * publishes, and the native MongoDB request.
   */
  queryArgs(connectionId: string, database: string, text: string): Promise<Record<string, unknown>>;
  /** Turn on tool categories, the way an assistant does. */
  enable(categories: string[]): Promise<void>;
  /** The names the server currently exposes. */
  tools(): Promise<string[]>;
  close(): Promise<void>;
}

export interface ConnectMcpOptions {
  /**
   * The gating policy to store before connecting. Defaults to all-allow (see below); the
   * approval suite passes `destructive: 'ask'`, which is what puts a real card in the tree.
   */
  toolPolicy?: MCPToolPolicy;
}

/**
 * Enable the MCP server on this sidecar and connect a client to it.
 *
 * The URL and token come from the app's own `mcp.getSettings` — the same values the MCP modal
 * shows the user for pasting into an assistant's config.
 */
export async function connectMcp(
  harness: IntegrationHarness,
  options: ConnectMcpOptions = {}
): Promise<McpDriver> {
  // Gating off by default. Destructive tools are gated as shipped (2026-08-24), and most cases
  // that reach for one are about what the TOOL does — a hold window would just be a 55s wait for
  // a click nobody is going to make. The approval loop has its own suites
  // (`tests/integration/mcp/approval/approvalFlow.integration.test.ts` server-side, `mcpApprovals.client.integration.test.ts` here),
  // and those pass their own policy.
  const settings = await harness.trpc.mcp.updateSettings.mutate({
    enabled: true,
    toolPolicy: options.toolPolicy ?? { workspace: 'allow', appDelete: 'allow', database: 'allow' }
  });
  if (!settings.url) throw new Error('the MCP server reported no URL — did it fail to start?');
  const url = new URL(`${settings.url}?token=${encodeURIComponent(settings.token)}`);

  const client = new Client({ name: 'monghoul-integration-suite', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(url));

  const callRaw = async (
    name: string,
    args: Record<string, unknown> = {}
  ): Promise<{ text: string; isError: boolean }> => {
    const result = (await client.callTool({ name, arguments: args })) as {
      content?: { type: string; text?: string }[];
      isError?: boolean;
    };
    const text = (result.content ?? [])
      .map((part) => part.text ?? '')
      .join('\n')
      .trim();
    return { text, isError: result.isError === true };
  };

  const call = async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
    const { text, isError } = await callRaw(name, args);
    if (isError) throw new Error(`MCP tool ${name} failed: ${text}`);
    return text;
  };

  let generation: string | undefined;
  let sequence = 0;
  const queryArgs = async (connectionId: string, database: string, text: string) => {
    generation ??= JSON.parse(await call('server_info')).runtimeGeneration as string;
    sequence += 1;
    return {
      operationId: `${generation}.suite-${sequence}`,
      connectionId,
      request: { version: 1, providerId: 'mongodb', kind: 'javascript', database, text }
    };
  };

  return {
    call,
    callRaw,
    queryArgs,
    enable: async (categories) => {
      await call('enable_tools', { categories });
    },
    tools: async () => (await client.listTools()).tools.map((tool) => tool.name),
    close: async () => {
      await client.close();
    }
  };
}
