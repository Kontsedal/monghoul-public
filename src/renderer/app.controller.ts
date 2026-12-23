/**
 * The root controller: the app-shell state, the app-wide reads and the app-level children. It is
 * built once after `initBridge` and never disposed, so its reads stay warm for the app's lifetime.
 */
import {
  type ControllerDef,
  type CtrlApi,
  createQuery,
  defineController
} from '@kontsedal/olas-core';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { snippetsQuery } from '@renderer/data/queries/snippets';
import { getUiStateQuery } from '@renderer/data/queries/uiState';
import { getShellQuery } from '@renderer/data/queries/workspace';
import { serverPushController } from '@renderer/data/serverPush/serverPush.controller';
import { themeReads } from '@renderer/data/themeReads';
import { uiReads } from '@renderer/data/uiReads';
import {
  cloneTab as cloneTabWrite,
  detachTab as detachTabWrite,
  removeTabOptimistically,
  removeTabsOptimistically
} from '@renderer/data/writes/tabs';
import { mcpActivityController } from '@renderer/features/aiActivity/mcpActivity.controller';
import { appMenuDrawerController } from '@renderer/features/appMenuDrawer/appMenuDrawer.controller';
import { commandPaletteController } from '@renderer/features/commandPalette/commandPalette.controller';
import { zoomController } from '@renderer/features/footer/components/zoom/zoom.controller';
import { footerController } from '@renderer/features/footer/footer.controller';
import { oidcSignInController } from '@renderer/features/oidcSignIn/oidcSignIn.controller';
import { serverHealthBannerController } from '@renderer/features/serverHealthBanner/serverHealthBanner.controller';
import { type SidebarApi, sidebarController } from '@renderer/features/sidebar/sidebar.controller';
import { themeEditorPanelController } from '@renderer/features/themeEditor/themeEditorPanel.controller';
import { attachOnce } from '@renderer/platform/attachOnce';
import { modalChild } from '@renderer/workspace/modals/modalChild';
import { lanesSaved, lanesSavedFor } from '@renderer/workspace/providers/leaveGuard';
import { providerCommandsController } from '@renderer/workspace/providers/providerCommands.controller';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import { shellLayout } from '@renderer/workspace/shellLayout';
import { getDefaultCodeFor } from '@renderer/workspace/snippetCode';
import { tabCollection } from '@renderer/workspace/tabCollection';
import { restoredWindowOptions } from '@shared/detachedWindow';
import type { DetachedWindow } from '@shared/types';

export const appController = defineController((ctx) => {
  /**
   * The persisted UI state. The Sidebar reads the same query; olas dedupes it to one fetch, and
   * this never-suspended subscription keeps it warm while the Sidebar is suspended.
   */
  const uiStateSub = createQuery(ctx, getUiStateQuery, { key: () => [] });

  const {
    sidebarVisible,
    toggle,
    show,
    hide,
    seedSidebarVisible,
    updateSidebarWidth,
    updateLayoutSizes
  } = shellLayout(ctx, { uiStateSub });

  const shellSub = createQuery(ctx, getShellQuery, { key: () => [] });

  /**
   * Owned here for the React-side readers that cannot `createQuery` it. olas dedupes every
   * subscriber to one fetch, and the root keeps the entry warm.
   */
  const connectionsSub = createQuery(ctx, profilesQuery, { key: () => [] });
  /** Every engine's profile summary: `profilesQuery` holds MongoDB's records only. */
  const summariesSub = createQuery(ctx, providerProfilesListQuery, { key: () => [] });

  /** Read at click time with `.peek()`, so `getDefaultCode` sets up no reactive dependency. */
  const snippetsSub = createQuery(ctx, snippetsQuery, { key: () => [] });
  const getDefaultCode = (collectionName: string): string =>
    getDefaultCodeFor(snippetsSub.data.peek(), collectionName);

  /**
   * The window's command owner: its save lanes outlive any tab. It is installed before the tab
   * collection, so a tab can save from its first turn.
   */
  const ensureProviderCommands = attachOnce(ctx, providerCommandsController);
  /** The tabs whose close waits for their save (`closeTab`). */
  const closing = new Set<string>();
  ctx.deps.commands.install(() => ensureProviderCommands());
  /** Owns every tab controller: built when a tab enters a panel, so a move keeps its state. */
  const tabs = tabCollection(ctx, { shellSub });

  let detachedRestored = false;
  /**
   * One-shot. The latch stops a second call (StrictMode) from opening a window twice, and it
   * flips only once the shell has loaded, so an early call can still fire later.
   */
  const restoreDetachedWindows = (): void => {
    if (detachedRestored) return;
    const structure = shellSub.data.peek();
    if (!structure) return;
    detachedRestored = true;

    const detached = structure.windows.filter((w): w is DetachedWindow => w.type === 'detached');
    if (detached.length === 0) return;

    void (async () => {
      const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
      for (const dw of detached) {
        const existing = await WebviewWindow.getByLabel(dw.id);
        if (existing) continue;
        new WebviewWindow(dw.id, restoredWindowOptions(dw.tabId, dw.bounds));
      }
    })();
  };

  /**
   * App-level features are persistent children built on first view mount, so they outlive the
   * view. They are lazy because several touch `deps.trpc` or arm timers at construction.
   */
  const ensureSidebar = attachOnce<SidebarApi>(ctx, sidebarController, (handle) => {
    // Apply the CURRENT visibility at construction; later flips go through the driver
    // below. The view only mounts while visible, so this is normally already active.
    if (!sidebarVisible.peek()) handle.suspend();
  });

  /**
   * A hidden sidebar is suspended: its poll stops, but its bus listeners stay, so
   * `query.refreshCollection` works while hidden. Does nothing until the sidebar is built.
   */
  ctx.effect(() => {
    const visible = sidebarVisible.value;
    const handle = ensureSidebar.handle();
    if (!handle) return;
    if (visible) handle.resume();
    else handle.suspend();
  });

  /**
   * Persistent because the `hasConnections` branch flip remounts the Footer, which would lose
   * the MCP unread dot and the task popover state.
   */
  const ensureFooter = attachOnce(ctx, footerController);

  const ensureCommandPalette = attachOnce(ctx, commandPaletteController);

  const ensureAppMenuDrawer = attachOnce(ctx, appMenuDrawerController);

  /** Mounted always; an unsaved draft dies with the panel's own reset-on-open. */
  const ensureThemeEditorPanel = attachOnce(ctx, themeEditorPanelController);

  /**
   * Mounted outside `App`, so it also exists in a detached window. Lazy: it arms a 10s probe
   * timer at construction.
   */
  const ensureServerHealthBanner = attachOnce(ctx, serverHealthBannerController);

  /** The sidecar's SSE stream, one per document. Lazy: it opens a subscription at construction. */
  const ensureServerPushOnly = attachOnce(ctx, serverPushController);
  /** The OIDC sign-in handler runs in the main window only, so the page opens once. */
  const ensureOidcSignIn = attachOnce(ctx, oidcSignInController);
  const ensureServerPush = () => {
    ensureOidcSignIn();
    return ensureServerPushOnly();
  };

  /**
   * Root-lifetime because the Approve and Reject mutation must outlive every surface that offers
   * them: a card, the drawer and a tab's review banner come and go mid-decision.
   */
  const ensureMcpActivity = attachOnce(ctx, mcpActivityController);

  /**
   * A root child because zoom is app-global and the keyboard path works with the footer control
   * hidden. Lazy: constructing it applies the stored zoom to the webview.
   */
  const ensureZoom = attachOnce(ctx, zoomController);

  const theme = themeReads(ctx);

  const ui = uiReads(ctx);

  /** `detachedController` owns the same child: the provider stack wraps either window. */
  const modal = modalChild(ctx);

  return {
    ready: true as const,

    events: ctx.deps.events,

    /** The window's Run action for React callers; controllers use `ctx.deps.commands.runs()`. */
    runs: (): RunSubmissions => ensureProviderCommands().runs,

    /** The tabs whose save failed, with the reason, for the tab strip's Not saved mark. */
    unsavedTabs: () => ensureProviderCommands().lanes.unsaved,

    /** The sidecar copies the stored tab, so the clone waits for the code to save. */
    async cloneTab(tabId: string): Promise<void> {
      if (!(await lanesSaved(ctx.deps, tabId, 'The tab was not cloned'))) return;
      await cloneTabWrite(ctx.deps.trpc, { id: tabId });
    },

    /** A failed save keeps the tab open with its text. Every close of the main window goes here. */
    async closeTab(tabId: string): Promise<void> {
      // A second close while the first waits for the save is the same close.
      if (closing.has(tabId)) return;
      closing.add(tabId);
      try {
        if (!(await lanesSaved(ctx.deps, tabId, 'The tab was not closed', 'Closing the tab')))
          return;
        // The lanes forget the tab only once the sidecar closed it: a refused close
        // keeps the tab open, and its lanes with it.
        if (await removeTabOptimistically(ctx.deps.trpc, { id: tabId })) {
          ctx.deps.commands.saveLanes().release(tabId);
          ctx.deps.commands.consoleLane().release(tabId);
        }
      } finally {
        closing.delete(tabId);
      }
    },

    /** Close several tabs; a tab whose text did not save stays open. */
    async closeTabs(tabIds: readonly string[]): Promise<void> {
      const leaving = await lanesSavedFor(ctx.deps, tabIds, (stayed) =>
        stayed === 1 ? 'A tab was not closed' : `${stayed} tabs were not closed`
      );
      if (leaving.length === 0) return;
      const closed = await removeTabsOptimistically(ctx.deps.trpc, leaving);
      for (const tabId of closed) {
        ctx.deps.commands.saveLanes().release(tabId);
        ctx.deps.commands.consoleLane().release(tabId);
      }
    },

    /** The new window reads the saved record, so a failed save keeps the tab here. */
    async detachTab(tabId: string): Promise<void> {
      if (
        !(await lanesSaved(
          ctx.deps,
          tabId,
          'The tab was not moved to a new window',
          'Moving the tab to a new window'
        ))
      )
        return;
      if (await detachTabWrite(ctx.deps.trpc, { tabId })) {
        ctx.deps.commands.saveLanes().release(tabId);
        ctx.deps.commands.consoleLane().release(tabId);
      }
    },

    /** Test-only: no production code calls it. Returns olas's `ctx.attach` handle. */
    attachFeature<Props, Api>(def: ControllerDef<Props, Api>, props: Props) {
      return ctx.attach(def, props);
    },

    sidebarVisible,
    toggle,
    show,
    hide,
    /** Exposed so tests can drive the latch; a second seed is ignored. Does not persist. */
    seedSidebarVisible,
    updateSidebarWidth,
    updateLayoutSizes,
    shell: shellSub.data,
    isShellLoading: shellSub.isLoading,
    uiState: uiStateSub.data,
    isUiStateLoading: uiStateSub.isLoading,
    /**
     * `refetchConnections` resolves once fresh data has landed; a later refetch that supersedes it
     * resolves with the newer fetch's outcome.
     */
    connections: connectionsSub.data,
    profileSummaries: summariesSub.data,
    isConnectionsLoading: connectionsSub.isLoading,
    /**
     * A failed re-read is swallowed: a caller awaits this after its own write, and a failed
     * follow-up read must not report a write that worked. The stale list stays up until the next
     * invalidation.
     */
    refetchConnections: (): Promise<void> =>
      connectionsSub.refetch().then(
        () => undefined,
        () => undefined
      ),
    /** The view attaches to members by identity through `useTabMember(tabId)`. */
    tabs,
    restoreDetachedWindows,
    getDefaultCode,

    ensureSidebar,
    /** Non-constructing, so a refresh does not build the sidebar. */
    get sidebar(): SidebarApi | null {
      return ensureSidebar.peek();
    },
    ensureFooter,
    ensureCommandPalette,
    ensureAppMenuDrawer,
    ensureThemeEditorPanel,
    ensureServerHealthBanner,
    ensureServerPush,
    ensureMcpActivity,
    ensureZoom,

    theme,

    ui,

    /** `detachedController` exposes the same `theme`, `ui` and `modal` for the shared providers. */
    modal
  };
});

export type AppApi = CtrlApi<typeof appController>;

/** One tab member's api, or `null` from `useTabMember` when the key is not in the collection. */
export type { TabMemberApi } from '@renderer/workspace/tabMemberFactory';
