import type { ChartConfig, QueryTab, Tab, TableConfig, TreeConfig } from '@shared/types';
import { isMCPToolCall } from '../../mcp/activity/mcpActivityContext';
import type { ApprovalBroker } from '../../mcp/approval/approvalContract';
import type { OperationsModel } from '../../operations/operationsModel';
import { broadcastEvent } from '../../platform/eventBus';
import { TabUnavailableError } from '../../providers/providerUnavailable';
import { cleanupEmptyPanel } from '../layout/panelOperations';
import type { WorkspaceRepository } from '../workspaceRepository';
import { findOtherPanel, getTargetPanelId, readWorkspace } from '../workspaceState';
import { forgetProviderResult } from './providerSessionResults';
import { forgetSessionResult } from './sessionResults';

/** The two broker calls a tab close needs; the runtime binds the broker. */
export type TabReviews = Pick<ApprovalBroker, 'findByTabId' | 'resolve'>;

/**
 * Closing a tab declines what an assistant asked to run in it. `isMCPToolCall()` tells who
 * declined, so an assistant closing its own review tab files no user rejection. Runs under the
 * workspace write lock: no wait on the renderer or the network.
 */
export async function rejectPendingApproval(
  reviews: TabReviews | undefined,
  tabId: string
): Promise<void> {
  const approval = reviews?.findByTabId(tabId);
  if (approval?.status === 'pending') {
    await reviews?.resolve(approval.id, 'rejected', isMCPToolCall() ? 'system' : 'user');
  }
}

/** One more than the highest `order`; a close does not renumber, so the count is wrong. */
function nextOrder(panelTabs: readonly Tab[]): number {
  return panelTabs.length > 0 ? Math.max(...panelTabs.map((t) => t.order)) + 1 : 0;
}

// These writes run under the workspace write lock (`workspaceWrites.ts`), which the
// read-then-write steps depend on.

/** The named panel while it exists, else the focused one, since another window may remove it. */
async function landingPanelId(
  repository: WorkspaceRepository,
  requested: string | undefined
): Promise<string> {
  if (requested && (await repository.panelExists(requested))) return requested;
  return getTargetPanelId(repository);
}

/**
 * Where a new tab lands and how it is announced. `background` focuses nothing, but a panel with
 * no tab still makes it active.
 */
export async function appendTab<T extends Tab>(
  repository: WorkspaceRepository,
  params: { id?: string; panelId?: string; autorun?: true; background?: boolean },
  build: (slot: { id: string; panelId: string; order: number; active: boolean }) => T
): Promise<T> {
  const panelId = await landingPanelId(repository, params.panelId);
  const panelTabs = await repository.getPanelTabs(panelId);
  const background = params.background === true && panelTabs.length > 0;
  const tab = build({
    id: params.id || crypto.randomUUID(),
    panelId,
    order: nextOrder(panelTabs),
    active: !background
  });

  await repository.createTab(tab);
  if (!background) {
    await repository.updatePanelActiveTab(panelId, tab.id);
    await repository.updateActivePanelId(panelId);
  }

  broadcastEvent({
    type: 'workspace:tab-added',
    // `autorun`: the main window marks the tab fresh (`AddQueryTabParams.autorun`).
    payload: {
      tab,
      panelId,
      ...(params.autorun ? { autorun: true } : {}),
      ...(background ? { background: true } : {})
    }
  });
  return tab;
}

export interface AddQueryTabParams {
  id?: string;
  connectionId: string;
  dbName: string;
  code: string;
  title: string;
  panelId?: string;
  favoriteId?: string;
  viewType?: string;
  pinnedColumns?: string[];
  tableConfig?: TableConfig;
  treeConfig?: TreeConfig;
  readPreference?: string;
  chartConfig?: ChartConfig;
  pageSize?: number;
  /** See `QueryTab.mcpResultLimit`. Write-once, like `source`. */
  mcpResultLimit?: number;
  insertAfterTabId?: string;
  /** Persisted as the tab's `origin` (the AI badge); only `user` tabs may auto-run. */
  source?: 'user' | 'mcp';
  /** Run on open, carried in the push because a detached window may create the tab. */
  autorun?: true;
}

/** Not through `appendTab`: it can land beside an existing tab. */
export async function addQueryTab(
  repository: WorkspaceRepository,
  params: AddQueryTabParams
): Promise<QueryTab> {
  let targetPanelId = params.panelId;
  if (!targetPanelId && params.insertAfterTabId) {
    const sourceTab = await repository.getTab(params.insertAfterTabId);
    if (sourceTab?.panelId) targetPanelId = sourceTab.panelId;
  }
  targetPanelId = await landingPanelId(repository, targetPanelId);

  const panelTabs = await repository.getPanelTabs(targetPanelId);
  const tabId = params.id || crypto.randomUUID();
  const sourceIndex = params.insertAfterTabId
    ? panelTabs.findIndex((t) => t.id === params.insertAfterTabId)
    : -1;
  // Beside the source, a renumber below writes the final order. At the end, one past the highest.
  const insertIndex = sourceIndex >= 0 ? sourceIndex + 1 : nextOrder(panelTabs);

  let code = params.code?.trim();
  if (!code || code.length === 0) {
    code = `db.collection('collection')
  .find({})
  .sort({ _id: -1 })
  .project({ })
  .limit(100)`;
    const { logger } = await import('../../platform/logger');
    logger.warn(
      { tabId, title: params.title, connectionId: params.connectionId, dbName: params.dbName },
      'Tab created with empty code, using fallback'
    );
  }

  const tab: QueryTab = {
    id: tabId,
    type: 'query',
    title: params.title,
    panelId: targetPanelId,
    order: insertIndex,
    active: true,
    connectionId: params.connectionId,
    dbName: params.dbName,
    code,
    favoriteId: params.favoriteId,
    viewType: (params.viewType as QueryTab['viewType']) || undefined,
    pinnedColumns: params.pinnedColumns,
    tableConfig: params.tableConfig,
    treeConfig: params.treeConfig,
    readPreference: (params.readPreference as QueryTab['readPreference']) || undefined,
    result: params.chartConfig ? { chartConfig: params.chartConfig } : undefined,
    pageSize: params.pageSize,
    mcpResultLimit: params.mcpResultLimit,
    // Written once and never updated, so the attribution can be trusted.
    origin: params.source === 'mcp' ? 'mcp' : undefined
  };

  await repository.createTab(tab);
  if (sourceIndex >= 0) {
    const newTabIds = panelTabs.map((t) => t.id);
    newTabIds.splice(insertIndex, 0, tabId);
    await repository.reorderTabs(targetPanelId, newTabIds);
  }
  await repository.updatePanelActiveTab(targetPanelId, tabId);
  await repository.updateActivePanelId(targetPanelId);

  broadcastEvent({
    type: 'workspace:tab-added',
    payload: {
      tab,
      panelId: targetPanelId,
      ...(sourceIndex >= 0 ? { insertAfterTabId: params.insertAfterTabId } : {}),
      source: params.source ?? 'user',
      ...(params.autorun ? { autorun: true } : {})
    }
  });
  return tab;
}

export async function removeTab(
  repository: WorkspaceRepository,
  tabId: string,
  operationsModel?: OperationsModel,
  reviews?: TabReviews,
  options: { purge: boolean } = { purge: true }
): Promise<void> {
  const tab = await repository.getTab(tabId);
  if (!tab) return;

  await rejectPendingApproval(reviews, tabId);

  // Before the soft delete, so a settling query writes into a row that exists.
  operationsModel?.stopByTabId(tabId);

  const panelId = tab.panelId;
  if (!panelId) return;

  const panelTabs = await repository.getPanelTabs(panelId);
  const tabIds = panelTabs.map((t) => t.id);

  const wasLastTabInPanel = tabIds.length === 1 && tabIds[0] === tabId;
  const index = tabIds.indexOf(tabId);
  const remainingTabIds = tabIds.filter((id) => id !== tabId);

  let newActiveTabId: string | undefined;
  let newActivePanelId: string | undefined;

  const workspace = await readWorkspace(repository);
  const panel = workspace.panels[panelId];

  if (panel?.activeTabId === tabId) {
    if (remainingTabIds.length > 0) {
      newActiveTabId = remainingTabIds[Math.min(index, remainingTabIds.length - 1)]!;
      await repository.updatePanelActiveTab(panelId, newActiveTabId);
    } else {
      await repository.updatePanelActiveTab(panelId, null);
      if (workspace.activePanelId === panelId) {
        newActivePanelId = findOtherPanel(workspace, panelId);
        if (newActivePanelId) await repository.updateActivePanelId(newActivePanelId);
      }
    }
  }

  // The session copy of a result goes with the row.
  forgetSessionResult(tabId);
  forgetProviderResult(tabId);
  await repository.softDeleteTab(tabId);
  // A profile delete purges no closed tab.
  if (options.purge) await repository.purgeOldClosedTabs(100);

  if (wasLastTabInPanel) {
    await cleanupEmptyPanel(repository, panelId);
    // The closed id lets the renderer free that tab's editor buffers.
    broadcastEvent({ type: 'workspace:invalidate', payload: { closedTabId: tabId } });
  } else {
    broadcastEvent({
      type: 'workspace:tab-removed',
      payload: { tabId, panelId, newActiveTabId, newActivePanelId }
    });
  }
}

/** Restore the most recently closed tab, or a specific one by id, as the panel's active tab. */
export async function restoreTab(
  repository: WorkspaceRepository,
  options?: { tabId?: string; panelId?: string }
): Promise<string> {
  // An unknown id must not become the panel's active tab.
  const tabToRestore = options?.tabId
    ? await repository.getClosedTab(options.tabId)
    : await repository.getMostRecentlyClosedTab();

  if (!tabToRestore) {
    throw new Error(
      options?.tabId ? `Tab ${options.tabId} is not a closed tab` : 'No closed tabs to restore'
    );
  }

  // Refuse an unknown panel by name, before any write.
  if (options?.panelId && !(await repository.panelExists(options.panelId))) {
    throw new Error(`Panel ${options.panelId} not found`);
  }
  const workspace = await readWorkspace(repository);
  const panelId = options?.panelId || workspace.activePanelId || Object.keys(workspace.panels)[0];
  if (!panelId) throw new Error('No panel available');

  const panelTabs = await repository.getPanelTabs(panelId);
  const maxOrder = panelTabs.length > 0 ? Math.max(...panelTabs.map((t) => t.order)) + 1 : 0;

  await repository.restoreTab(tabToRestore.id, panelId, maxOrder);
  await repository.updatePanelActiveTab(panelId, tabToRestore.id);

  broadcastEvent({ type: 'workspace:invalidate' });
  return tabToRestore.id;
}

/** `decorate` adds what the store does not hold, such as a Cluster Monitor tab's `providerId`. */
export async function cloneTab(
  repository: WorkspaceRepository,
  tabId: string,
  decorate: (tab: Tab) => Promise<Tab> = async (tab) => tab
): Promise<Tab> {
  const originalTab = await repository.getTab(tabId);
  if (!originalTab) throw new Error(`Tab ${tabId} not found`);
  // A provider tab this build cannot read stays readable where it is.
  if (originalTab.type === 'provider-query' && originalTab.unavailable) {
    throw new TabUnavailableError(tabId);
  }
  // A Redis tab too.
  if (originalTab.type === 'redis' && originalTab.unavailable) {
    throw new TabUnavailableError(tabId);
  }

  const panelId = originalTab.panelId;
  if (!panelId) throw new Error(`Tab ${tabId} has no panel`);

  // Right after its source, as browsers clone tabs.
  const panelTabs = await repository.getPanelTabs(panelId);
  const sourceIndex = panelTabs.findIndex((t) => t.id === tabId);
  const newTabId = crypto.randomUUID();
  const newTabIds = panelTabs.map((t) => t.id);
  newTabIds.splice(sourceIndex + 1, 0, newTabId);

  // `origin` is kept: the copy holds the same AI-authored content.
  const newTab: Tab = {
    ...originalTab,
    id: newTabId,
    // Placeholder order; reorderTabs below assigns the canonical sequence.
    order: sourceIndex + 1,
    title: `${originalTab.title} (copy)`,
    active: true
  };
  // A clone is a new unsaved query, so it is not linked to the favorite.
  if ('favoriteId' in newTab) newTab.favoriteId = undefined;
  // A clone of a tab a newer build saved is this build's own tab with the kept code.
  if (newTab.type === 'query') delete newTab.payloadUnavailable;
  // A clone starts its own revisions and holds no result.
  if (newTab.type === 'provider-query') {
    newTab.requestRevision = 1;
    delete newTab.result;
    // Nor the source's run: the event names no operation of the clone.
    delete newTab.execution;
  }
  // Likewise for a Redis console.
  if (newTab.type === 'redis') {
    if (newTab.console) newTab.console = { ...newTab.console, requestRevision: 1 };
    delete newTab.result;
    delete newTab.execution;
  }
  // The copied result names no operation; only the tab that ran it answers for it.
  if (newTab.type === 'query' && newTab.result) {
    const {
      operationId: _operation,
      executingOperationId: _executing,
      runTarget: _target,
      ...copied
    } = newTab.result;
    newTab.result = copied;
  }

  await repository.createTab(newTab);
  await repository.reorderTabs(panelId, newTabIds);
  await repository.updatePanelActiveTab(panelId, newTabId);
  const shown = await decorate(newTab);

  broadcastEvent({
    type: 'workspace:tab-added',
    payload: { tab: shown, panelId, insertAfterTabId: tabId }
  });
  return shown;
}
