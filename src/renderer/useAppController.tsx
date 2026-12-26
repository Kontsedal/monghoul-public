/**
 * The App bridge (`useAppController`, named for the contract it returns). It keeps what cannot live
 * in a controller (React hooks, the modal host, the tips, the platform hooks) and assembles the
 * `AppController` contract from the root's api; the shell state lives in `app.controller.ts`.
 *
 * No memo on purpose: a fresh object every render, so `AppView`'s `memo()` always sees live values;
 * a `useMemo` would invite staleness across about 15 fields. Nothing is pushed into the root: its
 * reads come back off `app`, and the keyboard Run is `app.runs()`.
 */

import { useRoot, useValue } from '@kontsedal/olas-react';
import type { AppApi } from '@renderer/app.controller';
import { useToast } from '@renderer/components/toast';
import { hasListedProfile } from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { makeRefreshCollectionHandler } from '@renderer/data/refreshCollection';
import {
  activateTabOptimistically,
  openDatabaseMapTab,
  restoreTab
} from '@renderer/data/writes/tabs';
// The MODULE, not the barrel. `app.view.tsx` `lazy()`-imports `@renderer/features/commandPalette`, and
// importing the toggle hook through that same barrel here would make the lazy boundary a
// formality: the view, the bridge and `cmdk` would come along statically.
import { useCommandPalette } from '@renderer/features/commandPalette/useCommandPalette';
import { useZoom } from '@renderer/features/footer/components/zoom/useZoom';
import { useTip } from '@renderer/features/tips';
import { useAutoUpdater, usePostUpdateChangelog } from '@renderer/hooks/useAutoUpdater';
import { useFlushOnClose } from '@renderer/hooks/useFlushOnClose';
import { useGlobalCommands } from '@renderer/hooks/useGlobalCommands';
import { usePlatformInsets } from '@renderer/hooks/usePlatformInsets';
import { useSyncDateDisplayFormat } from '@renderer/hooks/useSyncDateDisplayFormat';
import { useWindowBounds } from '@renderer/hooks/useWindowBounds';
import { trpcClient } from '@renderer/platform/client';
import type { ReleaseNote } from '@renderer/platform/releaseNotes';
import type { LogsPresetFilter } from '@renderer/workspace/modals/modalProps';
import { useModals } from '@renderer/workspace/modals/modalSystem';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { PanelImperativeHandle } from 'react-resizable-panels';
import type { AppController } from './app.view.types';

/** Stable empty `tabMeta` so a still-loading shell never churns the view's memo. */
const EMPTY_TAB_META: Record<string, never> = {};

export function useAppController(): AppController {
  // The root controller api (app-shell UI state + the owned workspace structure).
  const app = useRoot<AppApi>();

  // The workspace structure is olas-owned and read off the root. The layout cascade reads
  // `shell.panels` / `shell.tabMeta` / `shell.activePanelId`; per-tab bodies reach their
  // controllers via `tabGetQuery`.
  const shell = useValue(app.shell);
  const isShellLoading = useValue(app.isShellLoading);
  // `profilesQuery`, read off the root: MongoDB's records only. What it feeds here is
  // React-only: the first-connection tip.
  const connections = useValue(app.connections);
  // Every engine's profile summaries, read off the root: the `hasConnections` layout gate.
  const profileSummaries = useValue(app.profileSummaries);
  const isConnectionsLoading = useValue(app.isConnectionsLoading);
  // `uiState.get`, read off the root. These feed React-only concerns — `useWindowBounds`,
  // `sidebarWidth`, the `PanelGroup` re-mount key — so they stay in the bridge; the
  // `sidebarVisible` seed lives in the root.
  const uiState = useValue(app.uiState);
  const isUiStateLoading = useValue(app.isUiStateLoading);
  useSyncDateDisplayFormat();
  const showFirstConnectionTip = useTip('first-connection');
  const showZoomHint = useTip('zoom-hint');
  // Both tips are FIRE-ONCE, and the dep lists say when: the count reaching one, and mount.
  // The count is MongoDB's records, not every engine's: the tip's text names collections, so it
  // waits for the first MongoDB connection.
  // `useTip` returns a fresh dispatcher each render, so tracking it would re-dispatch on any
  // render of the provider — the tip's own gates would swallow most of them, which is a
  // correctness argument resting on someone else's idempotence rather than on this call site.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above.
  useEffect(() => {
    if (connections?.length === 1) showFirstConnectionTip();
  }, [connections?.length]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above — this one is mount-only.
  useEffect(() => {
    showZoomHint();
  }, []);
  /**
   * The four tab-lifecycle writes. Their effects — the optimistic structure patches, the shell +
   * closed-tabs invalidations and the toasts — live once in
   * `data/writes/tabs.ts` and are shared with the tab strip. Wrapped here so the identities stay
   * stable across renders.
   *
   * Each is fire-and-forget: none of these functions rejects, so there is nothing to catch.
   */
  // The close waits for the tab's text to save.
  const onCloseTab = useCallback(
    (tabId: string) => {
      void app.closeTab(tabId);
    },
    [app]
  );
  // The clone waits for the tab's code to save.
  const onCloneTab = useCallback(
    (tabId: string) => {
      void app.cloneTab(tabId);
    },
    [app]
  );
  const onRestoreTab = useCallback((panelId?: string) => {
    void restoreTab(trpcClient, { panelId });
  }, []);
  const onActivateTab = useCallback((tabId: string) => {
    void activateTabOptimistically(trpcClient, { id: tabId });
  }, []);

  const toast = useToast();

  // Silent background update check
  const { updateInfo, installUpdate } = useAutoUpdater();

  /**
   * Open the changelog tab after an update. Deliberately **silent**: a raw vanilla call rather
   * than `data/writes/tabs.ts`'s `addMarkdownTab`, which would report a failure with a toast.
   */
  const handleChangelog = useCallback(
    async (note: ReleaseNote): Promise<void> => {
      try {
        await trpcClient.tab.addMarkdown.mutate(note);
      } catch (error: unknown) {
        // This is the only place the release notes are offered, so a failure is reported. It
        // also rethrows: the version is then not recorded, and the next launch tries again.
        const detail = error instanceof Error ? error.message : 'Unknown error';
        toast.error('Could not open the release notes', { detail: detail });
        throw error;
      }
    },
    [toast]
  );
  usePostUpdateChangelog(handleChangelog);

  // Lets the view control the sidebar panel's size programmatically (view contract).
  const sidebarPanelRef = useRef<PanelImperativeHandle>(null);

  const isSidebarVisible = useValue(app.sidebarVisible);

  // The persisted sidebar width, needed by the hotkey handler.
  const sidebarWidth = uiState?.sidebarWidth ?? 20;

  // A connection of any engine is saved: `app.view` shows the sidebar layout, not the
  // get-started panel. `connections` holds MongoDB's records only, so it reads the summaries.
  const hasConnections = hasListedProfile(profileSummaries);

  const { open: commandPaletteOpen, setOpen: setCommandPaletteOpen } = useCommandPalette();
  const { needsTrafficLightInset } = usePlatformInsets();

  // The sidecar's SSE stream is a root child (`data/serverPush/serverPush.controller.ts`), not a hook.
  // Attaching in an effect keeps the subscription's start point where a React listener's own
  // effect had it; `ensureServerPush` is idempotent, and the controller lives for the root's life
  // rather than this component's.
  useEffect(() => {
    app.ensureServerPush();
  }, [app]);

  const { closeAllModals, openModal } = useModals();

  const openAddConnectionModal = useCallback(() => {
    openModal('add-connection', { mode: 'add' });
  }, [openModal]);

  const openLogsWindow = useCallback(
    (initialFilter: LogsPresetFilter) => openModal('logs', { initialFilter }),
    [openModal]
  );

  // Persist and restore main window bounds (size, position, maximized). The gate is "not loading
  // and data present": a preference read that errored would leave `data` undefined after retry:1.
  useWindowBounds(uiState?.mainWindowBounds, !isUiStateLoading && uiState !== undefined);

  // Land the debounced preference writes before the webview dies. Closing a window is not an
  // unmount, so nothing else would.
  useFlushOnClose();

  // Re-open detached windows from the previous session — a one-shot command in the root, fired
  // once the owned structure has loaded. Its own `let` latch dedupes repeats.
  useEffect(() => {
    if (shell) app.restoreDetachedWindows();
  }, [app, shell]);

  // UI zoom (Ctrl+/-, Ctrl+0)
  useZoom();

  // The keyboard Run goes through the window's Run action: it waits
  // for the tab's code to save, asks the write confirm and keys the run by its operation ID, as
  // the toolbar's Run does. It does nothing for a tab with no connection or database.
  const onExecuteQuery = useCallback(
    (tabId: string) => {
      void app.runs().execute(tabId);
    },
    [app]
  );
  // Stop and a PostgreSQL draft's Explain, the same action.
  const onStopQuery = useCallback((tabId: string) => app.runs().stop(tabId), [app]);
  const onExplainQuery = useCallback(
    (tabId: string) => {
      // Explain starts no second run while one is on.
      if (app.runs().running.peek().has(tabId)) return;
      void app.runs().execute(tabId, { explain: true });
    },
    [app]
  );
  // Run script of a SQL draft: no second run while one is on, as Explain.
  const onRunScript = useCallback(
    (tabId: string) => {
      if (app.runs().running.peek().has(tabId)) return;
      void app.runs().execute(tabId, { script: true });
    },
    [app]
  );

  // `query.refreshCollection` dispatches from the always-mounted App bridge, so it fires while
  // the sidebar is hidden. The handler reads the persistent sidebar child and the active tab's
  // warm `tab.get` body off the root (`data/refreshCollection.ts`); as a `useCommand` in the
  // sidebar bridge it would be dead whenever the sidebar is hidden.
  const onRefreshCollection = useMemo(() => makeRefreshCollectionHandler(app, trpcClient), [app]);

  // `databaseMap.open`, from the palette or its chord: the map of the active tab's database. A tab
  // with no database says so, rather than the command doing nothing.
  const onOpenDatabaseMap = useCallback(async () => {
    const panel = shell?.activePanelId ? shell.panels[shell.activePanelId] : undefined;
    const tab = panel?.activeTabId
      ? await bindFor(trpcClient, tabGetQuery).prefetch(panel.activeTabId)
      : undefined;
    // A SQL draft's map is its database's.
    const target =
      tab?.type === 'provider-query'
        ? { connectionId: tab.connectionId, dbName: tab.request.database }
        : tab &&
            (tab.type === 'query' || tab.type === 'database-map') &&
            tab.connectionId &&
            tab.dbName
          ? { connectionId: tab.connectionId, dbName: tab.dbName }
          : null;
    if (!target) {
      toast.info(
        'The Database Map opens for a database. Open a query tab on one first, or right-click a database.'
      );
      return;
    }
    await openDatabaseMapTab(trpcClient, { ...target, title: `Map: ${target.dbName}` }).catch(
      () => {}
    );
  }, [shell, toast]);

  // Keyboard shortcuts — supply global command handlers to the central dispatcher. Sidebar
  // visibility is not threaded through here: the `sidebar.toggle` command emits
  // `events.sidebarToggle`, which the root controller handles.
  useGlobalCommands({
    shell: shell ?? null,
    onCloseTab,
    onCloneTab,
    onRestoreTab,
    onExecuteQuery,
    onStopQuery,
    onExplainQuery,
    onRunScript,
    onActivateTab,
    closeAllModals,
    openAddConnectionModal,
    onRefreshCollection,
    onOpenDatabaseMap,
    // The log commands: the Operation Logs window with a closed filter, and nothing else.
    onOpenLogs: openLogsWindow
  });

  const handleLayoutSizesChange = useCallback(
    (panelIds: string[], sizes: number[]) => {
      app.updateLayoutSizes(panelIds, sizes);
    },
    [app]
  );

  const handleSidebarLayoutChange = useCallback(
    (layout: { [panelId: string]: number }) => {
      app.updateSidebarWidth(layout);
    },
    [app]
  );

  // The main window's layout, plus the structure the view threads to `WorkspaceLayout`.
  const mainWindow = shell?.windows.find((w) => w.type === 'main');
  const layout = mainWindow?.type === 'main' ? mainWindow.layout : null;
  const panels = shell?.panels ?? null;
  const tabMeta = shell?.tabMeta ?? EMPTY_TAB_META;

  const isLoading = isShellLoading || isConnectionsLoading || isUiStateLoading;

  // Use a stable key to re-mount PanelGroup when data loads
  const uiStateLoaded = !isUiStateLoading && uiState !== undefined;

  const onCommandPaletteClose = useCallback(() => {
    setCommandPaletteOpen(false);
  }, [setCommandPaletteOpen]);

  return {
    isLoading,
    uiStateLoaded,
    isSidebarVisible,
    sidebarWidth,
    hasConnections,
    onSidebarLayoutChange: isSidebarVisible ? handleSidebarLayoutChange : undefined,
    sidebarPanelRef,
    layout,
    panels,
    tabMeta,
    onLayoutSizesChange: handleLayoutSizesChange,
    activePanelId: shell?.activePanelId,
    commandPaletteOpen,
    onCommandPaletteClose,
    updateInfo: updateInfo
      ? {
          version: updateInfo.version,
          manual: updateInfo.manual,
          installing: updateInfo.installing,
          error: updateInfo.error
        }
      : null,
    onInstallUpdate: installUpdate,
    needsTrafficLightInset
  };
}
