import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ActivityRequest, ActivityRow } from '@shared/activity';
import { z } from 'zod';
import { activityFilterFields } from '../../operations/activity/activityFilter';
import { ActivityCursorError } from '../../operations/activity/activityReads';
import { broadcastEvent } from '../../platform/eventBus';
import type { MCPToolContext } from '../mcpToolContext';

/**
 * The profile and the database a row's scope check reads: the snapshot's, so a deleted profile's
 * row still names it. A Redis row has no native target: its stored request names the
 * index, and a row whose request does not names `?`, which no allowlist holds, so a database
 * allowlist hides it.
 */
export function scopeKey(
  row: ActivityRow,
  request?: ActivityRequest
): { connectionId: string | null; dbName: string | null } {
  const target = row.targetSnapshot;
  const connectionId = target.kind === 'saved' ? target.profileId : row.connectionId;
  const native = target.kind === 'saved' ? target.native : undefined;
  // Each engine names its database: a ClickHouse row's too, or a database allowlist would show
  // a ClickHouse run on another database.
  // A SQLite row has no native target: its one database is main.
  const dbName =
    native?.providerId === 'mongodb'
      ? (native.database ?? null)
      : native?.providerId === 'postgresql' || native?.providerId === 'clickhouse'
        ? native.locator.database
        : row.providerId === 'sqlite'
          ? 'main'
          : row.providerId === 'redis'
            ? request?.providerId === 'redis' && request.database !== undefined
              ? request.database
              : '?'
            : null;
  return { connectionId, dbName };
}

export function registerLogTools(server: MCPServer, deps: MCPToolContext) {
  const { operationLogsModel, scope } = deps;

  server.tool(
    'activity_list',
    'List the operation history (queries, exports, imports, administration writes and more), newest first, in pages. Takes the activity filter (providers, categories, actions, states, origins, connectionId, target {database, collection}, from and to in ms, text, and mode: "roots" by default, which lists a child operation under its parent, or "all"), pageSize (1-200, default 50) and the cursor of the previous page. Returns {rows, nextCursor}. A row is an activity record: logId, operationId, category, action, state, origin, targetSnapshot, startedAt, finishedAt, durationMs, summary, capture, and when they apply error, counts, command, transfer, renamedTo and requestPreview. Pass nextCursor with the same filter to read on. A page can hold fewer rows than pageSize while nextCursor is not null; null means no more rows. A cursor that expired answers an error: read again with no cursor.',
    {
      filter: activityFilterFields
        .omit({ parentOperationId: true })
        .optional()
        .describe('The activity filter'),
      pageSize: z.number().int().min(1).max(200).optional().describe('Rows per page'),
      cursor: z.string().min(1).max(2048).optional().describe('The nextCursor of the previous page')
    },
    async ({ filter, pageSize, cursor }) => {
      // A restricted scope is checked row by row, and the read goes on past the rows it refuses,
      // so a page is short only at the end of the list.
      try {
        const page = operationLogsModel.listActivities({
          filter: filter ?? {},
          window: undefined,
          pageSize: pageSize ?? 50,
          ...(cursor === undefined ? {} : { cursor }),
          ...(scope.isRestricted()
            ? {
                keep: (row: ActivityRow, request: ActivityRequest | undefined) =>
                  scope.filterRows([scopeKey(row, request)]).length === 1
              }
            : {})
        });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ rows: page.rows, nextCursor: page.nextCursor })
            }
          ]
        };
      } catch (error) {
        if (!(error instanceof ActivityCursorError)) throw error;
        return { content: [{ type: 'text', text: error.message }], isError: true };
      }
    }
  );

  server.tool(
    'activity_clear',
    'Clear the operation history that has ended. Work still running stays.',
    {},
    async () => {
      await operationLogsModel.clear();
      broadcastEvent({ type: 'operationLogs:invalidate' });
      return { content: [{ type: 'text', text: 'Operation logs cleared' }] };
    }
  );

  server.tool(
    'activity_capture_get',
    'Get the current response storage configuration for operation logs. Returns {mode: "none"|"stripped"|"full", maxSizeKb: number}.',
    {},
    async () => {
      const config = await operationLogsModel.getResponseStorageConfig();
      return { content: [{ type: 'text', text: JSON.stringify(config) }] };
    }
  );

  server.tool(
    'activity_capture_set',
    'Configure how query responses are stored in operation logs. Mode: "none" = do not store responses, "stripped" = store truncated/stripped responses (default), "full" = store full responses up to max size. maxSizeKb controls the hard cap on response size.',
    {
      mode: z.enum(['none', 'stripped', 'full']).describe('Response storage mode'),
      maxSizeKb: z.number().min(1).max(1000).describe('Maximum response size in KB (1-1000)')
    },
    async ({ mode, maxSizeKb }) => {
      await operationLogsModel.setResponseStorageConfig({ mode, maxSizeKb });
      return {
        content: [
          {
            type: 'text',
            text: `Response storage config updated: mode=${mode}, maxSizeKb=${maxSizeKb}`
          }
        ]
      };
    }
  );
}
