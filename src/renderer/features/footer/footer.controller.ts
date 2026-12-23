/**
 * The status bar. Modal opens stay in the bridge, which passes eager JSX. With the server on, the
 * MCP pill toggles the activity drawer; off, it opens settings. The controller owns the unread dot.
 */

import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { mcpPendingApprovalsQuery, mcpSettingsQuery } from '@renderer/data/queries/mcp';
import { MCP_ACTIVITY_DRAWER_ID } from '@renderer/features/aiActivity/mcpActivity.controller';
import { attachOnce } from '@renderer/platform/attachOnce';
import { appInfo } from './components/appInfo/appInfo.controller';
import { currentOperations } from './components/currentOperations/currentOperations.controller';
import { themeSelectorController } from './components/themeSelector/themeSelector.controller';

export const footerController = defineController((ctx) => {
  const operations = currentOperations(ctx);
  const info = appInfo(ctx);

  /**
   * A persistent child, so the debloater toggle mounts the view without disposing the controller.
   */
  const ensureThemeSelector = attachOnce(ctx, themeSelectorController);

  // The pill and the MCPModal subscribe to the same entry, which olas dedupes to one fetch; the
  // 10s poll belongs to the query (`data/queries/mcp.ts`).
  const mcpSettingsSub = createQuery(ctx, mcpSettingsQuery, { key: () => [] as [] });
  /**
   * `?? false` is conservative on purpose: the pill stays unlit until the sidecar says otherwise,
   * so a cold boot never claims a server is running.
   */
  const mcpEnabled = computed(() => mcpSettingsSub.data.value?.enabled ?? false);
  /** Connected MCP clients, off the same settings read. Renders only in the pill's tooltip. */
  const mcpSessionCount = computed(() => mcpSettingsSub.data.value?.activeSessions ?? 0);
  /** On, but the server could not bind: the pill says so and opens the settings with Retry. */
  const mcpFailed = computed(() => mcpSettingsSub.data.value?.server?.state === 'failed');

  const mcpHasUnread = signal(false);

  /** Shared with `mcpActivityController`; olas dedupes them. No subscription while MCP is off. */
  const mcpApprovalsSub = createQuery(ctx, mcpPendingApprovalsQuery, {
    key: () => [] as [],
    enabled: () => mcpEnabled.value
  });

  /** Unfiltered by the resolving overlay: the badge drops when the decision lands, not on click. */
  const mcpPendingCount = computed(() => mcpApprovalsSub.data.value?.length ?? 0);
  const mcpPendingDestructive = computed(
    () => mcpApprovalsSub.data.value?.some((approval) => approval.risk === 'destructive') ?? false
  );

  /** Opening the drawer any way clears the dot; a `computed`, so other drawers do not re-run it. */
  const mcpDrawerOpen = computed(() => ctx.deps.drawer.isOpen(MCP_ACTIVITY_DRAWER_ID));
  ctx.effect(() => {
    if (mcpDrawerOpen.value) mcpHasUnread.set(false);
  });

  /** An event while the drawer is open is already seen. */
  ctx.on(ctx.deps.events.mcpActivity, () => {
    if (!mcpDrawerOpen.peek()) mcpHasUnread.set(true);
  });

  /**
   * One object so the memoised `FooterView` re-renders when the debloater moves: a *value* crossing
   * the memo boundary, where the React context hands out a fresh `isVisible` callback instead.
   */
  const footerVisible = computed(() => ({
    // The persisted feature id stays `footer.taskProgress` — see `featureRegistry.ts`.
    currentOperations: ctx.deps.features.isVisible('footer.taskProgress'),
    hotkeys: ctx.deps.features.isVisible('footer.hotkeys'),
    themeSelector: ctx.deps.features.isVisible('footer.themeSelector'),
    // The zoom CONTROLLER is the root's, not this one's — only the segment is hidden here,
    // so the keyboard and ctrl+scroll paths survive the toggle (`features/footer/components/zoom/`).
    zoom: ctx.deps.features.isVisible('footer.zoom'),
    logs: ctx.deps.features.isVisible('footer.logs'),
    mcp: ctx.deps.features.isVisible('footer.mcp')
  }));

  // The divider renders only with a visible item on BOTH sides.
  const middleVisible = computed(() => {
    const v = footerVisible.value;
    return v.hotkeys || v.themeSelector || v.zoom || v.logs || v.mcp;
  });
  // The operations indicator draws nothing while no row is listed, so that side counts only then.
  const showProgressDivider = computed(
    () =>
      footerVisible.value.currentOperations &&
      operations.operations.value.length > 0 &&
      middleVisible.value
  );

  return {
    currentOperations: operations,
    appInfo: info,

    /** Construct-if-needed + return the persistent ThemeSelector child (view attach). */
    ensureThemeSelector,

    mcpEnabled,
    mcpFailed,
    mcpSessionCount,
    mcpHasUnread,
    /** Called before the drawer toggles; a no-op on the closing half. */
    clearMcpUnread: () => mcpHasUnread.set(false),
    /** How many approvals an AI client is waiting on — the pill's number badge. */
    mcpPendingCount,
    /** Any of them destructive: the badge goes from warning to error. */
    mcpPendingDestructive,
    /**
     * A toggle, since the docked drawer has no backdrop; other entry points open a specific
     * approval.
     */
    toggleActivityDrawer: () => ctx.deps.drawer.toggle(MCP_ACTIVITY_DRAWER_ID),

    footerVisible,
    showProgressDivider
  };
});
