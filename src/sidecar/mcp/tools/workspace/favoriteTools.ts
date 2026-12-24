import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CHART_TYPE_IDS } from '@shared/chart/chartConfig';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { z } from 'zod';
import { broadcastEvent } from '../../../platform/eventBus';
import { postgresqlRequestSchema } from '../../../providers/postgresql/contract/postgresqlRequestSchema';
import { providerRegistry } from '../../../providers/providerRegistry';
import { profileNotFound } from '../../answers/toolAnswers';
import type { MCPToolContext } from '../../mcpToolContext';
import { withoutParameterValues } from '../query/parameterValues';

/** A PostgreSQL saved query's request from the tool's flat arguments, or why it is refused. */
function sqlFavorite(
  database: string,
  text: string,
  schema: string | undefined
): { request: SqlRequest } | { error: string } {
  const parsed = postgresqlRequestSchema.safeParse({
    version: 1,
    providerId: 'postgresql',
    kind: 'sql',
    database,
    schema: schema ?? null,
    text,
    parameters: []
  });
  return parsed.success
    ? { request: parsed.data }
    : { error: parsed.error.issues[0]?.message ?? 'Invalid request' };
}

export function registerFavoriteTools(server: MCPServer, deps: MCPToolContext) {
  const { connectionService, favoriteQueriesModel, workspaceModel, scope } = deps;

  server.tool(
    'favorite_list',
    'List all saved favorite queries. Returns [{id, type, name, connectionId, dbName, code, viewType?, pinnedColumns?, readPreference?, chartConfig?, pageSize?, savedBy?, createdAt, lastUsedAt?}]. savedBy marks one that an assistant saved. A SQL or Redis favorite also has request, its native request; a Redis one names the database index as text.',
    {},
    async () => {
      // A build with no PostgreSQL lists none of its saved queries, as `pin_list` lists none of
      // its pins.
      const sql = providerRegistry.has('postgresql');
      // A build with no Redis lists none of its saved commands either.
      const redis = providerRegistry.has('redis');
      const queries = (await favoriteQueriesModel.getAll()).filter(
        (query) =>
          (sql || query.providerId !== 'postgresql') && (redis || query.providerId !== 'redis')
      );
      // A saved parameter value stays the user's.
      const shown = scope.filterFavorites(queries).map(withoutParameterValues);
      return { content: [{ type: 'text', text: JSON.stringify(shown) }] };
    }
  );

  server.tool(
    'favorite_save',
    "Save a query to favorites for quick reuse. Optionally include view preferences (viewType, chartConfig, pageSize) so they are restored when the favorite is opened. For a PostgreSQL connection, code is the SQL and schema its search path; the view preferences are MongoDB's. The favorite opens without running, so the user reads it first. Returns the created favorite with its generated id.",
    {
      // The bounds of the app's own save (`favoriteQueries.add`).
      name: z.string().min(1).max(200).describe('Query name, 1 to 200 characters'),
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().describe('Database name'),
      code: z.string().min(1).describe('Query code'),
      viewType: z
        .enum(['tree', 'table', 'raw', 'visual', 'advanced_explain', 'chart'])
        .optional()
        .describe('Result view type to restore when opened'),
      chartConfig: z
        .object({
          chartType: z.enum(CHART_TYPE_IDS),
          xAxisField: z.string(),
          yAxisField: z.string().optional(),
          yAxisFields: z.array(z.string()).optional(),
          aggregation: z.enum(['sum', 'count', 'avg', 'min', 'max', 'none']),
          title: z.string().optional(),
          showLegend: z.boolean().optional(),
          showLabels: z.boolean().optional(),
          groupByFields: z.array(z.string()).optional(),
          dateAggregation: z
            .object({
              field: z.string(),
              interval: z.enum(['hour', 'day', 'week', 'month', 'quarter', 'year'])
            })
            .optional(),
          stacked: z.boolean().optional(),
          dualAxis: z.object({ rightAxisIndices: z.array(z.number()) }).optional(),
          dataLimit: z.number().optional(),
          sortBy: z.object({ field: z.string(), direction: z.enum(['asc', 'desc']) }).optional(),
          showTrendLine: z.boolean().optional(),
          stackMode: z.enum(['percent']).optional(),
          seriesTypes: z.array(z.enum(['bar', 'line'])).optional(),
          bins: z.number().int().min(2).max(200).optional(),
          yCategoryField: z.string().optional(),
          heatmapMode: z.enum(['weekday-hour']).optional()
        })
        .optional()
        .describe('Chart visualization config to restore when opened'),
      pageSize: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Documents per page in result viewer'),
      schema: z
        .string()
        .optional()
        .describe('PostgreSQL only: the schema of the search path; none for the default')
    },
    async ({ name, connectionId, dbName, code, viewType, chartConfig, pageSize, schema }) => {
      // Without this the insert hits the connections foreign key and the model sees the SQLite
      // sentence `FOREIGN KEY constraint failed` — a database internal, not something an assistant
      // can act on or relay to the user. Every other connection-taking tool answers this way.
      const providerId = await deps.profileService.providerOf(connectionId);
      if (providerId === undefined) return profileNotFound(`Connection ${connectionId} not found`);
      // A PostgreSQL saved query keeps its request.
      const sql = providerId === 'postgresql' ? sqlFavorite(dbName, code, schema) : undefined;
      if (sql && 'error' in sql)
        return { content: [{ type: 'text', text: sql.error }], isError: true };
      if (!sql && schema !== undefined) {
        return {
          content: [{ type: 'text', text: 'schema is for PostgreSQL only.' }],
          isError: true
        };
      }
      if (!sql && !(await connectionService.getById(connectionId))) {
        return profileNotFound(`Connection ${connectionId} not found`);
      }
      let result: Awaited<ReturnType<typeof favoriteQueriesModel.add>>;
      try {
        result = await favoriteQueriesModel.add(
          sql
            ? {
                type: 'query',
                name,
                connectionId,
                dbName,
                code,
                request: sql.request,
                savedBy: 'assistant'
              }
            : {
                name,
                connectionId,
                dbName,
                code,
                viewType,
                chartConfig,
                pageSize,
                savedBy: 'assistant'
              }
        );
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Failed to save: ${(error as Error).message}` }],
          isError: true
        };
      }
      broadcastEvent({
        type: 'favoriteQueries:added',
        payload: {
          id: result.id,
          name,
          connectionId,
          dbName,
          code,
          createdAt: result.createdAt
        }
      });
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    }
  );

  server.tool(
    'favorite_remove',
    'Remove a saved favorite query by its ID.',
    { id: z.string().describe('Favorite query ID') },
    async ({ id }) => {
      // Looked up first: an unknown ID is not found, and a favorite
      // the scope hides from favorite_list cannot be removed by an ID learned elsewhere.
      const favorite = await favoriteQueriesModel.getById(id);
      if (!favorite) {
        return {
          content: [{ type: 'text', text: `Favorite query ${id} not found` }],
          isError: true
        };
      }
      // The scope was checked before the gate, by the favorite's ID (`mcpScopeGuard.ts`).
      // The tab links have to go first, and only this tool and the tRPC `favoriteQueries.remove`
      // clear them. An MCP removal that skips this leaves every linked tab pointing at a favorite
      // that no longer exists (`tabs.favorite_id` has no foreign key, so nothing downstream catches
      // it): the toolbar keeps showing the tab as favorited, and its "update favorite" action
      // writes to a dead id.
      const tabIds = await workspaceModel.clearFavoriteIdFromTabs(id);
      await favoriteQueriesModel.remove(id);
      broadcastEvent({ type: 'favoriteQueries:removed', payload: { id, tabIds } });
      return { content: [{ type: 'text', text: 'Favorite query removed' }] };
    }
  );
}
