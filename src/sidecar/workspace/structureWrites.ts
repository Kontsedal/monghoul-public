/**
 * The multi-statement structural writes of the workspace, each in one SQLite transaction.
 * `WorkspaceRepository` calls them.
 *
 * Each callback is synchronous because `bun-sqlite` statements are synchronous, so nothing inside
 * a transaction can yield to another writer. A failure in a statement rolls back all the
 * statements before it. The order of the writes against other writers comes from the workspace
 * write lock (`workspaceWrites.ts`), which the model takes.
 */
import type { LayoutNode, WindowBounds } from '@shared/types';
import { and, eq, isNull } from 'drizzle-orm';
import type { DrizzleDB, DrizzleTransaction } from '../platform/storage/database';
import * as schema from '../platform/storage/schema';

/** Thrown when a panel delete finds open tabs in the panel. The delete writes nothing. */
export class PanelNotEmptyError extends Error {
  constructor(panelId: string, count: number) {
    super(`Panel ${panelId} still holds ${count} open tab(s)`);
    this.name = 'PanelNotEmptyError';
  }
}

/** The highest `order` in a panel, or -1 for a panel with no tab rows. */
function maxOrderIn(tx: DrizzleTransaction, panelId: string): number {
  const rows = tx
    .select({ order: schema.tabs.order })
    .from(schema.tabs)
    .where(eq(schema.tabs.panelId, panelId))
    .all();
  return rows.length > 0 ? Math.max(...rows.map((r) => r.order)) : -1;
}

function setActivePanel(tx: DrizzleTransaction, panelId: string | null, now: Date): void {
  tx.update(schema.workspace)
    .set({ activePanelId: panelId, updatedAt: now })
    .where(eq(schema.workspace.id, 1))
    .run();
}

function setPanelActiveTab(
  tx: DrizzleTransaction,
  panelId: string,
  activeTabId: string | null,
  now: Date
): void {
  tx.update(schema.panels)
    .set({ activeTabId, updatedAt: now })
    .where(eq(schema.panels.id, panelId))
    .run();
}

/** The two statements of a tab close: the row closes and leaves its panel, and its result goes. */
export function softDeleteTabRows(tx: DrizzleTransaction, tabId: string, now: Date): void {
  tx.update(schema.tabs)
    .set({ closedAt: now, panelId: null, updatedAt: now })
    .where(eq(schema.tabs.id, tabId))
    .run();
  tx.delete(schema.tabResults).where(eq(schema.tabResults.tabId, tabId)).run();
}

/**
 * A tab reopens: its row goes back to a panel. A provider tab comes back with no executing mark,
 * because the run of a closed tab has no tab to report to and its mark would show a run that never
 * ends.
 */
export function restoreTabRow(
  tx: DrizzleTransaction,
  tabId: string,
  panelId: string,
  order: number,
  now: Date
): void {
  const row = tx
    .select({ type: schema.tabs.type, data: schema.tabs.data })
    .from(schema.tabs)
    .where(eq(schema.tabs.id, tabId))
    .get();
  const data = row?.type === 'provider-query' ? withoutMark(row.data) : undefined;
  tx.update(schema.tabs)
    .set({
      closedAt: null,
      panelId,
      order,
      lastActiveAt: now,
      updatedAt: now,
      ...(data ? { data } : {})
    })
    .where(eq(schema.tabs.id, tabId))
    .run();
}

/** A provider tab's data with no executing mark, or `undefined` when it has none to drop. */
function withoutMark(data: unknown): Record<string, unknown> | undefined {
  if (data === null || typeof data !== 'object' || !('execution' in data)) return undefined;
  const { execution: _mark, ...rest } = data as Record<string, unknown>;
  return rest;
}

/**
 * Delete a panel row. The panel must hold no open tab: the `tabs.panel_id` foreign key is
 * `ON DELETE SET NULL`, so a delete with an open tab in the panel puts that tab in no panel and
 * no window, where nobody can see it. Such a delete is refused with `PanelNotEmptyError` and
 * writes nothing. The callers move the tabs out first, or delete only an empty panel.
 *
 * In the same transaction: the layout without the panel, and `activePanelId` set to
 * `activeFallback` when it names the panel.
 */
export function deletePanelRow(
  db: DrizzleDB,
  panelId: string,
  changes: { layout?: LayoutNode; activeFallback?: string | null }
): void {
  const now = new Date();
  db.transaction((tx) => {
    const open = tx
      .select({ id: schema.tabs.id })
      .from(schema.tabs)
      .where(and(eq(schema.tabs.panelId, panelId), isNull(schema.tabs.closedAt)))
      .all();
    if (open.length > 0) throw new PanelNotEmptyError(panelId, open.length);

    if (changes.layout !== undefined) {
      tx.update(schema.workspace)
        .set({ layout: changes.layout, updatedAt: now })
        .where(eq(schema.workspace.id, 1))
        .run();
    }
    tx.update(schema.workspace)
      .set({ activePanelId: changes.activeFallback ?? null, updatedAt: now })
      .where(and(eq(schema.workspace.id, 1), eq(schema.workspace.activePanelId, panelId)))
      .run();
    tx.delete(schema.panels).where(eq(schema.panels.id, panelId)).run();
  });
}

/**
 * Create a panel row and write the layout that names it, in one transaction, so a panel row
 * never exists outside the layout. With `activate`, the panel also becomes `activePanelId`.
 */
export function insertPanelInLayout(
  db: DrizzleDB,
  panelId: string,
  layout: LayoutNode,
  options: { activate?: boolean } = {}
): void {
  const now = new Date();
  db.transaction((tx) => {
    tx.insert(schema.panels).values({ id: panelId, createdAt: now, updatedAt: now }).run();
    tx.update(schema.workspace)
      .set({ layout, updatedAt: now })
      .where(eq(schema.workspace.id, 1))
      .run();
    if (options.activate) setActivePanel(tx, panelId, now);
  });
}

/** Write `order` 0..n-1 to the named tabs of a panel, as one transaction. */
export function renumberTabs(db: DrizzleDB, panelId: string, tabIds: string[]): void {
  const now = new Date();
  db.transaction((tx) => {
    for (let i = 0; i < tabIds.length; i++) {
      tx.update(schema.tabs)
        .set({ order: i, updatedAt: now })
        .where(and(eq(schema.tabs.panelId, panelId), eq(schema.tabs.id, tabIds[i]!)))
        .run();
    }
  });
}

/**
 * Detach a tab into a new window row: the tab leaves its panel, the window row is inserted, and
 * the source panel's active tab changes when `sourceActive` says so. One transaction, so a failure part way cannot leave the
 * tab in no panel and no window.
 */
export function detachTabRows(
  db: DrizzleDB,
  input: {
    tabId: string;
    windowId: string;
    bounds: WindowBounds;
    sourceActive?: { panelId: string; activeTabId: string | null };
  }
): void {
  const now = new Date();
  db.transaction((tx) => {
    if (input.sourceActive) {
      setPanelActiveTab(tx, input.sourceActive.panelId, input.sourceActive.activeTabId, now);
    }
    tx.update(schema.tabs)
      .set({ panelId: null, updatedAt: now })
      .where(eq(schema.tabs.id, input.tabId))
      .run();
    tx.insert(schema.detachedWindows)
      .values({
        id: input.windowId,
        tabId: input.tabId,
        bounds: input.bounds,
        createdAt: now,
        updatedAt: now
      })
      .run();
  });
}

/**
 * Put a detached tab back at the end of a panel, as one transaction: the window row goes, the tab
 * joins the panel, and the panel and the workspace make it the active one. The caller checks that
 * the panel exists before it calls. A missing panel still fails on the tab's foreign key here, and
 * the transaction then writes nothing.
 */
export function reattachTabRows(db: DrizzleDB, tabId: string, panelId: string): void {
  const now = new Date();
  db.transaction((tx) => {
    tx.delete(schema.detachedWindows).where(eq(schema.detachedWindows.tabId, tabId)).run();
    const order = maxOrderIn(tx, panelId) + 1;
    tx.update(schema.tabs)
      .set({ panelId, order, updatedAt: now })
      .where(eq(schema.tabs.id, tabId))
      .run();
    setPanelActiveTab(tx, panelId, tabId, now);
    setActivePanel(tx, panelId, now);
  });
}

/** Close a detached tab: its window row goes and the tab closes, in one transaction. */
export function closeDetachedTabRows(db: DrizzleDB, tabId: string): void {
  const now = new Date();
  db.transaction((tx) => {
    tx.delete(schema.detachedWindows).where(eq(schema.detachedWindows.tabId, tabId)).run();
    softDeleteTabRows(tx, tabId, now);
  });
}
