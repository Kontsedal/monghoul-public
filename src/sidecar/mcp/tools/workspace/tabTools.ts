import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { broadcastEvent } from '../../../platform/eventBus';
import { setMCPActivityContext } from '../../activity/mcpActivityContext';
import { errorJson } from '../../approval/approvalGate';
import type { MCPToolContext } from '../../mcpToolContext';
import { withoutParameterValues } from '../query/parameterValues';
import { withMaskedConsole } from './redisConsoleView';
import { registerTabGet, registerTabSearch, registerWorkspaceGet } from './tabReadTools';
import { registerWorkspaceOpen, registerWorkspaceUpdate } from './tabRequestTools';
import { tabUnavailable } from './tabUnavailable';

/** Close or move would drop unapplied grid changes, which an assistant cannot ask to discard. */
export function gridDraftRefusal(
  deps: Pick<MCPToolContext, 'gridDrafts'>,
  tabId: string,
  verb: 'closed' | 'moved'
) {
  const pending = deps.gridDrafts?.pendingCount(tabId) ?? 0;
  if (pending === 0) return null;
  return errorJson({
    status: 'error',
    code: 'GRID_CHANGES_PENDING',
    pending,
    message: `This tab has ${pending} grid ${pending === 1 ? 'change' : 'changes'} the user has not applied. It is ${verb} only after the user applies or discards them.`
  });
}

export function registerTabTools(server: MCPServer, deps: MCPToolContext) {
  registerTabSearch(server, deps);
  registerTabRestore(server, deps);
  registerWorkspaceOpen(server, deps);
  registerOpenMarkdown(server, deps);
  registerWorkspaceGet(server, deps);
  registerTabGet(server, deps);
  registerWorkspaceUpdate(server, deps);
  registerResultView(server, deps);
  registerTabClose(server, deps);
  registerTabArrangement(server, deps);
}

function registerTabRestore(server: MCPServer, { workspaceModel }: MCPToolContext) {
  server.tool(
    'tab_restore',
    'Restore a previously closed tab. The tab is re-added to the active panel. Use tab_search with status "closed" to find tabs to restore.',
    {
      tabId: z.string().describe('ID of the closed tab to restore'),
      panelId: z.string().optional().describe('Target panel ID (defaults to active panel)')
    },
    async ({ tabId, panelId }) => {
      try {
        const restoredId = await workspaceModel.restoreTab({ tabId, panelId });
        return {
          content: [{ type: 'text', text: JSON.stringify({ restored: true, tabId: restoredId }) }]
        };
      } catch (error) {
        return { content: [{ type: 'text', text: (error as Error).message }], isError: true };
      }
    }
  );
}

function registerOpenMarkdown(server: MCPServer, { workspaceModel }: MCPToolContext) {
  server.tool(
    'tab_open_markdown',
    'Create a new markdown tab. The tab appears in the app UI with edit/preview modes. Returns the tab object with its id.',
    {
      content: z.string().describe('Markdown content'),
      title: z.string().optional().describe('Tab title'),
      sourceLabel: z.string().optional().describe('Source label (e.g., file path or description)')
    },
    async ({ content, title, sourceLabel }) => {
      const tab = await workspaceModel.addMarkdownTab({
        content,
        title: title || 'Markdown',
        sourceLabel,
        source: 'mcp'
      });
      setMCPActivityContext({ tabId: tab.id });
      return { content: [{ type: 'text', text: JSON.stringify(tab) }] };
    }
  );
}

/** How a query tab shows its result: `tab_set_split` and `tab_set_fullscreen`. */
function registerResultView(server: MCPServer, { workspaceModel }: MCPToolContext) {
  server.tool(
    'tab_set_split',
    'Set the editor/result viewer split ratio for a query tab. Size is the editor panel percentage (0 = result only, 100 = editor only, 60 = default). The split is persisted and restored when the tab is reopened.',
    {
      tabId: z.string().describe('Tab ID'),
      editorSplitSize: z
        .number()
        .min(0)
        .max(100)
        .describe('Editor panel size as percentage (0-100). 60 is default, 0 hides the editor.')
    },
    async ({ tabId, editorSplitSize }) => {
      const tab = await workspaceModel.getTab(tabId);
      if (!tab) return { content: [{ type: 'text', text: 'Tab not found' }], isError: true };
      if (tab.type !== 'query')
        return { content: [{ type: 'text', text: 'Not a query tab' }], isError: true };
      if (tab.payloadUnavailable) return tabUnavailable();
      await workspaceModel.setEditorSplitSize(tabId, editorSplitSize);
      broadcastEvent({
        type: 'workspace:tab-updated',
        payload: { tabId, changes: { editorSplitSize } }
      });
      return { content: [{ type: 'text', text: `Editor split size set to ${editorSplitSize}%` }] };
    }
  );

  server.tool(
    'tab_set_fullscreen',
    'Set the result viewer fullscreen mode for a query tab. "tab" mode hides the editor and fills the tab area with results. "window" mode fills the entire application window with results. null exits fullscreen. The mode is persisted.',
    {
      tabId: z.string().describe('Tab ID'),
      mode: z
        .enum(['tab', 'window'])
        .nullable()
        .describe(
          'Fullscreen mode: "tab" fills the tab area, "window" fills the entire window, null exits fullscreen'
        )
    },
    async ({ tabId, mode }) => {
      const tab = await workspaceModel.getTab(tabId);
      if (!tab) return { content: [{ type: 'text', text: 'Tab not found' }], isError: true };
      if (tab.type !== 'query')
        return { content: [{ type: 'text', text: 'Not a query tab' }], isError: true };
      if (tab.payloadUnavailable) return tabUnavailable();
      await workspaceModel.setResultFullscreen(tabId, mode);
      return {
        content: [
          {
            type: 'text',
            text: mode ? `Result fullscreen set to "${mode}" mode` : 'Result fullscreen disabled'
          }
        ]
      };
    }
  );
}

function registerTabClose(server: MCPServer, deps: MCPToolContext) {
  const { workspaceModel, approvalBroker, operationsModel } = deps;

  server.tool(
    'tab_close',
    'Close a tab. A tab with a query running, or one waiting for the user to review, is not closed: the answer names its operationId. Stop a run with operation_cancel first; a review ends when the user decides.',
    { tabId: z.string().describe('Tab ID') },
    async ({ tabId }) => {
      // A closed tab stays in the table for restore; to this tool it is not there.
      if (!(await workspaceModel.isTabOpen(tabId))) {
        return { content: [{ type: 'text', text: 'Tab not found' }], isError: true };
      }
      // A workspace tool does not stop a run or end a review; the user's close does.
      const review = approvalBroker.findByTabId(tabId);
      if (review?.status === 'pending') {
        return errorJson({
          status: 'error',
          code: 'TAB_UNDER_REVIEW',
          ...(review.operationId === undefined ? {} : { operationId: review.operationId }),
          message: "This tab's query waits for the user's review. It closes after the user decides."
        });
      }
      // The user's open transaction: closing the tab would roll it back.
      if (deps.openSessions?.snapshot(tabId).state === 'open') {
        return errorJson({
          status: 'error',
          code: 'TRANSACTION_OPEN',
          message:
            "This tab holds the user's open transaction. It closes after the user commits or rolls back."
        });
      }
      const running = operationsModel
        .getAll()
        .find((op) => op.tabId === tabId && op.status === 'running');
      if (running) {
        return errorJson({
          status: 'error',
          code: 'OPERATION_RUNNING',
          operationId: running.id,
          message:
            'A query is running in this tab. Stop it with operation_cancel first, then close the tab.'
        });
      }
      const refusal = gridDraftRefusal(deps, tabId, 'closed');
      if (refusal) return refusal;
      await workspaceModel.removeTab(tabId);
      return { content: [{ type: 'text', text: 'Tab removed' }] };
    }
  );
}

/** The place of open tabs in their panel: `tab_activate`, `tab_clone` and `tab_reorder`. */
function registerTabArrangement(server: MCPServer, { workspaceModel }: MCPToolContext) {
  server.tool(
    'tab_activate',
    'Set a tab as the active (visible) tab in its panel and make that panel the active panel.',
    { tabId: z.string().describe('Tab ID') },
    async ({ tabId }) => {
      const tab = await workspaceModel.getTab(tabId);
      if (!tab) return { content: [{ type: 'text', text: 'Tab not found' }], isError: true };
      await workspaceModel.activateTab(tabId);
      return { content: [{ type: 'text', text: 'Tab activated' }] };
    }
  );

  server.tool(
    'tab_clone',
    'Duplicate a tab in the same panel. Returns the new tab object with its generated id.',
    { tabId: z.string().describe('Tab ID to clone') },
    async ({ tabId }) => {
      try {
        const newTab = await workspaceModel.cloneTab(tabId);
        // The clone keeps the source's values; the answer shows their names only.
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(withMaskedConsole(withoutParameterValues(newTab)))
            }
          ]
        };
      } catch (error) {
        return {
          content: [{ type: 'text', text: (error as Error).message }],
          isError: true
        };
      }
    }
  );

  server.tool(
    'tab_reorder',
    'Reorder tabs within a panel by providing the desired tab ID order.',
    {
      panelId: z.string().describe('Panel ID'),
      tabIds: z.array(z.string()).describe('Ordered array of tab IDs')
    },
    async ({ panelId, tabIds }) => {
      // `reorderTabs` drops unknown ids, so check the panel to avoid reporting a move that did not
      // happen.
      const panel = await workspaceModel.getPanel(panelId);
      if (!panel) return { content: [{ type: 'text', text: 'Panel not found' }], isError: true };

      const foreign = tabIds.filter((id) => !panel.tabIds.includes(id));
      if (foreign.length > 0) {
        return {
          content: [
            {
              type: 'text',
              text: `These tabs are not in panel ${panelId}: ${foreign.join(', ')}. Move them with panel_move_tab first, or call workspace_get to see which panel holds them.`
            }
          ],
          isError: true
        };
      }

      await workspaceModel.reorderTabs(panelId, tabIds);
      const updated = await workspaceModel.getPanel(panelId);
      // The resulting order, so a caller that named a subset sees where the rest landed.
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ panelId, tabIds: updated?.tabIds ?? tabIds })
          }
        ]
      };
    }
  );
}
