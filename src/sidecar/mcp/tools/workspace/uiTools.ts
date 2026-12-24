import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { broadcastEvent } from '../../../platform/eventBus';
import type { MCPToolContext } from '../../mcpToolContext';

export function registerUiTools(server: MCPServer, _deps: MCPToolContext) {
  server.tool(
    'toast_show',
    'Show a toast notification in the app UI. Use this to inform the user about completed actions, warnings, or errors.',
    {
      message: z.string().describe('Toast message text'),
      level: z
        .enum(['success', 'error', 'info'])
        .describe('Toast level: success (green), error (red), or info (neutral)')
    },
    async ({ message, level }) => {
      // `source: 'mcp'` is what puts the AI marker on the toast. A message the user did not
      // cause must never be indistinguishable from one they did.
      broadcastEvent({ type: 'toast:show', payload: { message, level, source: 'mcp' } });
      return { content: [{ type: 'text', text: 'Toast shown' }] };
    }
  );
}
