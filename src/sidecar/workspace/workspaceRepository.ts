import { withResultVersion } from '@shared/providers/mongodb/mongoResult';
import { isKnownTabPayload, MONGO_TAB_VERSION } from '@shared/providers/mongodb/mongoTabPayload';
import type {
  LayoutNode,
  QueryResult,
  QueryTab,
  SetCodeResult,
  Tab,
  TabType,
  WindowBounds,
  Workspace,
  WorkspaceShell
} from '@shared/types';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { DrizzleDB } from '../platform/storage/database';
import * as schema from '../platform/storage/schema';
import { clearStaleExecutingFlags, providerRunMarks } from './startupSweeps';
import {
  closeDetachedTabRows,
  deletePanelRow,
  detachTabRows,
  insertPanelInLayout,
  reattachTabRows,
  renumberTabs,
  restoreTabRow,
  softDeleteTabRows
} from './structureWrites';
import { deleteTabsOfProfile, openTabsOfProfile } from './tabs/profileTabs';
import { encodeTabData, TAB_DATA_FIELDS, TabPayloadUnavailableError } from './tabs/tabRowEncoder';
import { searchTabs } from './tabs/tabSearch';
import { assembleWorkspace, assembleWorkspaceShell } from './workspaceAssembly';
import { rowToTab, tabHasFavoriteLink } from './workspaceRowMapping';

export { DEFAULT_DETACHED_WINDOW_BOUNDS } from './workspaceRowMapping';

export class WorkspaceRepository {
  private db: DrizzleDB;
  /** Tail of the in-flight `updateTab` chain per tab — see `updateTab` for why. */
  private tabUpdateChains = new Map<string, Promise<unknown>>();
  constructor(db: DrizzleDB) {
    this.db = db;
  }

  get(): Promise<Workspace> {
    return assembleWorkspace(this.db);
  }

  getShell(): Promise<WorkspaceShell> {
    return assembleWorkspaceShell(this.db);
  }

  async updateLayout(layout: LayoutNode): Promise<void> {
    await this.db
      .update(schema.workspace)
      .set({ layout, updatedAt: new Date() })
      .where(eq(schema.workspace.id, 1))
      .run();
  }

  async updateActivePanelId(panelId: string | null): Promise<void> {
    await this.db
      .update(schema.workspace)
      .set({ activePanelId: panelId || null, updatedAt: new Date() })
      .where(eq(schema.workspace.id, 1))
      .run();
  }

  /**
   * Delete an empty panel and fix the layout in one transaction; a non-empty one throws
   * `PanelNotEmptyError`.
   */
  async deletePanel(
    panelId: string,
    changes: { layout?: LayoutNode; activeFallback?: string | null } = {}
  ): Promise<void> {
    deletePanelRow(this.db, panelId, changes);
  }

  /** Create a panel row and write the layout that names it, in one transaction. */
  async createPanelInLayout(
    panelId: string,
    layout: LayoutNode,
    options: { activate?: boolean } = {}
  ): Promise<void> {
    insertPanelInLayout(this.db, panelId, layout, options);
  }

  /**
   * Guards every write that takes a panel id: an unknown id would otherwise be written to
   * `activePanelId` and break every later tab create.
   */
  async panelExists(panelId: string): Promise<boolean> {
    const row = await this.db.query.panels.findFirst({
      where: eq(schema.panels.id, panelId),
      columns: { id: true }
    });
    return row !== undefined;
  }

  async updatePanelActiveTab(panelId: string, activeTabId: string | null): Promise<void> {
    await this.db
      .update(schema.panels)
      .set({ activeTabId, updatedAt: new Date() })
      .where(eq(schema.panels.id, panelId))
      .run();
  }

  async updatePanelName(panelId: string, name: string): Promise<void> {
    await this.db
      .update(schema.panels)
      .set({ name, updatedAt: new Date() })
      .where(eq(schema.panels.id, panelId))
      .run();
  }

  async createTab(tab: Tab): Promise<string> {
    const id = tab.id;
    const now = new Date();

    const data = encodeTabData(tab);
    // If query tab has a result (a clone, or a favorite's chart), store it in tab_results with
    // this build's payload version.
    const initialResult = tab.type === 'query' ? (tab as QueryTab).result : undefined;

    // One transaction for the tab row and its result row.
    this.db.transaction((tx) => {
      tx.insert(schema.tabs)
        .values({
          id,
          type: tab.type,
          title: tab.title,
          order: tab.order,
          panelId: tab.panelId || null,
          favoriteId: tabHasFavoriteLink(tab.type)
            ? (tab as { favoriteId?: string }).favoriteId || null
            : null,
          data,
          // A new tab is the most recent, for the palette's Recent list.
          lastActiveAt: now,
          createdAt: now,
          updatedAt: now
        })
        .run();

      if (initialResult) {
        tx.insert(schema.tabResults)
          .values({
            tabId: id,
            result: withResultVersion(initialResult),
            updatedAt: now
          })
          .run();
      }
    });

    return id;
  }

  /**
   * `undefined` leaves a field alone; `null` clears it. Serialized per tab: the renderer batches
   * concurrent updates of the whole `data` column. A rejected link does not wedge the chain.
   */
  updateTab(tabId: string, updates: Partial<Tab>): Promise<void> {
    return this.chainTabWork(tabId, () => this.applyTabUpdate(tabId, updates));
  }

  /**
   * Read the stored result and write `next`'s value, in the tab's chain, so concurrent writers see
   * each other. False for a gone, closed or non-query tab: a late run must not revive a result the
   * close deleted.
   */
  updateTabResult(
    tabId: string,
    next: (existing: QueryResult | undefined) => QueryResult | null
  ): Promise<boolean> {
    return this.chainTabWork(tabId, async () => {
      const closed = await this.db
        .select({ closedAt: schema.tabs.closedAt })
        .from(schema.tabs)
        .where(eq(schema.tabs.id, tabId))
        .get();
      if (!closed || closed.closedAt !== null) return false;
      const tab = await this.getTab(tabId);
      if (tab?.type !== 'query' || tab.payloadUnavailable) return false;
      const result = next(tab.result);
      if (result === null) return false;
      // Every write through here stores this build's payload version: the run's result,
      // the executing mark and a chart save alike.
      await this.applyTabUpdate(tabId, { result: withResultVersion(result) } as Partial<Tab>);
      return true;
    });
  }

  /**
   * Write the code in the tab's chain. With `expectedRevision`, only over that revision; otherwise
   * it answers the stored code. An MCP write passes none. Each write raises the revision.
   */
  updateTabCode(tabId: string, code: string, expectedRevision?: number): Promise<SetCodeResult> {
    return this.chainTabWork(tabId, async () => {
      const tab = await this.getTab(tabId);
      if (tab?.type !== 'query' || tab.payloadUnavailable) return { status: 'missing' } as const;
      const revision = tab.codeRevision ?? 0;
      if (expectedRevision !== undefined && expectedRevision !== revision) {
        return { status: 'conflict', revision, code: tab.code } as const;
      }
      await this.applyTabUpdate(tabId, { code, codeRevision: revision + 1 } as Partial<Tab>);
      return { status: 'saved', revision: revision + 1 } as const;
    });
  }

  /** A provider tab's data write in the tab's chain; null from `work` writes nothing. */
  updateProviderTabData<T>(
    tabId: string,
    work: (data: Record<string, unknown> | null) => {
      data: Record<string, unknown> | null;
      answer: T;
      /** Delete the stored result in the same write (a target change). */
      clearResult?: boolean;
      /** The tab's new title, in the same write (a Redis console's database). */
      title?: string;
    },
    /** The row type the write opens: a SQL draft, or a Redis tab. */
    rowType: 'provider-query' | 'redis' = 'provider-query'
  ): Promise<T> {
    return this.chainTabWork(tabId, async () => {
      const row = await this.db
        .select({ type: schema.tabs.type, data: schema.tabs.data, closedAt: schema.tabs.closedAt })
        .from(schema.tabs)
        .where(eq(schema.tabs.id, tabId))
        .get();
      const open = row?.type === rowType && row.closedAt === null;
      const stored = open && row.data !== null && typeof row.data === 'object' ? row.data : {};
      const { data, answer, clearResult, title } = work(
        open ? (stored as Record<string, unknown>) : null
      );
      if (data !== null) {
        this.db.transaction((tx) => {
          tx.update(schema.tabs)
            .set({ data, ...(title === undefined ? {} : { title }), updatedAt: new Date() })
            .where(eq(schema.tabs.id, tabId))
            .run();
          if (clearResult) {
            tx.delete(schema.tabResults).where(eq(schema.tabResults.tabId, tabId)).run();
          }
        });
      }
      return answer;
    });
  }

  /**
   * A provider tab's run write in the tab's chain, data and result in one transaction. A closed tab
   * takes the data (to clear its mark) but never a result. Answers whether an open tab took it.
   */
  updateProviderTabRun(
    tabId: string,
    work: (
      data: Record<string, unknown> | null,
      open: boolean
    ) => {
      data: Record<string, unknown> | null;
      result?: unknown;
    },
    /** The row type the run writes: a SQL draft, or a Redis tab's console. */
    rowType: 'provider-query' | 'redis' = 'provider-query'
  ): Promise<boolean> {
    return this.chainTabWork(tabId, async () => {
      const row = await this.db
        .select({ type: schema.tabs.type, data: schema.tabs.data, closedAt: schema.tabs.closedAt })
        .from(schema.tabs)
        .where(eq(schema.tabs.id, tabId))
        .get();
      const kind = row?.type === rowType;
      const open = kind && row.closedAt === null;
      const stored = kind && row.data !== null && typeof row.data === 'object' ? row.data : {};
      const answer = work(kind ? (stored as Record<string, unknown>) : null, open);
      const data = answer.data;
      const result = open ? answer.result : undefined;
      if (!kind || (data === null && result === undefined)) return false;
      const now = new Date();
      this.db.transaction((tx) => {
        if (data !== null) {
          tx.update(schema.tabs)
            .set({ data, updatedAt: now })
            .where(eq(schema.tabs.id, tabId))
            .run();
        }
        if (result !== undefined) {
          tx.insert(schema.tabResults)
            .values({ tabId, result, updatedAt: now })
            .onConflictDoUpdate({
              target: schema.tabResults.tabId,
              set: { result, updatedAt: now }
            })
            .run();
        }
      });
      return open;
    });
  }

  /** Run one piece of work on a tab after every earlier one; a failure does not wedge the chain. */
  private chainTabWork<T>(tabId: string, work: () => Promise<T>): Promise<T> {
    const prev = this.tabUpdateChains.get(tabId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(work);
    this.tabUpdateChains.set(tabId, next);
    const cleanup = () => {
      if (this.tabUpdateChains.get(tabId) === next) this.tabUpdateChains.delete(tabId);
    };
    next.then(cleanup, cleanup);
    return next;
  }

  private async applyTabUpdate(tabId: string, updates: Partial<Tab>): Promise<void> {
    const u = updates as Partial<Tab> & Record<string, unknown>;

    const hasDataUpdates = TAB_DATA_FIELDS.some((f) => u[f] !== undefined);
    if (hasDataUpdates || u.result !== undefined) await this.assertPayloadWritable(tabId);

    // Handle result separately — stored in tab_results table
    if (u.result !== undefined) {
      await this.db
        .insert(schema.tabResults)
        .values({
          tabId,
          result: u.result,
          updatedAt: new Date()
        })
        .onConflictDoUpdate({
          target: schema.tabResults.tabId,
          set: { result: u.result, updatedAt: new Date() }
        })
        .run();
    }

    // Handle data field updates (read-modify-write)
    if (hasDataUpdates) {
      const existing = await this.db.query.tabs.findFirst({
        where: eq(schema.tabs.id, tabId)
      });

      if (existing) {
        const existingData = (existing.data as Record<string, unknown>) || {};

        // Merge updates into existing data. `null` clears (see the doc comment above).
        const mergedData = { ...existingData };
        for (const field of TAB_DATA_FIELDS) {
          if (u[field] === null) {
            delete mergedData[field];
          } else if (u[field] !== undefined) {
            mergedData[field] = u[field];
          }
        }

        // The next write of a 1.x query row stores this build's version.
        if (existing.type === 'query') mergedData['version'] = MONGO_TAB_VERSION;
        const values: Partial<typeof schema.tabs.$inferInsert> = {
          data: mergedData,
          updatedAt: new Date()
        };

        // Title is a direct column, not in data JSON
        if (u.title !== undefined) {
          values.title = u.title;
        }

        await this.db.update(schema.tabs).set(values).where(eq(schema.tabs.id, tabId)).run();
      }
    } else if (u.title !== undefined) {
      // Only title update, no data fields
      await this.db
        .update(schema.tabs)
        .set({ title: u.title, updatedAt: new Date() })
        .where(eq(schema.tabs.id, tabId))
        .run();
    }
  }

  /** A row of an unknown newer version keeps its payload; title, panel and order still write. */
  private async assertPayloadWritable(tabId: string): Promise<void> {
    const row = await this.db
      .select({ type: schema.tabs.type, data: schema.tabs.data })
      .from(schema.tabs)
      .where(eq(schema.tabs.id, tabId))
      .get();
    if (row?.type === 'query' && !isKnownTabPayload(row.data)) {
      throw new TabPayloadUnavailableError(tabId);
    }
    // A provider tab's data has its own writes (`updateProviderTabData`): a MongoDB merge would
    // write MongoDB fields into it.
    if (row?.type === 'provider-query') {
      throw new Error(`Tab ${tabId} is a provider tab; a MongoDB tab write does not apply to it`);
    }
    // A Redis tab's row is the key browser's and the console's: their own writes
    // are `redisTabWrites.ts` and the console's.
    if (row?.type === 'redis') {
      throw new Error(`Tab ${tabId} is a Redis tab; a MongoDB tab write does not apply to it`);
    }
  }

  async deleteTab(tabId: string): Promise<void> {
    await this.db.delete(schema.tabs).where(eq(schema.tabs.id, tabId)).run();
  }

  /** In the tab's chain, so a run's result cannot land between the close and the delete. */
  softDeleteTab(tabId: string): Promise<void> {
    // The two statements are one transaction.
    return this.chainTabWork(tabId, async () => {
      const now = new Date();
      this.db.transaction((tx) => softDeleteTabRows(tx, tabId, now));
    });
  }

  /** The window row and the tab close in one transaction, in the tab's chain. */
  closeDetachedTab(tabId: string): Promise<void> {
    return this.chainTabWork(tabId, async () => closeDetachedTabRows(this.db, tabId));
  }

  restoreTab(tabId: string, panelId: string, order: number): Promise<void> {
    // In the tab's chain, like the close.
    return this.chainTabWork(tabId, async () => {
      // A restored tab is the most recent, for the palette's Recent list.
      this.db.transaction((tx) => restoreTabRow(tx, tabId, panelId, order, new Date()));
    });
  }

  /** `updatedAt` is untouched: it means the content changed. */
  async touchTabActivity(tabId: string): Promise<void> {
    await this.db
      .update(schema.tabs)
      .set({ lastActiveAt: new Date() })
      .where(eq(schema.tabs.id, tabId))
      .run();
  }

  async getMostRecentlyClosedTab(): Promise<{ id: string; type: string; title: string } | null> {
    const row = this.db
      .select({ id: schema.tabs.id, type: schema.tabs.type, title: schema.tabs.title })
      .from(schema.tabs)
      .where(isNotNull(schema.tabs.closedAt))
      .orderBy(desc(schema.tabs.closedAt))
      .limit(1)
      .get();
    return row ?? null;
  }

  /** A closed tab by id, or null — `restoreTab` has to know the row exists before it writes. */
  async getClosedTab(tabId: string): Promise<{ id: string } | null> {
    const row = this.db
      .select({ id: schema.tabs.id })
      .from(schema.tabs)
      .where(and(eq(schema.tabs.id, tabId), isNotNull(schema.tabs.closedAt)))
      .get();
    return row ?? null;
  }

  searchTabs(filters: Parameters<typeof searchTabs>[1]) {
    return searchTabs(this.db, filters);
  }

  /** The open tab whose stored result `operation` wrote; a later run replaces it. */
  async findTabIdByResultOperation(
    operationId: string,
    type: 'query' | 'provider-query' | 'redis' = 'query'
  ): Promise<string | undefined> {
    const row = await this.db
      .select({ tabId: schema.tabResults.tabId })
      .from(schema.tabResults)
      .innerJoin(schema.tabs, eq(schema.tabs.id, schema.tabResults.tabId))
      .where(
        and(
          sql`json_extract(${schema.tabResults.result}, '$.operationId') = ${operationId}`,
          isNull(schema.tabs.closedAt),
          // Both tab kinds' results have an `operationId`.
          eq(schema.tabs.type, type)
        )
      )
      .get();
    return row?.tabId;
  }

  /** The provider tabs, open or closed, that hold an executing mark, with their result. */
  providerRunMarks(
    rowType: 'provider-query' | 'redis' = 'provider-query'
  ): Promise<Array<{ tabId: string; result: unknown }>> {
    return providerRunMarks(this.db, rowType);
  }

  /** The startup sweep of MongoDB's executing flags (`startupSweeps.ts`). */
  clearStaleExecutingFlags(): Promise<number> {
    return clearStaleExecutingFlags(this.db);
  }

  async purgeOldClosedTabs(cap: number): Promise<void> {
    const closedTabs = this.db
      .select({ id: schema.tabs.id })
      .from(schema.tabs)
      .where(isNotNull(schema.tabs.closedAt))
      .orderBy(desc(schema.tabs.closedAt))
      .all();
    if (closedTabs.length > cap) {
      const toDelete = closedTabs.slice(cap).map((t) => t.id);
      if (toDelete.length > 0) {
        await this.db.delete(schema.tabs).where(inArray(schema.tabs.id, toDelete)).run();
      }
    }
  }

  /** The open tabs of a profile, by type, with their panel (`profileTabs.ts`). */
  getOpenTabsByConnectionId(connectionId: string, types: readonly TabType[]) {
    return openTabsOfProfile(this.db, connectionId, types);
  }

  /** Delete a profile's tab rows of the given types, open or closed (`profileTabs.ts`). */
  deleteTabsByConnectionId(connectionId: string, types: readonly TabType[]): Promise<number> {
    return deleteTabsOfProfile(this.db, connectionId, types);
  }

  async getPanelTabs(panelId: string): Promise<Tab[]> {
    const tabRows = await this.db.query.tabs.findMany({
      where: and(eq(schema.tabs.panelId, panelId), isNull(schema.tabs.closedAt)),
      orderBy: (tabs, { asc }) => [asc(tabs.order)]
    });

    return tabRows.map((t) => rowToTab(t, panelId));
  }

  async getTab(tabId: string): Promise<Tab | null> {
    const tabRow = await this.db.query.tabs.findFirst({
      where: eq(schema.tabs.id, tabId),
      with: {
        result: true
      }
    });

    if (!tabRow) return null;

    return rowToTab(tabRow, tabRow.panelId || undefined);
  }

  /** One transaction, so a strip is never left half renumbered. */
  async reorderTabs(panelId: string, tabIds: string[]): Promise<void> {
    renumberTabs(this.db, panelId, tabIds);
  }

  /** Appends at the end of the target panel. */
  async moveTabToPanel(tabId: string, targetPanelId: string): Promise<void> {
    // Compute next order in target panel so the moved tab appears at the end
    const targetTabs = await this.db.query.tabs.findMany({
      where: eq(schema.tabs.panelId, targetPanelId),
      columns: { order: true }
    });
    const maxOrder = targetTabs.length > 0 ? Math.max(...targetTabs.map((t) => t.order)) : -1;

    await this.db
      .update(schema.tabs)
      .set({ panelId: targetPanelId, order: maxOrder + 1, updatedAt: new Date() })
      .where(eq(schema.tabs.id, tabId))
      .run();
  }

  /**
   * The whole tab move as one synchronous transaction, so a failure or another window cannot leave
   * `activePanelId` pointing at a panel without the tab.
   */
  async applyTabMove(input: {
    tabId: string;
    targetPanelId: string;
    /** The source panel, and what its active tab should become — omitted when unchanged. */
    sourcePanelId?: string;
    sourceActiveTabId?: string | null;
    /** Where the tab lands in the target order; omitted appends. */
    insertIndex?: number;
  }): Promise<void> {
    const targetTabs = await this.db.query.tabs.findMany({
      where: eq(schema.tabs.panelId, input.targetPanelId),
      columns: { id: true, order: true }
    });
    const maxOrder = targetTabs.length > 0 ? Math.max(...targetTabs.map((t) => t.order)) : -1;
    // The tab is filtered out because a move into the panel it already occupies is not this
    // method's job, but a renumber that counted it twice would still corrupt the order.
    const orderedIds = targetTabs
      .filter((t) => t.id !== input.tabId)
      .sort((a, b) => a.order - b.order)
      .map((t) => t.id);
    // Clamped, not trusted: the index is derived from where a pointer was on the client, and the
    // target panel can gain or lose tabs between the drag starting and the drop landing.
    const insertAt =
      input.insertIndex === undefined
        ? undefined
        : Math.max(0, Math.min(input.insertIndex, orderedIds.length));
    const now = new Date();

    this.db.transaction((tx) => {
      if (input.sourcePanelId !== undefined) {
        tx.update(schema.panels)
          .set({ activeTabId: input.sourceActiveTabId ?? null, updatedAt: now })
          .where(eq(schema.panels.id, input.sourcePanelId))
          .run();
      }
      tx.update(schema.panels)
        .set({ activeTabId: input.tabId, updatedAt: now })
        .where(eq(schema.panels.id, input.targetPanelId))
        .run();
      tx.update(schema.workspace)
        .set({ activePanelId: input.targetPanelId, updatedAt: now })
        .where(eq(schema.workspace.id, 1))
        .run();

      if (insertAt === undefined) {
        tx.update(schema.tabs)
          .set({ panelId: input.targetPanelId, order: maxOrder + 1, updatedAt: now })
          .where(eq(schema.tabs.id, input.tabId))
          .run();
        return;
      }

      // `order` is dense, so landing at an index renumbers the target strip in this transaction.
      const next = [...orderedIds];
      next.splice(insertAt, 0, input.tabId);
      for (let i = 0; i < next.length; i++) {
        const id = next[i]!;
        tx.update(schema.tabs)
          .set(
            id === input.tabId
              ? { panelId: input.targetPanelId, order: i, updatedAt: now }
              : { order: i, updatedAt: now }
          )
          .where(eq(schema.tabs.id, id))
          .run();
      }
    });
  }

  async detachTab(
    tabId: string,
    bounds: WindowBounds,
    sourceActive?: { panelId: string; activeTabId: string | null }
  ): Promise<string> {
    const windowId = crypto.randomUUID();
    detachTabRows(this.db, { tabId, windowId, bounds, ...(sourceActive ? { sourceActive } : {}) });
    return windowId;
  }

  /** Append to a panel and make it and the tab active, in one transaction. */
  async reattachTab(tabId: string, targetPanelId: string): Promise<void> {
    reattachTabRows(this.db, tabId, targetPanelId);
  }

  async closeDetachedWindow(windowId: string): Promise<void> {
    await this.db
      .delete(schema.detachedWindows)
      .where(eq(schema.detachedWindows.id, windowId))
      .run();
  }

  async updateWindowBounds(windowId: string, bounds: WindowBounds): Promise<void> {
    await this.db
      .update(schema.detachedWindows)
      .set({ bounds, updatedAt: new Date() })
      .where(eq(schema.detachedWindows.id, windowId))
      .run();
  }

  async setTabFavoriteId(tabId: string, favoriteId: string | null): Promise<void> {
    await this.db
      .update(schema.tabs)
      .set({ favoriteId, updatedAt: new Date() })
      .where(eq(schema.tabs.id, tabId))
      .run();
  }

  /**
   * Clear favorite links and return the tabs changed, read before the update: `favoriteId` is a
   * tab body field, so the renderer must know which bodies to refresh.
   */
  async clearFavoriteIdFromTabs(favoriteId: string): Promise<string[]> {
    const rows = await this.db
      .select({ id: schema.tabs.id })
      .from(schema.tabs)
      .where(eq(schema.tabs.favoriteId, favoriteId))
      .all();
    if (rows.length === 0) return [];
    await this.db
      .update(schema.tabs)
      .set({ favoriteId: null, updatedAt: new Date() })
      .where(eq(schema.tabs.favoriteId, favoriteId))
      .run();
    return rows.map((r) => r.id);
  }
}
