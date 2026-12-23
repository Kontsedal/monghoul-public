import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { broadcastEvent } from '../../../platform/eventBus';
import type { MCPToolContext } from '../../mcpToolContext';

export function registerPanelTools(server: MCPServer, deps: MCPToolContext) {
  const { workspaceModel } = deps;

  // With tabId it moves that tab into the new panel in the same write.
  server.tool(
    'panel_split',
    'Split a panel horizontally (side by side) or vertically (top and bottom). With tabId, the tab moves into the new panel in the same step; without it, the new panel is empty. Returns {newPanelId}.',
    {
      panelId: z.string().describe('Panel ID to split'),
      direction: z
        .enum(['horizontal', 'vertical'])
        .describe('Split direction: horizontal = side by side, vertical = top and bottom'),
      tabId: z.string().optional().describe('Tab ID to move into the new panel'),
      placement: z
        .enum(['before', 'after'])
        .optional()
        .describe(
          'Which half the NEW panel takes: before = left (horizontal) or top (vertical), after = right or bottom. Defaults to after.'
        )
    },
    async ({ panelId, direction, tabId, placement }) => {
      const panel = await workspaceModel.getPanel(panelId);
      if (!panel) return { content: [{ type: 'text', text: 'Panel not found' }], isError: true };
      if (tabId === undefined) {
        const result = await workspaceModel.splitPanel(panelId, direction, undefined, placement);
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      }
      if (!(await workspaceModel.getTab(tabId))) {
        return { content: [{ type: 'text', text: 'Tab not found' }], isError: true };
      }
      const result = await workspaceModel.splitAndMoveTab(
        panelId,
        direction,
        tabId,
        undefined,
        placement
      );
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    }
  );

  server.tool(
    'panel_move_tab',
    'Move a tab from its current panel to a different panel.',
    {
      tabId: z.string().describe('Tab ID to move'),
      targetPanelId: z.string().describe('Target panel ID')
    },
    async ({ tabId, targetPanelId }) => {
      if (!(await workspaceModel.getTab(tabId))) {
        return { content: [{ type: 'text', text: 'Tab not found' }], isError: true };
      }
      await workspaceModel.moveTabToPanel(tabId, targetPanelId);
      return { content: [{ type: 'text', text: 'Tab moved' }] };
    }
  );

  server.tool(
    'panel_remove',
    'Remove a panel from the layout. Any tabs in the panel are moved to the default panel, or to another panel when the default is the one removed. The last panel in the layout cannot be removed.',
    { panelId: z.string().describe('Panel ID to remove') },
    async ({ panelId }) => {
      // An id that names nothing is an error, not a bare success.
      const panel = await workspaceModel.getPanel(panelId);
      if (!panel) return { content: [{ type: 'text', text: 'Panel not found' }], isError: true };
      await workspaceModel.removePanel(panelId);
      // The model keeps the layout's last panel and says nothing, so the answer is what is left.
      if (await workspaceModel.getPanel(panelId)) {
        return {
          content: [{ type: 'text', text: 'The last panel in the layout cannot be removed.' }],
          isError: true
        };
      }
      return { content: [{ type: 'text', text: 'Panel removed' }] };
    }
  );

  server.tool(
    'panel_resize',
    'Resize panels in a split by setting their percentage sizes. The panelIds must be the direct children of a split node (in order), and sizes must sum to 100. Use workspace_get to inspect the current layout tree.',
    {
      panelIds: z
        .array(z.string())
        .describe('Ordered array of panel IDs in the split (must match layout order)'),
      sizes: z
        .array(z.number())
        .describe('New sizes as percentages (must sum to 100, e.g., [30, 70])')
    },
    async ({ panelIds, sizes }) => {
      if (panelIds.length !== sizes.length) {
        return {
          content: [{ type: 'text', text: 'panelIds and sizes must have the same length' }],
          isError: true
        };
      }
      /*
       * The renderer clamps what it is handed, so sizes such as `[30, 30]` or `[150, -50]` would
       * be rewritten while the answer says they were applied. An assistant cannot see that for
       * itself, so the tool checks the two rules of its description.
       */
      const invalid = sizes.find((size) => !Number.isFinite(size) || size <= 0);
      if (invalid !== undefined) {
        return {
          content: [
            {
              type: 'text',
              text: `Every size must be a positive number; got ${invalid}. Sizes are percentages of the split.`
            }
          ],
          isError: true
        };
      }
      const total = sizes.reduce((sum, size) => sum + size, 0);
      // Tolerance, not equality: thirds are 33.33 three times and that is a legitimate split.
      if (Math.abs(total - 100) > 0.5) {
        return {
          content: [
            { type: 'text', text: `Sizes must sum to 100; got ${Math.round(total * 100) / 100}.` }
          ],
          isError: true
        };
      }
      const applied = await workspaceModel.updateLayoutSizes(panelIds, sizes);
      if (!applied) {
        return {
          content: [
            {
              type: 'text',
              text: 'No split node has exactly these panels as its direct children, in this order. Call workspace_get and read the layout tree — resize takes the children of ONE split, not any set of panels.'
            }
          ],
          isError: true
        };
      }
      broadcastEvent({ type: 'workspace:invalidate' });
      return { content: [{ type: 'text', text: 'Panel sizes updated' }] };
    }
  );
}
