import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CollectionSchema, SchemaField } from '@shared/connectionTypes';
import { MONGO_SCHEMA_MAX_DOCUMENTS } from '@shared/providers/mongodb/mongodbLimits';
import { z } from 'zod';
import { runOuterOperation } from '../../operations/outerOperation';
import { broadcastEvent } from '../../platform/eventBus';
import { featureProfile, revisionOf } from '../../providers/mongodb/client/featureEntry';
import type { MongoFeatures } from '../../providers/mongodb/mongodbFeatures';
import { ProfileNotFoundError } from '../../providers/providerUnavailable';
import { toolRunOwner } from '../activity/mcpActivityContext';
import { PROFILE_NOT_FOUND_ANSWER } from '../answers/toolAnswers';
import type { MCPRequestExtra } from '../approval/approvalGate';
import type { MCPToolContext } from '../mcpToolContext';

/**
 * The schema as the tool returns it: the shape the description promises, plus the counts per
 * type. The tracked values and their counts stay out, because they are sampled DATA the
 * assistant did not ask for; `enumValues` is what it can use.
 */
function forAssistant(schema: CollectionSchema) {
  const field = (f: SchemaField): Record<string, unknown> => ({
    name: f.name,
    types: f.types,
    count: f.count,
    ...(f.present !== undefined ? { present: f.present, of: f.eligible } : {}),
    ...(f.typeCounts ? { typeCounts: f.typeCounts } : {}),
    ...(f.enumValues?.length ? { enumValues: f.enumValues } : {}),
    ...(f.nested ? { nested: f.nested.map(field) } : {})
  });
  return {
    fields: schema.fields.map(field),
    sampleSize: schema.sampleSize,
    analyzedAt: schema.analyzedAt,
    ...(schema.documentCount !== undefined ? { documentCount: schema.documentCount } : {})
  };
}

/**
 * The tool's profile and feature, resolved before any client work; null
 * for a profile that does not exist. A profile of another provider throws its stable code.
 */
export async function toolFeature<K extends keyof MongoFeatures>(
  deps: MCPToolContext,
  connectionId: string,
  name: K
) {
  try {
    return await featureProfile(
      {
        features: deps.features,
        providerOf: (id) => deps.profileService.providerOf(id),
        connectionService: deps.connectionService
      },
      connectionId,
      name
    );
  } catch (error) {
    if (error instanceof ProfileNotFoundError) return null;
    throw error;
  }
}

const NOT_FOUND = PROFILE_NOT_FOUND_ANSWER;

/** The owner of work an MCP tool call starts: its transport generation and session. */
export function ownerOf(extra: unknown) {
  return toolRunOwner((extra as MCPRequestExtra | undefined)?.sessionId);
}

/**
 * The schema and stats tools. Each registers one operation with the
 * connection, the configuration revision and the MCP owner (the transport generation and the
 * session). Its tRPC twin does the same with the user owner. So the footer shows it, a Cancel
 * stops it, and an MCP stop, a disconnect, a delete or an edit of the client ends it.
 */
export function registerSchemaTools(server: MCPServer, deps: MCPToolContext) {
  const { operationsModel } = deps;

  server.tool(
    'mongodb_schema_analyze',
    "Analyze a collection's schema by sampling documents. Returns {fields: [{name, types: string[], count, present?, of?, typeCounts?, enumValues?, nested?}], sampleSize, analyzedAt, documentCount?}. types are BSON type names; count is how many sampled documents hold the field; present of 'of' counts parent instances, so a field inside an array counts per item. The result is also stored on the collection, with the user's value edits kept.",
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().describe('Database name'),
      collectionName: z.string().describe('Collection name'),
      sampleSize: z
        .number()
        .int()
        .min(1)
        .max(MONGO_SCHEMA_MAX_DOCUMENTS)
        .default(100)
        .describe(`Number of documents to sample (1-${MONGO_SCHEMA_MAX_DOCUMENTS}, default: 100)`)
    },
    async ({ connectionId, dbName, collectionName, sampleSize }, extra) => {
      try {
        const resolved = await toolFeature(deps, connectionId, 'schema');
        if (!resolved) return NOT_FOUND;
        const { connection, feature } = resolved;
        const schema = await runOuterOperation(
          operationsModel,
          {
            kind: 'schemaAnalysis',
            title: `Schema analysis: ${dbName}.${collectionName}`,
            connectionId: connection.id,
            ...revisionOf(connection),
            determinate: true,
            owner: ownerOf(extra)
          },
          (context) =>
            feature.analyzeSchema(
              connection,
              dbName,
              collectionName,
              { sampleSize, origin: 'mcp' },
              context
            )
        );
        broadcastEvent({ type: 'connectionTree:invalidate' });
        return { content: [{ type: 'text', text: JSON.stringify(forAssistant(schema)) }] };
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Schema analysis failed: ${(error as Error).message}` }],
          isError: true
        };
      }
    }
  );

  server.tool(
    'mongodb_database_stats',
    'Calculate storage statistics for a database. Returns {dataSize, storageSize, indexSize, calculatedAt}.',
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().describe('Database name')
    },
    async ({ connectionId, dbName }, extra) => {
      try {
        const resolved = await toolFeature(deps, connectionId, 'stats');
        if (!resolved) return NOT_FOUND;
        const { connection, feature } = resolved;
        const stats = await runOuterOperation(
          operationsModel,
          {
            kind: 'stats',
            title: `Calculating size: ${dbName}`,
            connectionId: connection.id,
            ...revisionOf(connection),
            owner: ownerOf(extra)
          },
          (context) => feature.calculateDbSize(connection, dbName, context.signal)
        );
        broadcastEvent({ type: 'connectionTree:invalidate' });
        return { content: [{ type: 'text', text: JSON.stringify(stats) }] };
      } catch (error) {
        return {
          content: [
            { type: 'text', text: `Failed to calculate DB size: ${(error as Error).message}` }
          ],
          isError: true
        };
      }
    }
  );

  server.tool(
    'mongodb_collection_stats',
    'Calculate storage and document statistics for a collection. Returns {dataSize, storageSize, documentCount, avgDocumentSize, totalIndexSize, indexCount, calculatedAt}.',
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().describe('Database name'),
      collectionName: z.string().describe('Collection name')
    },
    async ({ connectionId, dbName, collectionName }, extra) => {
      try {
        const resolved = await toolFeature(deps, connectionId, 'stats');
        if (!resolved) return NOT_FOUND;
        const { connection, feature } = resolved;
        const stats = await runOuterOperation(
          operationsModel,
          {
            kind: 'stats',
            title: `Calculating stats: ${dbName}.${collectionName}`,
            connectionId: connection.id,
            ...revisionOf(connection),
            owner: ownerOf(extra)
          },
          (context) =>
            feature.calculateCollectionStats(connection, dbName, collectionName, context.signal)
        );
        broadcastEvent({ type: 'connectionTree:invalidate' });
        return { content: [{ type: 'text', text: JSON.stringify(stats) }] };
      } catch (error) {
        return {
          content: [
            {
              type: 'text',
              text: `Failed to calculate collection stats: ${(error as Error).message}`
            }
          ],
          isError: true
        };
      }
    }
  );
}
