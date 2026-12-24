import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { runOuterOperation } from '../../operations/outerOperation';
import { revisionOf } from '../../providers/mongodb/client/featureEntry';
import { PROFILE_NOT_FOUND_ANSWER } from '../answers/toolAnswers';
import type { MCPToolContext } from '../mcpToolContext';
import { ownerOf, toolFeature } from './schemaTools';

/**
 * The replica set status: the `stats` feature on the admin role. Unlike
 * the toolbar's read, it registers a `stats` operation with the MCP owner, so an MCP stop ends it.
 */
export function registerReplicaTools(server: MCPServer, deps: MCPToolContext) {
  server.tool(
    'mongodb_replica_status',
    'Get the replica set status (replSetGetStatus) for a connection. Only works on replica set deployments. Returns member states, sync status, and election info.',
    { connectionId: z.string().describe('Connection ID') },
    async ({ connectionId }, extra) => {
      try {
        const resolved = await toolFeature(deps, connectionId, 'stats');
        if (!resolved) {
          return PROFILE_NOT_FOUND_ANSWER;
        }
        const { connection, feature } = resolved;
        const status = await runOuterOperation(
          deps.operationsModel,
          {
            kind: 'stats',
            title: 'Replica set status',
            connectionId: connection.id,
            ...revisionOf(connection),
            owner: ownerOf(extra)
          },
          (context) => feature.replicaSetStatus(connection, context.signal)
        );
        return { content: [{ type: 'text', text: JSON.stringify(status) }] };
      } catch (error) {
        return {
          content: [
            { type: 'text', text: `Failed to get replica set status: ${(error as Error).message}` }
          ],
          isError: true
        };
      }
    }
  );
}
