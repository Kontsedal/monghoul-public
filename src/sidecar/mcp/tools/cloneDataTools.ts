import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { nanoid } from 'nanoid';
import { z } from 'zod';
import {
  copiesOntoItself,
  SELF_COPY_TEXT,
  startDatabaseCopy
} from '../../connections/databaseTransfer';
import { startCollectionCopy } from '../../dataTransfer/collectionCopyEntry';
import { profileNotFound } from '../answers/toolAnswers';
import type { MCPToolContext } from '../mcpToolContext';
import { ownerOf, toolFeature } from './schemaTools';

export function registerCloneDataTools(server: MCPServer, deps: MCPToolContext) {
  server.tool(
    'mongodb_collection_copy',
    'Copy all documents from a source collection to a target collection (same or different connection). This is a background task — use operation_list with its operationId to monitor progress. Useful for cloning prod data to a local instance before running risky operations. Returns {operationId} immediately.',
    {
      sourceConnectionId: z.string().describe('Source connection ID'),
      sourceDbName: z.string().describe('Source database name'),
      sourceCollectionName: z.string().describe('Source collection name'),
      targetConnectionId: z.string().describe('Target connection ID'),
      targetDbName: z.string().describe('Target database name'),
      targetCollectionName: z.string().describe('Target collection name'),
      filter: z
        .string()
        .optional()
        .describe(
          'Optional JSON filter to limit which documents are copied (e.g., \'{"status":"active"}\')'
        ),
      limit: z.number().optional().describe('Optional limit on number of documents to copy')
    },
    async (
      {
        sourceConnectionId,
        sourceDbName,
        sourceCollectionName,
        targetConnectionId,
        targetDbName,
        targetCollectionName,
        filter,
        limit
      },
      extra
    ) => {
      // Both profiles and the feature before any client, worker, tunnel or file.
      const resolvedSource = await toolFeature(deps, sourceConnectionId, 'transfer');
      if (!resolvedSource) return profileNotFound('Source connection not found');
      const resolvedTarget = await toolFeature(deps, targetConnectionId, 'transfer');
      if (!resolvedTarget) return profileNotFound('Target connection not found');
      if (
        copiesOntoItself(
          resolvedSource.connection,
          resolvedTarget.connection,
          `${sourceDbName}.${sourceCollectionName}`,
          `${targetDbName}.${targetCollectionName}`
        )
      ) {
        return {
          content: [{ type: 'text', text: 'Cannot copy a collection to itself' }],
          isError: true
        };
      }

      const operationId = nanoid();
      startCollectionCopy(
        { ...deps, catalog: deps.catalogModel },
        {
          source: resolvedSource.connection,
          target: resolvedTarget.connection,
          feature: resolvedSource.feature,
          operationId,
          request: {
            sourceDbName,
            sourceCollectionName,
            targetDbName,
            targetCollectionName,
            options: { ...(limit === undefined ? {} : { limit }), ...(filter ? { filter } : {}) }
          },
          owner: ownerOf(extra),
          origin: 'mcp'
        }
      );

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                operationId,
                message: `Cloning ${sourceCollectionName} → ${targetCollectionName}. Use operation_list({operationId: "${operationId}"}) to monitor.`
              },
              null,
              2
            )
          }
        ]
      };
    }
  );

  server.tool(
    'mongodb_database_copy',
    'Copy all collections and indexes from a source database to a target database (same or different connection). This is a background task — use operation_list with its operationId to monitor progress. Useful for cloning an entire prod database to a local instance. Returns {operationId} immediately.',
    {
      sourceConnectionId: z.string().describe('Source connection ID'),
      sourceDbName: z.string().describe('Source database name'),
      targetConnectionId: z.string().describe('Target connection ID'),
      targetDbName: z.string().describe('Target database name')
    },
    async ({ sourceConnectionId, sourceDbName, targetConnectionId, targetDbName }, extra) => {
      // Both profiles and the feature before any client.
      const resolvedSource = await toolFeature(deps, sourceConnectionId, 'transfer');
      if (!resolvedSource) return profileNotFound('Source connection not found');
      const resolvedTarget = await toolFeature(deps, targetConnectionId, 'transfer');
      if (!resolvedTarget) return profileNotFound('Target connection not found');
      if (
        copiesOntoItself(
          resolvedSource.connection,
          resolvedTarget.connection,
          sourceDbName,
          targetDbName
        )
      ) {
        return { content: [{ type: 'text', text: SELF_COPY_TEXT }], isError: true };
      }

      const operationId = nanoid();
      startDatabaseCopy(
        { ...deps, catalog: deps.catalogModel },
        {
          source: resolvedSource.connection,
          target: resolvedTarget.connection,
          feature: resolvedSource.feature,
          operationId,
          request: { sourceDbName, targetDbName },
          owner: ownerOf(extra),
          origin: 'mcp'
        }
      );

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                operationId,
                message: `Cloning database ${sourceDbName} → ${targetDbName}. Use operation_list({operationId: "${operationId}"}) to monitor.`
              },
              null,
              2
            )
          }
        ]
      };
    }
  );
}
