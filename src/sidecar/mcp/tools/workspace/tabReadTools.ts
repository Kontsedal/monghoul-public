/** The tools that read tabs: `tab_search`, `workspace_get` and `tab_get`, each within the scope. */
import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { isKnownTabPayload } from '@shared/providers/mongodb/mongoTabPayload';
import { TAB_TYPES } from '@shared/tabTypes';
import type { Tab, Workspace } from '@shared/types';
import { z } from 'zod';
import { redisRowTarget } from '../../../workspace/tabs/redisTabData';
import type { WorkspaceModel } from '../../../workspace/workspaceModel';
import type { MCPScopeGuard } from '../../access/mcpScopeGuard';
import { scopedPage } from '../../access/scopedPage';
import type { MCPToolContext } from '../../mcpToolContext';
import { withoutParameterValues } from '../query/parameterValues';
import { searchMatchShown, withMaskedConsole, withMaskedConsoles } from './redisConsoleView';

/** What `workspaceRepository.searchTabs` falls back to when no limit is given. */
const DEFAULT_TAB_SEARCH_LIMIT = 50;

/** One row of `searchTabs` — the repository's own projection, not a `Tab`. */
type SearchedTab = Awaited<ReturnType<WorkspaceModel['searchTabs']>>[number];

export function registerTabSearch(server: MCPServer, { workspaceModel, scope }: MCPToolContext) {
  server.tool(
    'tab_search',
    'Search across all tabs (active and closed). Use this to find tabs by content, title, connection, or metadata. Supports filtering by status (active/closed/all), tab type, connection, database, and whether the tab has a chart. Returns id, type, title, code, closedAt, createdAt for each match. Closed tabs can be restored with tab_restore.',
    {
      query: z.string().optional().describe('Text to search in tab title and code'),
      status: z
        .enum(['active', 'closed', 'all'])
        .optional()
        .describe('Filter by tab status (default: all)'),
      type: z
        .string()
        .optional()
        .describe(
          'Filter by tab type: query, provider-query (a SQL draft), redis (a key browser or a console), markdown, json-viewer, cluster-monitor, user-management, database-map'
        ),
      connectionId: z.string().optional().describe('Filter by connection ID'),
      dbName: z.string().optional().describe('Filter by database name'),
      hasChart: z.boolean().optional().describe('Filter to tabs with chart config'),
      limit: z.number().min(1).max(500).optional().describe('Max results (default 50, max 500)'),
      offset: z.number().min(0).optional().describe('Offset for pagination')
    },
    async (filters) => {
      // A row carries the tab's whole `data`; rows whose target this build cannot read are hidden
      // from a restricted scope.
      const inScope = (tabs: SearchedTab[]): SearchedTab[] =>
        tabs.filter((tab) => {
          const target = searchedTarget(tab);
          const unreadable =
            !(TAB_TYPES as readonly string[]).includes(tab.type) ||
            (tab.type === 'query' && !isKnownTabPayload(tab.data)) ||
            ((tab.type === 'provider-query' || tab.type === 'redis') &&
              target?.dbName === undefined);
          if (scope.isRestricted() && unreadable) return false;
          // A console matches only by the text an assistant may see.
          if (!searchMatchShown(tab, filters.query)) return false;
          return !target?.connectionId || scope.allowsDatabase(target.connectionId, target.dbName);
        });
      // Scope filters inside the paged query, so a short page always means no more matches.
      const matches = await scopedPage({
        fetchWindow: (window) => workspaceModel.searchTabs({ ...filters, ...window }),
        keep: inScope,
        // Matches the repository's own default (`workspaceRepository.searchTabs`).
        limit: filters.limit ?? DEFAULT_TAB_SEARCH_LIMIT,
        offset: filters.offset
      });
      // Saved values stay out; console credential lines are masked.
      const shown = matches.map((row) =>
        withMaskedConsole({ ...row, data: withoutParameterValues(row.data) })
      );
      return { content: [{ type: 'text', text: JSON.stringify(shown) }] };
    }
  );
}

export function registerWorkspaceGet(server: MCPServer, { workspaceModel, scope }: MCPToolContext) {
  server.tool(
    'workspace_get',
    'Get the workspace layout: panels, tabs, and window arrangement. Tab results are excluded for efficiency: each query tab, SQL draft (type provider-query) and Redis console (type redis) carries latestOperationId, the operation of its latest run, which result_get reads. Tabs on connections outside your access scope are omitted. A Redis console line that sends a password shows as its stored form, such as AUTH <hidden> <hidden>.',
    {},
    async () => {
      const workspace = await workspaceModel.getWorkspace();
      const shown = withDerivedActive(withoutDanglingActive(withoutHiddenTabs(workspace, scope)));
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              withMaskedConsoles(await withLatestOperations(shown, workspaceModel, scope))
            )
          }
        ]
      };
    }
  );
}

export function registerTabGet(server: MCPServer, { workspaceModel, scope }: MCPToolContext) {
  server.tool(
    'tab_get',
    'Get full details of a tab including its query code, result data, and chart config. Returns {id, type, title, connectionId, dbName, code, result?, latestOperationId?, ...}. A SQL draft (type provider-query) returns {id, type, title, connectionId, providerId, request: {database, schema, text, ...}, requestRevision, latestOperationId?, ...} and no result. A Redis tab (type redis) returns {id, type, title, connectionId, providerId, database, view, keys or console} and no result: result_get reads the last reply of a console by its latestOperationId; console.requestRevision is the base workspace_update takes, and a line that sends a password shows as AUTH <hidden> <hidden>. latestOperationId is the operation of the latest run of the tab: result_get reads that run within 1 MiB.',
    { tabId: z.string().describe('Tab ID') },
    async ({ tabId }) => {
      const tab = await workspaceModel.getTab(tabId);
      if (!tab) return { content: [{ type: 'text', text: 'Tab not found' }], isError: true };
      // The result only when the run's own target is in scope.
      const latest = await workspaceModel.latestOperationId(tabId);
      const latestOperationId =
        latest !== undefined && (await scope.allowsOperation(latest)) ? latest : undefined;
      const runTarget = tab.type === 'query' ? tab.result?.runTarget : undefined;
      const resultHidden =
        runTarget !== undefined &&
        !scope.allowsDatabase(runTarget.connectionId, runTarget.database);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              // Parameter values stay out; console credentials are masked.
              ...withMaskedConsole(withoutParameterValues(tab)),
              // Large results go through result_get within the MCP budget.
              ...(resultHidden || tab.type === 'provider-query' || tab.type === 'redis'
                ? { result: undefined }
                : {}),
              // The base revision `workspace_update` takes, on a query tab.
              ...(tab.type === 'query' ? { codeRevision: tab.codeRevision ?? 0 } : {}),
              ...(latestOperationId === undefined ? {} : { latestOperationId })
            })
          }
        ]
      };
    }
  );
}

/** Each query tab's latest operation, read for scoped tabs only. */
async function withLatestOperations(
  workspace: Workspace,
  model: Pick<WorkspaceModel, 'latestOperationId'>,
  scope: Pick<MCPScopeGuard, 'allowsOperation'>
): Promise<Workspace> {
  const entries = await Promise.all(
    Object.entries(workspace.tabs).map(async ([id, tab]) => {
      if (tab.type !== 'query' && tab.type !== 'provider-query' && tab.type !== 'redis') {
        return [id, tab] as const;
      }
      const latest = await model.latestOperationId(id);
      // Only an operation whose own target is in scope.
      const latestOperationId =
        latest !== undefined && (await scope.allowsOperation(latest)) ? latest : undefined;
      // `workspace_update`'s base revision, 0 for a tab never edited.
      const revision =
        tab.type === 'query'
          ? { codeRevision: (tab as { codeRevision?: number }).codeRevision ?? 0 }
          : {};
      return [
        id,
        {
          // A saved parameter value stays the user's.
          ...withoutParameterValues(tab),
          ...revision,
          ...(latestOperationId === undefined ? {} : { latestOperationId })
        }
      ] as const;
    })
  );
  return { ...workspace, tabs: Object.fromEntries(entries) };
}

function withoutHiddenTabs(workspace: Workspace, scope: MCPScopeGuard): Workspace {
  if (!scope.isRestricted()) return workspace;
  const hidden = new Set(
    Object.values(workspace.tabs)
      .filter(
        (tab) => 'connectionId' in tab && !scope.allowsDatabase(tabConnection(tab), tabDb(tab))
      )
      .map((tab) => tab.id)
  );
  if (hidden.size === 0) return workspace;

  const tabs = Object.fromEntries(Object.entries(workspace.tabs).filter(([id]) => !hidden.has(id)));
  const panels = Object.fromEntries(
    Object.entries(workspace.panels).map(([id, panel]) => [
      id,
      {
        ...panel,
        tabIds: panel.tabIds.filter((tabId) => !hidden.has(tabId)),
        activeTabId:
          panel.activeTabId && hidden.has(panel.activeTabId) ? undefined : panel.activeTabId
      }
    ])
  );

  return {
    ...workspace,
    tabs,
    panels,
    windows: workspace.windows.filter((w) => w.type !== 'detached' || !hidden.has(w.tabId))
  };
}

function tabDb(tab: Tab): string | undefined {
  if (tab.type === 'provider-query') return tab.request.database;
  if (tab.type === 'redis') return tab.database;
  return 'dbName' in tab ? tab.dbName : undefined;
}

/** None for an unreadable draft, so a restricted scope hides it. */
function tabConnection(tab: Tab & { connectionId: string }): string {
  if (tab.type === 'provider-query' && (tab.unavailable || !tab.request.database)) return '';
  if (tab.type === 'redis' && (tab.unavailable || !tab.database)) return '';
  return tab.connectionId;
}

/** A searched row's target, from its stored `data`: a draft keeps its database in its request. */
function searchedTarget(tab: SearchedTab): { connectionId?: string; dbName?: string } | null {
  const data = tab.data as {
    connectionId?: string;
    dbName?: string;
    request?: { database?: unknown };
  } | null;
  if (!data) return null;
  // A row the decoder reads as unavailable names nothing, so a restricted scope hides it.
  if (tab.type === 'redis') {
    const target = redisRowTarget(data);
    return target ? { connectionId: target.connectionId, dbName: target.database } : {};
  }
  if (tab.type !== 'provider-query') return data;
  const database = data.request?.database;
  return {
    ...(data.connectionId === undefined ? {} : { connectionId: data.connectionId }),
    ...(typeof database === 'string' ? { dbName: database } : {})
  };
}

/** Drop an `activeTabId` this panel does not hold, so an assistant never acts on a wrong id. */
function withoutDanglingActive(workspace: Workspace): Workspace {
  const panels = Object.fromEntries(
    Object.entries(workspace.panels).map(([id, panel]) => {
      const active = panel.activeTabId;
      const dangling =
        active !== undefined && (!(active in workspace.tabs) || !panel.tabIds.includes(active));
      return [id, dangling ? { ...panel, activeTabId: undefined } : panel];
    })
  );
  return { ...workspace, panels };
}

/**
 * `Tab.active` is always `false` in storage, where the panel's `activeTabId` is the one answer.
 * Derive it here, where a reader would otherwise conclude that no tab is open.
 */
function withDerivedActive<T extends { panels: Record<string, { activeTabId?: string }> }>(
  workspace: T
): T {
  const activeIds = new Set(
    Object.values(workspace.panels)
      .map((panel) => panel.activeTabId)
      .filter((id): id is string => typeof id === 'string')
  );
  const tabs = (workspace as { tabs?: Record<string, { id: string }> }).tabs;
  if (!tabs) return workspace;

  return {
    ...workspace,
    tabs: Object.fromEntries(
      Object.entries(tabs).map(([id, tab]) => [id, { ...tab, active: activeIds.has(id) }])
    )
  };
}
