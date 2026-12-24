import { isKnownTabPayload } from '@shared/providers/mongodb/mongoTabPayload';
import { TAB_TYPES } from '@shared/tabTypes';
import type { DetachedWindow, Panel, Tab, TabMeta, Workspace, WorkspaceShell } from '@shared/types';
import type { DrizzleDB } from '../platform/storage/database';
import { decodeLayout, decodeWindowBounds, rowToTab } from './workspaceRowMapping';

/**
 * Reassembling the whole workspace out of its four tables, in the two shapes the client asks for:
 * `readWorkspace` wants the tabs, `readWorkspaceShell` wants only enough metadata to paint the
 * panels and tab strips before any tab body has loaded.
 *
 * They are two functions rather than one with a flag because the queries genuinely differ — the
 * shell never touches `tab_results` — and that difference is the entire point of having a shell.
 */
export async function assembleWorkspace(db: DrizzleDB): Promise<Workspace> {
  const workspaceRow = await db.query.workspace.findFirst();

  if (!workspaceRow) {
    throw new Error('Workspace not found');
  }

  // Direct relation, no join table.
  const panelsRows = await db.query.panels.findMany({
    with: {
      tabs: {
        where: (tabs, { isNull }) => isNull(tabs.closedAt),
        orderBy: (tabs, { asc }) => [asc(tabs.order)]
      }
    }
  });

  const detachedWindowsRows = await db.query.detachedWindows.findMany({
    with: {
      tab: true
    }
  });

  const panels: Record<string, Panel> = {};
  const tabs: Record<string, Tab> = {};

  for (const panelRow of panelsRows) {
    const tabIds = panelRow.tabs.map((t) => t.id);

    panels[panelRow.id] = {
      id: panelRow.id,
      name: panelRow.name || undefined,
      tabIds,
      activeTabId: panelRow.activeTabId || undefined
    };

    // Add tabs to tabs map (without results — those are fetched separately)
    for (const t of panelRow.tabs) {
      tabs[t.id] = rowToTab(t, panelRow.id);
    }
  }

  const windows: DetachedWindow[] = detachedWindowsRows.map((dw) => {
    tabs[dw.tab.id] = rowToTab(dw.tab);

    return {
      id: dw.id,
      type: 'detached',
      tabId: dw.tabId,
      bounds: decodeWindowBounds(dw.id, dw.bounds)
    };
  });

  return {
    version: 1,
    windows: [
      {
        id: 'main',
        type: 'main',
        layout: decodeLayout(workspaceRow.layout)
      },
      ...windows
    ],
    panels,
    tabs,
    activePanelId: workspaceRow.activePanelId || undefined
  };
}

/** Structure only, no tab data — for lazy loading. */
export async function assembleWorkspaceShell(db: DrizzleDB): Promise<WorkspaceShell> {
  const workspaceRow = await db.query.workspace.findFirst();

  if (!workspaceRow) {
    throw new Error('Workspace not found');
  }

  // The tab strip renders title + color and the tab-collection factory keys on type, so the
  // shell must carry those identity fields. `data` is projected only to read `connectionId`
  // out of the JSON blob; the heavy fields (code/result/…) stay out of the shell.
  const panelsRows = await db.query.panels.findMany({
    with: {
      tabs: {
        columns: { id: true, order: true, type: true, title: true, data: true },
        where: (tabs, { isNull }) => isNull(tabs.closedAt),
        orderBy: (tabs, { asc }) => [asc(tabs.order)]
      }
    }
  });

  const detachedWindowsRows = await db.query.detachedWindows.findMany();

  // Build panels map + per-tab identity metadata (tabMeta).
  const panels: Record<string, Panel> = {};
  const tabMeta: Record<string, TabMeta> = {};

  for (const panelRow of panelsRows) {
    panels[panelRow.id] = {
      id: panelRow.id,
      name: panelRow.name || undefined,
      tabIds: panelRow.tabs.map((t) => t.id),
      activeTabId: panelRow.activeTabId || undefined
    };

    for (const t of panelRow.tabs) {
      const data = (t.data as Record<string, unknown> | null) || {};
      // The body's rules: a query row of a newer version names no
      // connection, and a kind this build does not know is a JSON viewer.
      const unavailable = t.type === 'query' && !isKnownTabPayload(t.data);
      const connectionId =
        !unavailable && typeof data['connectionId'] === 'string'
          ? (data['connectionId'] as string)
          : undefined;
      // Guarded like `connectionId` beside it: this projection reads the raw blob rather than
      // going through `tabRowDecoder`, so anything it does not check is whatever was stored.
      const origin = data['origin'] === 'mcp' ? 'mcp' : undefined;
      const type = (TAB_TYPES as readonly string[]).includes(t.type) ? t.type : 'json-viewer';
      tabMeta[t.id] = { type: type as TabMeta['type'], title: t.title, connectionId, origin };
    }
  }

  const windows: DetachedWindow[] = detachedWindowsRows.map((dw) => ({
    id: dw.id,
    type: 'detached',
    tabId: dw.tabId,
    bounds: decodeWindowBounds(dw.id, dw.bounds)
  }));

  return {
    version: 1,
    windows: [
      {
        id: 'main',
        type: 'main',
        layout: decodeLayout(workspaceRow.layout)
      },
      ...windows
    ],
    panels,
    activePanelId: workspaceRow.activePanelId || undefined,
    tabMeta
  };
}

/**
 * Load multiple tabs by ID (for lazy loading after `getShell`).
 *
 * `TabWithoutResult`, because this does NOT load the result relation — same as `get()` above,
 * and unlike `getTabById`. No type error could catch a wrong claim here: an object missing an
 * optional property is assignable to a type that declares it.
 */
