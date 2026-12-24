import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { restoreResultDocuments, stripResultDocuments } from '@shared/query/queryResultStorage';
import type {
  BuilderStage,
  ChartConfig,
  ClusterMonitorTab,
  DatabaseMapTab,
  DetachedWindow,
  ExplainStats,
  MainWindow,
  MarkdownTab,
  Panel,
  PreviewDrawerConfig,
  QueryLogEntry,
  QueryResult,
  QueryTab,
  RunResultTarget,
  SerializedMongoValue,
  SetCodeResult,
  SplitPlacement,
  StoredQueryResult,
  Tab,
  TableConfig,
  TreeConfig,
  UserManagementTab,
  WindowBounds,
  Workspace,
  WorkspaceShell
} from '@shared/types';
import type { OperationsModel } from '../operations/operationsModel';
import { broadcastEvent } from '../platform/eventBus';
import { logger } from '../platform/logger';
import * as panels from './layout/panelOperations';
import * as windows from './layout/windowOperations';
import { type OpenDatabaseMapParams, openDatabaseMap } from './tabs/databaseMapTab';
import { withProviderSession } from './tabs/providerSessionResults';
import type { ProviderViewPatch } from './tabs/providerTabData';
import { ProviderTabRuns, providerLatestOperation } from './tabs/providerTabRuns';
import {
  type AddProviderTabParams,
  addProviderTab,
  type ProviderRequestSaveArgs,
  type ProviderRequestSaveOutcome,
  saveProviderRequest,
  saveProviderView
} from './tabs/providerTabWrites';
import { RedisTabRuns, redisLatestOperation } from './tabs/redisTabRuns';
import { RedisTabModel } from './tabs/redisTabWrites';
import {
  forgetSessionResult,
  readSessionResult,
  rememberSessionResult
} from './tabs/sessionResults';
import {
  type AddQueryTabParams,
  addQueryTab,
  appendTab,
  cloneTab,
  removeTab,
  restoreTab,
  type TabReviews
} from './tabs/tabLifecycle';
import type { WorkspaceRepository } from './workspaceRepository';
import {
  getDefaultPanelId,
  getMainWindow as readMainWindow,
  readWorkspace,
  readWorkspaceShell
} from './workspaceState';
import { WorkspaceWrites } from './workspaceWrites';

/** The tab types that need their profile: a profile delete closes them. */
const PROFILE_BOUND_TABS = ['cluster-monitor', 'user-management', 'database-map'] as const;

export class WorkspaceModel {
  private repository: WorkspaceRepository;
  /** Optional for tests; `app.ts` passes it, so `removeTab` stops a running query. */
  private operationsModel: OperationsModel | undefined;
  /** Bound after construction, since the models are built before the runtime. */
  private reviews: TabReviews | undefined;
  /** The kept outcomes a tab close drops. */
  private results: { forgetTab(tabId: string): void } | undefined;
  /** The structural write lock, taken by every public multi-step write; helpers do not take it. */
  private readonly writes = new WorkspaceWrites();
  /** A provider tab's run writes, for its executor. */
  readonly providerTabRuns: ProviderTabRuns;
  /** A Redis tab's console runs: the mark and the stored result. */
  readonly redisTabRuns: RedisTabRuns;
  /** A Redis tab's writes: the key browser's and the console's. */
  readonly redisTabs: RedisTabModel;

  constructor(repository: WorkspaceRepository, operationsModel?: OperationsModel) {
    this.repository = repository;
    this.operationsModel = operationsModel;
    this.providerTabRuns = new ProviderTabRuns(repository, (tabId) => this.readTab(tabId));
    this.redisTabRuns = new RedisTabRuns(repository, (tabId) => this.readTab(tabId));
    this.redisTabs = new RedisTabModel(
      repository,
      (tabId) => this.activate(tabId),
      (work) => this.writes.run(work)
    );
  }

  /** Called once by `createProviderRuntime` with its broker. */
  bindReviews(reviews: TabReviews): void {
    this.reviews = reviews;
  }

  /** The run coordinator's kept outcomes, bound as the reviews are. */
  bindResults(results: { forgetTab(tabId: string): void }): void {
    this.results = results;
  }

  getWorkspace(): Promise<Workspace> {
    return readWorkspace(this.repository);
  }

  getWorkspaceShell(): Promise<WorkspaceShell> {
    return readWorkspaceShell(this.repository);
  }

  getMainWindow(): Promise<MainWindow | undefined> {
    return readMainWindow(this.repository);
  }

  getDetachedWindows(): Promise<DetachedWindow[]> {
    return windows.getDetachedWindows(this.repository);
  }

  async getPanel(panelId: string): Promise<Panel | undefined> {
    const workspace = await this.getWorkspace();
    return workspace.panels[panelId];
  }

  async getAllPanels(): Promise<Panel[]> {
    const workspace = await this.getWorkspace();
    return Object.values(workspace.panels);
  }

  /** Straight from the repository, so the result blob comes with it. */
  async getTab(tabId: string): Promise<Tab | undefined> {
    return this.readTab(tabId);
  }

  /** A closed tab stays readable for restore. */
  async isTabOpen(tabId: string): Promise<boolean> {
    if (!(await this.repository.getTab(tabId))) return false;
    return (await this.repository.getClosedTab(tabId)) === null;
  }

  /**
   * Session view with off-disk documents put back; writers read the repository, so they never reach
   * disk.
   */
  private async readTab(tabId: string): Promise<Tab | undefined> {
    const tab = await this.repository.getTab(tabId);
    if (!tab) return undefined;
    if (tab.type === 'provider-query' || tab.type === 'redis') return withProviderSession(tab);
    if (tab.type !== 'query' || !tab.result) return tab;
    const live = readSessionResult(tabId);
    if (live) return { ...tab, result: restoreResultDocuments(tab.result, live) };
    // The withheld mark is the store's business.
    const { documentsWithheld: _withheld, ...result } = tab.result as StoredQueryResult;
    return { ...tab, result };
  }

  /** The stored result of an operation, with the session's off-disk documents if it ran here. */
  async findResultOfOperation(operationId: string): Promise<
    | {
        tabId: string;
        connectionId: string;
        database?: string;
        configRevision: number;
        stored: StoredQueryResult;
        session?: QueryResult;
      }
    | undefined
  > {
    const tabId = await this.repository.findTabIdByResultOperation(operationId);
    if (tabId === undefined) return undefined;
    const tab = await this.repository.getTab(tabId);
    if (tab?.type !== 'query' || tab.result?.operationId !== operationId) return undefined;
    // Only the run's own target: a switch moves the tab's, and `source` can be a sibling database.
    const target = tab.result.runTarget;
    if (target === undefined) return undefined;
    const session = readSessionResult(tabId);
    return {
      tabId,
      connectionId: target.connectionId,
      ...(target.database === undefined ? {} : { database: target.database }),
      configRevision: target.configRevision,
      stored: tab.result,
      ...(session?.operationId === operationId ? { session } : {})
    };
  }

  /** The tab's latest operation: the run in flight, else the run that wrote its result. */
  async latestOperationId(tabId: string): Promise<string | undefined> {
    const tab = await this.repository.getTab(tabId);
    if (tab?.type === 'provider-query') return providerLatestOperation(tab);
    // A Redis console's run in flight, else the run of its stored result.
    if (tab?.type === 'redis') return redisLatestOperation(tab);
    if (tab?.type !== 'query' || !tab.result) return undefined;
    return tab.result.executing
      ? (tab.result.executingOperationId ?? tab.result.operationId)
      : tab.result.operationId;
  }

  async getAllTabs(): Promise<Tab[]> {
    const workspace = await this.getWorkspace();
    return Object.values(workspace.tabs);
  }

  /** Get query tab by ID (for execution service) */
  async getQueryTab(tabId: string): Promise<QueryTab | undefined> {
    const tab = await this.readTab(tabId);
    return tab?.type === 'query' ? tab : undefined;
  }

  /** Under the lock, because a workspace with no panel gets one here. */
  getDefaultPanelId(): Promise<string> {
    return this.writes.run(() => getDefaultPanelId(this.repository));
  }

  addQueryTab(params: AddQueryTabParams): Promise<QueryTab> {
    return this.writes.run(() => addQueryTab(this.repository, params));
  }

  addMarkdownTab(params: {
    id?: string;
    content: string;
    title: string;
    sourceLabel?: string;
    panelId?: string;
    favoriteId?: string;
    /** See `addQueryTab` — a markdown tab an assistant wrote gets the same badge. */
    source?: 'user' | 'mcp';
  }): Promise<MarkdownTab> {
    return this.writes.run(() =>
      appendTab(this.repository, params, (slot) => ({
        ...slot,
        type: 'markdown',
        title: params.title,
        content: params.content,
        sourceLabel: params.sourceLabel,
        favoriteId: params.favoriteId,
        origin: params.source === 'mcp' ? 'mcp' : undefined
      }))
    );
  }

  addClusterMonitorTab(params: {
    id?: string;
    connectionId: string;
    title: string;
    pollIntervalMs?: number;
    panelId?: string;
    /** A provider other than MongoDB: on the tab and its push, never stored. */
    providerId?: string;
  }): Promise<ClusterMonitorTab> {
    return this.writes.run(() =>
      appendTab(this.repository, params, (slot) => ({
        ...slot,
        type: 'cluster-monitor',
        title: params.title,
        connectionId: params.connectionId,
        pollIntervalMs: params.pollIntervalMs ?? 5000,
        ...(params.providerId ? { providerId: params.providerId } : {})
      }))
    );
  }

  addUserManagementTab(params: {
    id?: string;
    connectionId: string;
    title: string;
    panelId?: string;
  }): Promise<UserManagementTab> {
    return this.writes.run(() =>
      appendTab(this.repository, params, (slot) => ({
        ...slot,
        type: 'user-management',
        title: params.title,
        connectionId: params.connectionId
      }))
    );
  }

  /** Open a database's one map, or focus it; one lock, so two opens add one. */
  openDatabaseMapTab(
    params: OpenDatabaseMapParams
  ): Promise<{ tab: DatabaseMapTab; existed: boolean }> {
    return this.writes.run(() =>
      openDatabaseMap(this.repository, (tabId) => this.activate(tabId), params)
    );
  }

  /** A PostgreSQL draft. See `providerTabWrites.ts`. */
  addProviderTab(params: AddProviderTabParams): Promise<ProviderQueryTab> {
    return this.writes.run(() => addProviderTab(this.repository, params));
  }

  /** The request save with its revision check, in the tab's chain like `updateTabCode`. */
  saveProviderRequest(...args: ProviderRequestSaveArgs): Promise<ProviderRequestSaveOutcome> {
    return saveProviderRequest(this.repository, ...args);
  }

  saveProviderView(tabId: string, patch: ProviderViewPatch): Promise<void> {
    return saveProviderView(this.repository, tabId, patch);
  }

  cloneTab(tabId: string, decorate?: (tab: Tab) => Promise<Tab>): Promise<Tab> {
    return this.writes.run(() => cloneTab(this.repository, tabId, decorate));
  }

  /** Locked: concurrent closes could leave an empty panel pointing at a closed tab. */
  removeTab(tabId: string): Promise<void> {
    return this.writes.run(async () => {
      await removeTab(this.repository, tabId, this.operationsModel, this.reviews);
      // Its operations then answer `expired`.
      this.results?.forgetTab(tabId);
    });
  }

  restoreTab(options?: { tabId?: string; panelId?: string }): Promise<string> {
    return this.writes.run(() => restoreTab(this.repository, options));
  }

  searchTabs(filters?: {
    query?: string;
    status?: 'active' | 'closed' | 'all';
    type?: string;
    connectionId?: string;
    dbName?: string;
    hasChart?: boolean;
    limit?: number;
    offset?: number;
  }) {
    return this.repository.searchTabs(filters ?? {});
  }

  /**
   * Close and delete a profile's monitor, user-management and map tabs, closed ones too. Query tabs
   * stay. Failures raise one `AggregateError` after the rest close.
   */
  closeProfileTabs(connectionId: string): Promise<void> {
    return this.writes.run(async () => {
      const tabs = await this.repository.getOpenTabsByConnectionId(
        connectionId,
        PROFILE_BOUND_TABS
      );
      const failures: Error[] = [];
      const failedPanels = new Set<string>();
      for (const tab of tabs) {
        try {
          if (tab.panelId) {
            await removeTab(this.repository, tab.id, this.operationsModel, this.reviews, {
              purge: false
            });
          } else {
            await windows.closeDetachedTab(this.repository, tab.id);
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          logger.warn(
            { tabId: tab.id, connectionId, error: message },
            'A profile tab close failed'
          );
          failures.push(new Error(`Tab ${tab.id}: ${message}`, { cause: error }));
          if (tab.panelId) failedPanels.add(tab.panelId);
        }
      }
      const deleted = await this.repository.deleteTabsByConnectionId(
        connectionId,
        PROFILE_BOUND_TABS
      );
      // A panel a failed close emptied goes like any emptied panel.
      for (const panelId of failedPanels) await panels.cleanupEmptyPanel(this.repository, panelId);
      // Closed rows left the closed list, so the windows read again.
      if (deleted > tabs.length || failures.length > 0) {
        broadcastEvent({ type: 'workspace:invalidate' });
      }
      if (failures.length > 0) {
        throw new AggregateError(failures, `${failures.length} profile tab close(s) failed`);
      }
    });
  }

  activateTab(tabId: string): Promise<void> {
    return this.writes.run(() => this.activate(tabId));
  }

  private async activate(tabId: string): Promise<void> {
    // Only need the tab to find its panelId — no full workspace needed
    const tab = await this.repository.getTab(tabId);
    if (!tab?.panelId) return;

    await this.repository.updatePanelActiveTab(tab.panelId, tabId);
    await this.repository.updateActivePanelId(tab.panelId);
    // The single place a tab becomes the visible one, so the single place recency is stamped.
    await this.repository.touchTabActivity(tabId);

    broadcastEvent({ type: 'workspace:tab-activated', payload: { tabId, panelId: tab.panelId } });
  }

  /** A reorder that names no panel is a reorder of the default panel. */
  reorderTabs(panelId: string | undefined, tabIds: string[]): Promise<void> {
    return this.writes.run(() => this.reorder(panelId, tabIds));
  }

  private async reorder(requested: string | undefined, tabIds: string[]): Promise<void> {
    const panelId = requested || (await getDefaultPanelId(this.repository));
    const panelTabs = await this.repository.getPanelTabs(panelId);
    const existingIds = panelTabs.map((t) => t.id);
    const named = tabIds.filter((id) => existingIds.includes(id));
    // Omitted ids would collide with renumbered ones, so append them in their current order.
    const omitted = existingIds.filter((id) => !named.includes(id));
    const filteredTabIds = [...named, ...omitted];

    await this.repository.reorderTabs(panelId, filteredTabIds);

    broadcastEvent({
      type: 'workspace:tabs-reordered',
      payload: { panelId, tabIds: filteredTabIds }
    });
  }

  /** Patch a query tab and ignore anything else; one type guard for every `set*`. */
  private async patchQueryTab(tabId: string, changes: Partial<QueryTab>): Promise<boolean> {
    const tab = await this.repository.getTab(tabId);
    if (tab?.type !== 'query') return false;
    await this.repository.updateTab(tabId, changes as Partial<Tab>);
    return true;
  }

  /** The code write with its revision check. See the repository. */
  updateTabCode(tabId: string, code: string, expectedRevision?: number): Promise<SetCodeResult> {
    return this.repository.updateTabCode(tabId, code, expectedRevision);
  }

  async setViewType(tabId: string, viewType: string): Promise<void> {
    await this.patchQueryTab(tabId, { viewType } as Partial<QueryTab>);
  }

  async setPinnedColumns(tabId: string, pinnedColumns: string[]): Promise<void> {
    await this.patchQueryTab(tabId, { pinnedColumns });
  }

  /** `pinnedColumns` is written alongside for the older readers that still look there. */
  async setTableConfig(tabId: string, tableConfig: TableConfig): Promise<void> {
    await this.patchQueryTab(tabId, { tableConfig, pinnedColumns: tableConfig.pinnedColumns });
  }

  async setTreeConfig(tabId: string, treeConfig: TreeConfig): Promise<void> {
    await this.patchQueryTab(tabId, { treeConfig });
  }

  async setPreviewDrawer(tabId: string, previewDrawer: PreviewDrawerConfig): Promise<void> {
    await this.patchQueryTab(tabId, { previewDrawer });
  }

  async setPageSize(tabId: string, pageSize: number): Promise<void> {
    await this.patchQueryTab(tabId, { pageSize });
  }

  async setEditorSplitSize(tabId: string, editorSplitSize: number): Promise<void> {
    await this.patchQueryTab(tabId, { editorSplitSize });
  }

  async setEditorMode(tabId: string, editorMode: 'code' | 'builder'): Promise<void> {
    await this.patchQueryTab(tabId, { editorMode });
  }

  async setBuilderState(
    tabId: string,
    builderStages: BuilderStage[],
    builderCollectionName: string
  ): Promise<void> {
    await this.patchQueryTab(tabId, { builderStages, builderCollectionName });
  }

  async updateTabContent(tabId: string, content: string): Promise<void> {
    const tab = await this.repository.getTab(tabId);
    if (tab?.type !== 'markdown') return;
    await this.repository.updateTab(tabId, { content } as Partial<Tab>);
  }

  async updatePollInterval(tabId: string, pollIntervalMs: number): Promise<void> {
    const tab = await this.repository.getTab(tabId);
    if (tab?.type !== 'cluster-monitor') return;
    await this.repository.updateTab(tabId, { pollIntervalMs } as Partial<Tab>);
  }

  async updateTabTarget(tabId: string, connectionId: string, dbName: string): Promise<void> {
    if (!(await this.patchQueryTab(tabId, { connectionId, dbName }))) return;
    broadcastEvent({
      type: 'workspace:tab-updated',
      payload: { tabId, changes: { connectionId, dbName } }
    });
  }

  async updateTabReadPreference(
    tabId: string,
    readPreference?: 'primary' | 'primaryPreferred' | 'secondary' | 'secondaryPreferred' | 'nearest'
  ): Promise<void> {
    // `null`, not `undefined`, so clearing the preference reaches the row.
    const patched = await this.patchQueryTab(tabId, {
      readPreference: readPreference ?? null
    } as unknown as Partial<QueryTab>);
    if (!patched) return;
    broadcastEvent({
      type: 'workspace:tab-updated',
      payload: { tabId, changes: { readPreference } }
    });
  }

  async updateTabTitle(tabId: string, title: string): Promise<void> {
    const tab = await this.repository.getTab(tabId);
    if (!tab) return;

    await this.repository.updateTab(tabId, { title });
    broadcastEvent({ type: 'workspace:tab-updated', payload: { tabId, changes: { title } } });
  }

  async setResultFullscreen(
    tabId: string,
    resultFullscreen: 'tab' | 'window' | null
  ): Promise<void> {
    const patched = await this.patchQueryTab(tabId, {
      resultFullscreen
    } as unknown as Partial<QueryTab>);
    if (!patched) return;
    broadcastEvent({
      type: 'workspace:tab-updated',
      payload: { tabId, changes: { resultFullscreen } }
    });
  }

  async saveChartConfig(tabId: string, chartConfig: ChartConfig): Promise<void> {
    // One link of the tab's chain, so a concurrent result and the chart both survive.
    const written = await this.repository.updateTabResult(tabId, (existing) => ({
      ...(existing || {}),
      chartConfig
    }));
    if (written) broadcastEvent({ type: 'tab:invalidate', payload: { tabId } });
  }

  /** The startup sweep: SQL drafts and Redis tabs first, which never throw, then MongoDB. */
  async clearStaleExecutingFlags(): Promise<number> {
    return (
      (await this.providerTabRuns.sweep()) +
      (await this.redisTabRuns.sweep()) +
      (await this.repository.clearStaleExecutingFlags())
    );
  }

  async setTabExecuting(tabId: string, operationId?: string): Promise<void> {
    const written = await this.repository.updateTabResult(tabId, (existing) => ({
      ...(existing || {}),
      executing: true,
      startedAt: new Date().toISOString(),
      // The result keeps its own `operationId`: its documents are the last run's.
      ...(operationId === undefined ? {} : { executingOperationId: operationId })
    }));
    if (!written) return;
    // Through `readTab`, so an off-disk connection keeps the last grid while the next run is in
    // flight.
    const updated = await this.readTab(tabId);
    broadcastEvent({ type: 'tab:execute-start', payload: { tabId, operationId, tab: updated } });
  }

  async setTabResult(
    tabId: string,
    result: {
      value?: SerializedMongoValue;
      error?: string;
      executedAt?: string;
      executionTimeMs?: number;
      connectionTimeMs?: number;
      collectionName?: string;
      hasMore?: boolean;
      resultLimit?: number;
      explainStats?: ExplainStats;
      logs?: QueryLogEntry[];
    },
    options?: { storeDocuments?: boolean; operationId?: string; target?: RunResultTarget }
  ): Promise<boolean> {
    /** `storeDocuments: false` keeps documents off disk, in session memory only. */
    const storeDocuments = options?.storeDocuments ?? true;
    // The operation and the run target travel with the result, so `result_get` tells runs apart.
    const own: QueryResult = {
      ...result,
      ...(options?.operationId === undefined ? {} : { operationId: options.operationId }),
      ...(options?.target === undefined ? {} : { runTarget: options.target })
    };
    if (storeDocuments) forgetSessionResult(tabId);
    else rememberSessionResult(tabId, own);
    // The repository stores it with this build's payload version.
    const stored = storeDocuments ? own : stripResultDocuments(own);

    // A chart saved during the run is kept; a gone tab gets nothing.
    const written = await this.repository.updateTabResult(tabId, (existing) => ({
      ...stored,
      executing: false,
      chartConfig: existing?.chartConfig
    }));
    if (!written) {
      forgetSessionResult(tabId);
      return false;
    }
    // Carry the post-write tab, with withheld documents, so renderers patch without a refetch.
    const updated = await this.readTab(tabId);
    broadcastEvent({
      type: 'tab:execute-complete',
      payload: {
        tabId,
        tab: updated,
        ...(options?.operationId === undefined ? {} : { operationId: options.operationId })
      }
    });
    return true;
  }

  /**
   * The end of a run whose result could not be stored: the tab stops executing and shows `text`.
   * The tab hears that the run ended even when this write fails too, so it is not left running.
   */
  async setTabUnsaved(tabId: string, operationId: string, text: string): Promise<void> {
    forgetSessionResult(tabId);
    let tab: Awaited<ReturnType<WorkspaceModel['readTab']>> | undefined;
    try {
      const written = await this.repository.updateTabResult(tabId, (existing) => ({
        error: text,
        executedAt: new Date().toISOString(),
        operationId,
        executing: false,
        chartConfig: existing?.chartConfig
      }));
      if (written) tab = await this.readTab(tabId);
    } finally {
      broadcastEvent({
        type: 'tab:execute-complete',
        payload: { tabId, operationId, ...(tab ? { tab } : {}) }
      });
    }
  }

  renamePanelName(panelId: string, name: string): Promise<void> {
    return panels.renamePanelName(this.repository, panelId, name);
  }

  removePanel(panelId: string): Promise<void> {
    return this.writes.run(() => panels.removePanel(this.repository, panelId));
  }

  moveTabToPanel(tabId: string, targetPanelId: string, insertIndex?: number): Promise<void> {
    return this.writes.run(() =>
      panels.moveTabToPanel(this.repository, tabId, targetPanelId, insertIndex)
    );
  }

  splitPanel(
    sourcePanelId: string,
    direction: 'horizontal' | 'vertical',
    newPanelId?: string,
    placement: SplitPlacement = 'after'
  ): Promise<{ newPanelId: string }> {
    return this.writes.run(() =>
      panels.splitPanel(this.repository, sourcePanelId, direction, newPanelId, placement)
    );
  }

  splitAndMoveTab(
    sourcePanelId: string,
    direction: 'horizontal' | 'vertical',
    tabId: string,
    newPanelId?: string,
    placement: SplitPlacement = 'after'
  ): Promise<{ newPanelId: string }> {
    return this.writes.run(() =>
      panels.splitAndMoveTab(
        this.repository,
        sourcePanelId,
        direction,
        tabId,
        newPanelId,
        placement
      )
    );
  }

  updateLayoutSizes(panelIds: string[], sizes: number[]): Promise<boolean> {
    return this.writes.run(() => panels.updateLayoutSizes(this.repository, panelIds, sizes));
  }

  detachTab(tabId: string): Promise<DetachedWindow | null> {
    return this.writes.run(() => windows.detachTab(this.repository, tabId));
  }

  reattachTab(tabId: string, targetPanelId?: string): Promise<void> {
    return this.writes.run(() => windows.reattachTab(this.repository, tabId, targetPanelId));
  }

  closeDetachedWindow(windowId: string): Promise<void> {
    return this.writes.run(() =>
      windows.closeDetachedWindow(this.repository, windowId, this.reviews)
    );
  }

  async updateWindowBounds(windowId: string, bounds: WindowBounds): Promise<void> {
    await this.repository.updateWindowBounds(windowId, bounds);
  }

  async setTabFavoriteId(tabId: string, favoriteId: string | null): Promise<void> {
    await this.repository.setTabFavoriteId(tabId, favoriteId);
    broadcastEvent({ type: 'workspace:invalidate' });
  }

  /** Returns the ids of the tabs whose link was cleared, for the caller to broadcast. */
  async clearFavoriteIdFromTabs(favoriteId: string): Promise<string[]> {
    const tabIds = await this.repository.clearFavoriteIdFromTabs(favoriteId);
    broadcastEvent({ type: 'workspace:invalidate' });
    return tabIds;
  }
}
