import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { broadcastEvent } from '../../../platform/eventBus';
import type { MCPToolContext } from '../../mcpToolContext';
import { gridDraftRefusal } from './tabTools';

export function registerWindowTools(server: MCPServer, deps: MCPToolContext) {
  const { workspaceModel, scope } = deps;

  server.tool(
    'window_list',
    'List all detached (floating) windows. Returns [{id, tabId, bounds}].',
    {},
    async () => {
      const windows = await workspaceModel.getDetachedWindows();
      // A window is a handle on its tab, so the ones holding out-of-scope tabs go
      // the same way they do in workspace_get. `allowsTab` costs nothing while the
      // scope is unrestricted.
      const visible: typeof windows = [];
      for (const window of windows) {
        if (await scope.allowsTab(window.tabId)) visible.push(window);
      }
      return { content: [{ type: 'text', text: JSON.stringify(visible) }] };
    }
  );

  server.tool(
    'window_detach',
    'Detach a tab from its panel into a separate floating window. Returns the detached window object with its id and tabId.',
    { tabId: z.string().describe('Tab ID to detach') },
    async ({ tabId }) => {
      const refusal = gridDraftRefusal(deps, tabId, 'moved');
      if (refusal) return refusal;
      const result = await workspaceModel.detachTab(tabId);
      if (!result) return { content: [{ type: 'text', text: 'Tab not found' }], isError: true };
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    }
  );

  server.tool(
    'window_reattach',
    'Reattach a detached (floating) tab back into a panel in the main window. If no targetPanelId is specified, the tab is placed in the default panel.',
    {
      tabId: z.string().describe('Tab ID to reattach'),
      targetPanelId: z.string().optional().describe('Target panel ID (default: main panel)')
    },
    async ({ tabId, targetPanelId }) => {
      const refusal = gridDraftRefusal(deps, tabId, 'moved');
      if (refusal) return refusal;
      await workspaceModel.reattachTab(tabId, targetPanelId);
      return { content: [{ type: 'text', text: 'Tab reattached' }] };
    }
  );

  server.tool(
    'window_set_bounds',
    'Set the position and size of a detached window. Use window_list to find window IDs.',
    {
      windowId: z.string().describe('Detached window ID'),
      x: z.number().describe('X position (pixels from left)'),
      y: z.number().describe('Y position (pixels from top)'),
      width: z.number().describe('Window width in pixels'),
      height: z.number().describe('Window height in pixels')
    },
    async ({ windowId, x, y, width, height }) => {
      await workspaceModel.updateWindowBounds(windowId, { x, y, width, height });
      broadcastEvent({ type: 'window:set-bounds', payload: { windowId, x, y, width, height } });
      return { content: [{ type: 'text', text: 'Window bounds updated' }] };
    }
  );
}
