/**
 * One MCP server for a session: its instructions, every tool group registered through a wrapper
 * that runs each call through `invokeTool` (`mcpToolCall.ts`), and the tools hidden until a client
 * enables them.
 */
import {
  McpServer as MCPServer,
  type RegisteredTool
} from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { logger } from '../platform/logger';
import { APP_VERSION } from '../platform/version';
import { createScopeGuard } from './access/mcpScopeGuard';
import { createWriteProtectionGuard } from './access/mcpWriteProtectionGuard';
import { toolBlockOf } from './access/toolBlocks';
import { createApprovalGate } from './approval/approvalGate';
import {
  MCP_INSTRUCTIONS,
  MCP_INSTRUCTIONS_EAGER,
  MCP_SCOPE_INSTRUCTIONS,
  shouldExposeAllTools
} from './instructions';
import { invokeTool, type ToolWrapperDeps } from './mcpToolCall';
import type { MCPDependencies, MCPToolContext } from './mcpToolContext';
import { TOOL_CATEGORIES } from './toolInfo/toolCategories';
import { isToolName, TOOL_NAMES } from './toolInfo/toolNames';
import { createSubjectResolver } from './toolInfo/toolSubjects';
import { registerBrowsingTools } from './tools/browsing/browsingTools';
import { registerPinnedTools } from './tools/browsing/pinnedTools';
import { registerCloneDataTools } from './tools/cloneDataTools';
import { registerConnectionTools } from './tools/connectionTools';
import { registerDatabaseMapTools } from './tools/databaseMapTools';
import { registerLogTools } from './tools/logTools';
import { registerMetaTools } from './tools/metaTools';
import { registerOperationTools } from './tools/operationTools';
import { registerQueryTools } from './tools/query/queryTools';
import { registerRedisTools } from './tools/redis/redisTools';
import { registerReplicaTools } from './tools/replicaTools';
import { registerSchemaTools } from './tools/schemaTools';
import { registerServerInfoTool } from './tools/serverInfoTool';
import { registerChartTools } from './tools/workspace/chartTools';
import { registerFavoriteTools } from './tools/workspace/favoriteTools';
import { registerPanelTools } from './tools/workspace/panelTools';
import { registerSidebarTools } from './tools/workspace/sidebarTools';
import { registerTabTools } from './tools/workspace/tabTools';
import { registerTaskTools } from './tools/workspace/taskTools';
import { registerThemeTools } from './tools/workspace/themeTools';
import { registerUiTools } from './tools/workspace/uiTools';
import { registerWindowTools } from './tools/workspace/windowTools';

export type { MCPDependencies } from './mcpToolContext';

export function createMCPServer(deps: MCPDependencies) {
  // Read once per session: leave every tool enabled for the first `tools/list`.
  const exposeAllTools = shouldExposeAllTools();
  const scope = createScopeGuard(deps);
  const writeProtection = createWriteProtectionGuard(deps);

  // Clients keep the prompt they connected with, so the scope note names no connection.
  const baseInstructions = exposeAllTools ? MCP_INSTRUCTIONS_EAGER : MCP_INSTRUCTIONS;
  const server = new MCPServer(
    { name: 'monghoul', version: APP_VERSION },
    {
      capabilities: { tools: {} },
      instructions: scope.isRestricted()
        ? `${baseInstructions}${MCP_SCOPE_INSTRUCTIONS}`
        : baseInstructions
    }
  );

  // One resolver for the card and the audit row.
  const subjects = createSubjectResolver(deps);
  const approvals = createApprovalGate({
    broker: deps.approvalBroker,
    scope,
    writeProtection,
    isBlocked: (tool) => toolBlockOf(deps.mcpSettings.get(), tool) !== null,
    connectionService: deps.connectionService,
    // Any provider's profile, so the card names a PostgreSQL connection too.
    profileName: async (connectionId) =>
      (await deps.profileService.list()).find((profile) => profile.id === connectionId)?.name,
    subjects,
    activity: deps.mcpActivityModel,
    // No `relatedRequestId`, which `enableJsonResponse` would drop; it goes to the GET stream.
    newOperationId: () => deps.queryRunCoordinator.newToolOperationId(),
    notify: (progressToken, progress, message) => {
      server.server
        .notification({
          method: 'notifications/progress',
          params: { progressToken, progress, message }
        })
        .catch(() => {});
    }
  });

  // Per server instance, so each session can toggle tools; the hook carries the gates and audit.
  const toolHandles = new Map<string, RegisteredTool>();
  const wrapper: ToolWrapperDeps = {
    scope,
    writeProtection,
    mcpSettings: deps.mcpSettings,
    activity: deps.mcpActivityModel,
    approvals,
    subjects,
    providerOf: (connectionId) => deps.profileService.providerOf(connectionId)
  };
  // Strict input schemas, so an unknown argument fails.
  const register = server.registerTool.bind(server) as (
    name: string,
    config: Record<string, unknown>,
    handler: (...handlerArgs: unknown[]) => unknown
  ) => RegisteredTool;
  (server as { registerTool: unknown }).registerTool = (
    name: string,
    config: Record<string, unknown>,
    handler: (...handlerArgs: unknown[]) => unknown
  ): RegisteredTool => {
    const handle = register(name, config, (...handlerArgs: unknown[]) =>
      invokeTool(name, handler, handlerArgs, wrapper)
    );
    toolHandles.set(name, handle);
    return handle;
  };
  (server as { tool: unknown }).tool = (name: string, ...rest: unknown[]): RegisteredTool => {
    const handler = rest.findLast((arg) => typeof arg === 'function') as (
      ...handlerArgs: unknown[]
    ) => unknown;
    const description = rest.find((arg) => typeof arg === 'string') as string | undefined;
    const shape = rest.find((arg) => arg !== null && typeof arg === 'object') as
      | z.ZodRawShape
      | undefined;
    return server.registerTool(
      name,
      {
        ...(description === undefined ? {} : { description }),
        inputSchema: z.strictObject(shape ?? {})
      },
      handler as never
    );
  };

  const ctx: MCPToolContext = { ...deps, scope, approvals, writeProtection };

  registerConnectionTools(server, ctx);
  registerBrowsingTools(server, ctx);
  registerSchemaTools(server, ctx);
  registerDatabaseMapTools(server, ctx);
  registerRedisTools(server, ctx);
  registerQueryTools(server, ctx);
  registerTabTools(server, ctx);
  registerPanelTools(server, ctx);
  registerWindowTools(server, ctx);
  registerChartTools(server, ctx);
  registerPinnedTools(server, ctx);
  registerFavoriteTools(server, ctx);
  registerLogTools(server, ctx);
  registerTaskTools(server, ctx);
  registerOperationTools(server, ctx);
  registerServerInfoTool(server, ctx);
  registerCloneDataTools(server, ctx);
  registerThemeTools(server, ctx);
  registerUiTools(server, ctx);
  registerSidebarTools(server, ctx);
  registerReplicaTools(server, ctx);
  registerMetaTools(server, {
    toolHandles,
    exposeAllTools,
    mcpSettings: deps.mcpSettings
  });

  // Hide non-essential tools unless MONGHOUL_MCP_EXPOSE_ALL is set for clients without
  // `list_changed`.
  const settings = deps.mcpSettings.get();
  if (exposeAllTools) {
    logger.info('MCP exposing all tools eagerly (MONGHOUL_MCP_EXPOSE_ALL)');
  }
  for (const name of TOOL_NAMES) {
    const cat = TOOL_CATEGORIES[name];
    // A blocked category stays disabled even with MONGHOUL_MCP_EXPOSE_ALL.
    if (toolBlockOf(settings, name)) {
      toolHandles.get(name)?.disable();
      continue;
    }
    if (exposeAllTools || cat === 'essentials' || cat === 'meta') continue;
    const handle = toolHandles.get(name);
    if (handle?.enabled) handle.disable();
  }

  // A name outside `TOOL_NAMES` stays enabled with a warning; `toolBlocks.unit.test.ts` catches it.
  for (const name of toolHandles.keys()) {
    if (!isToolName(name)) {
      logger.warn(
        { tool: name },
        'MCP tool registered without a TOOL_NAMES entry — staying enabled by default'
      );
    }
  }

  return server;
}
