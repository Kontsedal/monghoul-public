import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MCPToolContext } from '../../mcpToolContext';

export function registerTaskTools(server: MCPServer, deps: MCPToolContext) {
  const { operationsModel, scope } = deps;

  // These tools see every server-side operation, not only the long-running ones: queries,
  // connection attempts and stats reads included.
  // With operationId it answers that
  // one operation, or {status: "not_found"}.
  server.tool(
    'operation_list',
    'List the operations the app currently has in flight (exports, imports, schema analysis, queries, connection attempts, stats). Returns [{id, kind, status, title, progress, progressDescription, createdAt, connectionId, cancellable}]. With operationId, returns that one operation as {id, kind, status, progress, title, progressDescription, createdAt}, or {status: "not_found"}. `progress` is a 0-100 number, or null for an operation that reports no percentage.',
    { operationId: z.string().optional().describe('Operation ID: answer this one operation only') },
    async ({ operationId }) => {
      // Filtered, because an operation's title carries the collection it is working on: an
      // out-of-scope export would otherwise be listed by name here even though every tool that
      // could act on it is gated.
      const tasks = scope.filterRows(operationsModel.getAll());
      if (operationId === undefined) {
        return { content: [{ type: 'text', text: JSON.stringify(tasks) }] };
      }
      const task = tasks.find((t) => t.id === operationId);
      if (!task) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ status: 'not_found', operationId }) }]
        };
      }
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              id: task.id,
              kind: task.kind,
              status: task.status,
              // `null` for an indeterminate operation, and it stays null: the reader is told
              // "no percentage", not "0%". JSON.stringify keeps it as `null`, never "null%".
              progress: task.progress,
              title: task.title,
              progressDescription: task.progressDescription,
              createdAt: task.createdAt
            })
          }
        ]
      };
    }
  );

  server.tool(
    'operation_cancel',
    'Cancel a running operation. Works for any operation listed by operation_list.',
    { operationId: z.string().describe('Operation/task ID') },
    async ({ operationId }) => {
      const { stopped, notCancellable } = operationsModel.requestCancel(operationId);
      const text = stopped
        ? 'Task cancelled'
        : notCancellable
          ? 'This task cannot be cancelled: the server is already running it'
          : 'Task not found or already completed';
      return { content: [{ type: 'text', text }] };
    }
  );
}
