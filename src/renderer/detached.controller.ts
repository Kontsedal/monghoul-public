/**
 * The root of a detached window showing one tab, not `appController`, which would build every tab.
 * A one-member tab collection keeps `useTabMember` working. It exposes `shell`, `tabs` and
 * `events` under `appController`'s names, so the `useRoot<AppApi>()` cast holds for them.
 */
import { type CtrlApi, computed, createQuery, defineController } from '@kontsedal/olas-core';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { getShellQuery } from '@renderer/data/queries/workspace';
import { serverPushController } from '@renderer/data/serverPush/serverPush.controller';
import { themeReads } from '@renderer/data/themeReads';
import { uiReads } from '@renderer/data/uiReads';
import { reattachTab } from '@renderer/data/writes/tabs';
import { mcpActivityController } from '@renderer/features/aiActivity/mcpActivity.controller';
import { commandPaletteController } from '@renderer/features/commandPalette/commandPalette.controller';
import { zoomController } from '@renderer/features/footer/components/zoom/zoom.controller';
import { serverHealthBannerController } from '@renderer/features/serverHealthBanner/serverHealthBanner.controller';
import { attachOnce } from '@renderer/platform/attachOnce';
import { modalChild } from '@renderer/workspace/modals/modalChild';
import { lanesSaved } from '@renderer/workspace/providers/leaveGuard';
import { providerCommandsController } from '@renderer/workspace/providers/providerCommands.controller';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import { type TabCollectionItem, tabMemberFactory } from '@renderer/workspace/tabMemberFactory';

/** Stable empty source so a still-loading record never churns the collection. */
const EMPTY_ITEMS: readonly TabCollectionItem[] = [];

export const detachedController = defineController((ctx) => {
  const tabId = ctx.deps.detachedTabId;
  if (!tabId) {
    // Only ever constructed by `createDetachedRoot`, which sets this from the hash.
    // Throw rather than limp on, so a wiring mistake is loud, not a blank window.
    throw new Error('detachedController: deps.detachedTabId is required');
  }

  // The owned tab's record — always subscribed (the detached tab is always shown), so
  // its type is known as soon as it loads and the collection can build its one member.
  const record = createQuery(ctx, tabGetQuery, { key: (): [string] => [tabId] });

  // The workspace structure — subscribed ONLY for this window's sidecar id. Lighter
  // than the full `workspace.get`, which carries the tab bodies.
  const shell = createQuery(ctx, getShellQuery, { key: () => [] });

  // Single-item source, keyed off the loaded record's type (a detached tab carries no
  // `tabMeta`, so the type comes from the record, not the shell).
  const items = computed<readonly TabCollectionItem[]>(() => {
    const r = record.data.value;
    return r ? [{ id: tabId, type: r.type }] : EMPTY_ITEMS;
  });

  // The window's command owner, filled before its one tab is built.
  const ensureProviderCommands = attachOnce(ctx, providerCommandsController);
  ctx.deps.commands.install(() => ensureProviderCommands());
  // The one member — always active, never suspended (no driver). `useTabMember`
  // attaches the toolbar and the tab view to it exactly as under the main root.
  const tabs = ctx.collection({
    source: items,
    keyOf: (item: TabCollectionItem) => item.id,
    factory: (item: TabCollectionItem) => tabMemberFactory(item, true)
  });

  // The three theme read subscriptions — a detached window renders Monaco and CSS variables too,
  // so the shared `ThemeProvider` reads `useRoot().theme` here exactly as under the main root.
  const theme = themeReads(ctx);

  // The olas-owned `uiState` reads. The detached window mounts the same provider stack
  // (`FeatureVisibilityProvider` et al.), so it needs these subscriptions under this root too.
  const ui = uiReads(ctx);

  // For the titlebar's connection name and colour, which the view cannot query itself.
  const connectionsSub = createQuery(ctx, profilesQuery, { key: () => [] });
  // The summaries name every profile, one that needs its password too: a PostgreSQL tab's title
  // reads them.
  const summariesSub = createQuery(ctx, providerProfilesListQuery, { key: () => [] });

  /** Every window mounts the health banner with its own probe loop. Lazy: it arms a 10s timer. */
  const ensureServerHealthBanner = attachOnce(ctx, serverHealthBannerController);

  /** Its own webview and cache, so its own stream. */
  const ensureServerPush = attachOnce(ctx, serverPushController);

  /** A detached query tab can carry the review banner, so Approve & Run works here too. */
  const ensureMcpActivity = attachOnce(ctx, mcpActivityController);

  /**
   * Zoom follows other windows through `useZoom`'s storage listener. Lazy: it applies at
   * construction.
   */
  const ensureZoom = attachOnce(ctx, zoomController);
  // This window's own palette, built on the first Ctrl+K.
  const ensureCommandPalette = attachOnce(ctx, commandPaletteController);

  /** The window has its own `ModalProvider`, so a modal can open here. */
  const modal = modalChild(ctx);

  // This window's sidecar id, for `window.close` / `window.updateBounds`.
  const detachedWindowId = computed<string | null>(() => {
    const s = shell.data.value;
    if (!s) return null;
    const w = s.windows.find((win) => win.type === 'detached' && win.tabId === tabId);
    return w?.id ?? null;
  });

  /**
   * The shell holds no row for this window: a reattach or a delete closed it, so the view closes.
   */
  const windowClosed = computed<boolean>(() => {
    const s = shell.data.value;
    return s !== undefined && detachedWindowId.value === null;
  });

  return {
    /** The typed event bus (reached via `useAppEvents`). */
    events: ctx.deps.events,
    /** The single-member tab collection — `useTabMember` reads `tabs.items`. */
    tabs,
    /** The tab record for the titlebar + loader guard. `ReadSignal<Tab | undefined>`. */
    record: record.data,
    isRecordLoading: record.isLoading,
    /** The structure signal — `serverPush.controller.ts` reads `shell.peek()`. */
    shell: shell.data,
    isShellLoading: shell.isLoading,
    /** This window's sidecar id, or `null` until the shell loads. */
    detachedWindowId,
    windowClosed,

    /** This window's Run action, for its keyboard Run. */
    runs: (): RunSubmissions => ensureProviderCommands().runs,

    /** The tabs whose save failed, with the reason, for the tab strip's Not saved mark. */
    unsavedTabs: () => ensureProviderCommands().lanes.unsaved,

    /** This window's own palette, under the main root's accessor name. */
    ensureCommandPalette,

    /** Move back after the text saves; `null` when the tab stayed. */
    async reattach(): Promise<string | null> {
      if (!(await lanesSaved(ctx.deps, tabId, 'The tab was not moved back', 'Moving the tab back')))
        return null;
      try {
        const result = await reattachTab(ctx.deps.trpc, { tabId });
        return result?.closedWindowId ?? null;
      } catch {
        // `reattachTab` toasted.
        return null;
      }
    },

    /** `false` keeps the window open: the text did not save. */
    beforeClose: (): Promise<boolean> =>
      lanesSaved(ctx.deps, tabId, 'The window was not closed', 'Closing the window'),

    ensureServerHealthBanner,
    ensureServerPush,
    /** Construct-if-needed + return this window's MCP activity child (see the attach above). */
    ensureMcpActivity,
    /** Construct-if-needed + return this window's zoom child (see the attach above). */
    ensureZoom,
    /**
     * Same shape as `appController`'s `theme`, `ui`, `connections` and `modal`, for the shared
     * providers.
     */
    theme,

    ui,

    connections: connectionsSub.data,
    isConnectionsLoading: connectionsSub.isLoading,
    /** The profile summaries, for a PostgreSQL tab's title and color. */
    profileSummaries: summariesSub.data,

    modal
  };
});

export type DetachedApi = CtrlApi<typeof detachedController>;
