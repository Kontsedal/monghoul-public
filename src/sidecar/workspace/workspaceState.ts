import type { MainWindow, Panel, Workspace, WorkspaceShell } from '@shared/types';
import type { WorkspaceRepository } from './workspaceRepository';

const WORKSPACE_VERSION = 1;
const DEFAULT_PANEL_ID = 'default-panel';
const MAIN_WINDOW_ID = 'main';

const emptyDefaultPanel = (): Panel => ({
  id: DEFAULT_PANEL_ID,
  tabIds: [],
  activeTabId: undefined
});

const emptyMainWindow = (): MainWindow => ({
  id: MAIN_WINDOW_ID,
  type: 'main',
  layout: { type: 'panel', panelId: DEFAULT_PANEL_ID }
});

/**
 * The workspace structure with all tabs, **excluding query results** — those live in a separate
 * table (`tab_results`) and are fetched by `tab.get` when needed.
 *
 * Always reads from the database; there is no server-side cache. The client caches. A first run
 * has no row yet, which is not an error condition: the empty workspace is returned rather than
 * written, so the shape is decided by whatever first writes it.
 */
export async function readWorkspace(repository: WorkspaceRepository): Promise<Workspace> {
  try {
    return await repository.get();
  } catch (error) {
    const { logger } = await import('../platform/logger');
    logger.info(
      { error: error instanceof Error ? error.message : String(error) },
      'No workspace found in database, creating new one'
    );
    return {
      version: WORKSPACE_VERSION,
      windows: [emptyMainWindow()],
      panels: { [DEFAULT_PANEL_ID]: emptyDefaultPanel() },
      tabs: {},
      activePanelId: DEFAULT_PANEL_ID
    };
  }
}

/** As `readWorkspace`, but the shell only — panels and tab metadata, no tab bodies. */
export async function readWorkspaceShell(repository: WorkspaceRepository): Promise<WorkspaceShell> {
  try {
    return await repository.getShell();
  } catch (error) {
    const { logger } = await import('../platform/logger');
    logger.info(
      { error: error instanceof Error ? error.message : String(error) },
      'No workspace found in database, creating shell'
    );
    return {
      version: WORKSPACE_VERSION,
      windows: [emptyMainWindow()],
      panels: { [DEFAULT_PANEL_ID]: emptyDefaultPanel() },
      activePanelId: DEFAULT_PANEL_ID,
      tabMeta: {}
    };
  }
}

/**
 * The panel a new tab lands in when the caller names none. `DEFAULT_PANEL_ID` is a real row only in
 * a bootstrapped workspace, so it is a first guess, then the layout's panel (if its row exists),
 * then a new row, which makes this safe on an empty database. The repair writes the panel, a layout
 * naming it and `activePanelId` in one transaction (an unnamed panel is invisible); the caller's
 * write lock keeps two repairs apart.
 */
export async function getDefaultPanelId(repository: WorkspaceRepository): Promise<string> {
  const workspace = await readWorkspace(repository);
  if (workspace.panels[DEFAULT_PANEL_ID]) return DEFAULT_PANEL_ID;

  const mainWindow = workspace.windows.find((w) => w.type === 'main') as MainWindow | undefined;
  if (mainWindow?.layout.type === 'panel' && workspace.panels[mainWindow.layout.panelId]) {
    return mainWindow.layout.panelId;
  }

  const panelIds = Object.keys(workspace.panels);
  if (panelIds.length > 0) return panelIds[0]!;

  await repository.createPanelInLayout(
    DEFAULT_PANEL_ID,
    { type: 'panel', panelId: DEFAULT_PANEL_ID },
    { activate: true }
  );
  return DEFAULT_PANEL_ID;
}

/**
 * The panel a NEW tab should land in: the focused one.
 *
 * `getDefaultPanelId` above answers a different question — which panel IS the default — and every
 * creation path used it, so in a split layout a tab opened from the sidebar, the command palette,
 * a favorite or the log window landed in the original panel rather than the one the user was
 * looking at. `restoreTab` already read `activePanelId`; this is that rule for the other paths.
 *
 * Falls back to the default when `activePanelId` names a panel that is gone, which the removal
 * paths can leave behind.
 */
export async function getTargetPanelId(repository: WorkspaceRepository): Promise<string> {
  const workspace = await readWorkspace(repository);
  const active = workspace.activePanelId;
  if (active && workspace.panels[active]) return active;
  return getDefaultPanelId(repository);
}

/** The panel to activate when the active one is closing — one holding tabs, else any other. */
export function findOtherPanel(workspace: Workspace, excludePanelId: string): string | undefined {
  const panelIds = Object.keys(workspace.panels);
  return (
    panelIds.find((pid) => pid !== excludePanelId && workspace.panels[pid]!.tabIds.length > 0) ??
    panelIds.find((pid) => pid !== excludePanelId)
  );
}

/** The main window's layout root, which every panel operation needs before it can do anything. */
export async function getMainWindow(
  repository: WorkspaceRepository
): Promise<MainWindow | undefined> {
  const workspace = await readWorkspace(repository);
  return workspace.windows.find((w): w is MainWindow => w.type === 'main');
}
