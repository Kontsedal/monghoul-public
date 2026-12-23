import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { V1_TOOL_MAP } from '@shared/mcp/mcpToolNames';
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import { RESULT_API_VERSION } from '@shared/providers/resultEnvelope';
import { z } from 'zod';
import { providerRegistry } from '../../providers/providerRegistry';
import { mcpFeaturesOf } from '../access/mcpProviders';
import { toolBlockOf } from '../access/toolBlocks';
import { v2Answer } from '../answers/operationAnswers';
import type { MCPToolContext } from '../mcpToolContext';
import { TOOL_CATEGORIES } from '../toolInfo/toolCategories';
import { TOOL_NAMES } from '../toolInfo/toolNames';

/** The versions of the native request and result each provider takes and gives. */
const NATIVE_VERSIONS = { requestVersions: [1], resultVersions: [1] } as const;

/** The providers whose native requests `query_execute` takes. */
const NATIVE_PROVIDERS = new Set<string>([
  MONGODB_PROVIDER_ID,
  'postgresql',
  'clickhouse',
  'sqlite',
  'redis'
]);

const serverInfoOutputSchema = z.strictObject({
  apiVersion: z.literal(RESULT_API_VERSION),
  runtimeGeneration: z.string(),
  operationIdFormat: z.string(),
  providers: z.array(
    z.strictObject({
      id: z.string(),
      features: z.array(z.string()),
      requestVersions: z.array(z.number()),
      resultVersions: z.array(z.number())
    })
  ),
  tools: z.array(z.strictObject({ name: z.string(), category: z.string() })),
  renamedTools: z.record(z.string(), z.array(z.string()))
});

/**
 * `server_info`: API version 2, the generation an
 * `operationId` must carry, the providers with their features, the catalog, and the v1 name map
 * for a client that saved instructions with v1 names. The catalog and the name map leave out every
 * tool the block filter refuses, so a blocked tool is not named here either.
 */
export function registerServerInfoTool(server: MCPServer, deps: MCPToolContext) {
  const { mcpSettings, queryRunCoordinator } = deps;

  server.registerTool(
    'server_info',
    {
      description:
        "Monghoul's MCP API version (2), the runtimeGeneration that every operationId you choose must start with, the database types with what each supports, the tools you may use with their groups, and renamedTools: the tool names of Monghoul 1.x mapped to the tools that replace them.",
      inputSchema: z.strictObject({}),
      outputSchema: serverInfoOutputSchema
    },
    async () => {
      const settings = mcpSettings.get();
      const allowed = TOOL_NAMES.filter((name) => toolBlockOf(settings, name) === null);
      const allowedSet = new Set<string>(allowed);
      const renamedTools: Record<string, string[]> = {};
      for (const [v1Name, v2Names] of Object.entries(V1_TOOL_MAP)) {
        const open = v2Names.filter((name) => allowedSet.has(name));
        if (open.length > 0) renamedTools[v1Name] = open;
      }
      return v2Answer({
        apiVersion: RESULT_API_VERSION,
        runtimeGeneration: queryRunCoordinator.registry.generation,
        operationIdFormat: '<runtimeGeneration>.<1 to 64 of A-Z a-z 0-9 _ ->',
        // A registered provider whose requests `query_execute` does not take is listed with no
        // version.
        providers: providerRegistry.ids.map((id) => ({
          id,
          features: [...mcpFeaturesOf(id)],
          requestVersions: NATIVE_PROVIDERS.has(id) ? [...NATIVE_VERSIONS.requestVersions] : [],
          resultVersions: NATIVE_PROVIDERS.has(id) ? [...NATIVE_VERSIONS.resultVersions] : []
        })),
        tools: allowed.map((name) => ({ name, category: TOOL_CATEGORIES[name] })),
        renamedTools
      });
    }
  );
}
