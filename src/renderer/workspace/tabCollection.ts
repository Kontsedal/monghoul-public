/**
 * The main root's tab collection, which owns every tab controller's lifetime, and the effect that
 * parks the tabs their panel is not showing. Both computeds must reproduce what the view does with
 * the shell, or a member is built for a tab nobody shows, or the visible tab is suspended.
 * `detachedController` builds its single member from `tabMemberFactory` directly.
 */

import type { Ctx } from '@kontsedal/olas-core';
import { computed } from '@kontsedal/olas-core';
import { SHIPPED_SURFACES } from '@renderer/workspace/surfaces/providerRegistry';
import type { WorkspaceShell } from '@shared/types';
import { type TabCollectionItem, tabMemberFactory } from './tabMemberFactory';

/** Stable empty source so a still-loading shell never churns the collection's `source`. */
const EMPTY_TAB_ITEMS: readonly TabCollectionItem[] = [];

/** Stable empty active-tab set for the still-loading shell (payload = module const). */
const EMPTY_ACTIVE_IDS: readonly string[] = [];

/**
 * Whether `tabId` is the initially-active tab of its panel — the seed for the member's once-shown
 * latch. Reproduces the view's `activeTab = tabs.find(id === activeTabId) ?? tabs[0]` fallback, so
 * a panel with no explicit `activeTabId` still seeds its first tab active. `peek`ed at
 * construction only: a later activation does NOT re-run the factory.
 */
function isTabInitiallyActive(shell: WorkspaceShell | undefined, tabId: string): boolean {
  if (!shell) return false;
  for (const p of Object.values(shell.panels)) {
    const active = p.activeTabId ?? p.tabIds[0];
    if (active === tabId) return true;
  }
  return false;
}

export interface TabCollectionCollaborators {
  /** The root's `workspace.getShell` subscription — the only source of both projections. */
  shellSub: {
    data: { value: WorkspaceShell | undefined; peek: () => WorkspaceShell | undefined };
  };
}

export function tabCollection(ctx: Ctx, collaborators: TabCollectionCollaborators) {
  const { shellSub } = collaborators;

  /**
   * `ctx.collection(tabs)` owns every tab controller's lifetime. The source flattens the shell's
   * panels to tab ids (deduped, in order; detached tabs live in `shell.windows`). The factory
   * dispatches on `tabMeta[id].type` through `tabMemberFactory.ts`.
   *
   * A controller is built when its id enters the source and disposed when it leaves, so a
   * cross-panel move keeps it and a close disposes it. The props carry `{ tabId }` only; each
   * controller reads its body through its own `tabGetQuery`.
   *
   * `initialActive` seeds each member's `hasBeenActive` latch from the shell, so the initially
   * active tab's subscription is enabled from construction and the first paint has no "Tab not
   * found" frame. Later activations arrive through the bridge's `setIsActive`; parking is
   * `suspendItem`'s job below, and suspend keeps the latch.
   */
  const tabItems = computed<readonly TabCollectionItem[]>(() => {
    const s = shellSub.data.value;
    if (!s) return EMPTY_TAB_ITEMS;
    const seen = new Set<string>();
    const out: TabCollectionItem[] = [];
    for (const p of Object.values(s.panels)) {
      for (const id of p.tabIds) {
        const meta = s.tabMeta[id];
        if (meta && !seen.has(id)) {
          seen.add(id);
          out.push({ id, type: meta.type });
        }
      }
    }
    return out;
  });

  const tabs = ctx.collection({
    source: tabItems,
    keyOf: (item: TabCollectionItem) => item.id,
    // The member factory is shared with `detachedController` (`tabMemberFactory.ts`); this root
    // seeds `initialActive` from the shell so the panel's active tab starts awake, and a detached
    // window passes `true`.
    factory: (item: TabCollectionItem) =>
      tabMemberFactory(item, isTabInitiallyActive(shellSub.data.peek(), item.id))
  });

  /**
   * The RESUMED set — the active tab of EACH panel, so a multi-panel layout keeps one live member
   * per panel rather than one globally. It resolves each panel's foreground tab the way the view
   * does, so the member the strip shows is the member that stays awake.
   */
  const activeTabIds = computed<readonly string[]>(() => {
    const s = shellSub.data.value;
    if (!s) return EMPTY_ACTIVE_IDS;
    const out: string[] = [];
    for (const p of Object.values(s.panels)) {
      // Mirror the view's active-tab resolution EXACTLY (`tabs.find(id === activeTabId) ||
      // tabs[0]`): the panel's `activeTabId` when it names a real tab in the panel, otherwise its
      // first tab. A bare `?? tabIds[0]` would wake NOTHING for a panel whose `activeTabId`
      // transiently points at a tab that is no longer there (a post-close / post-move race) while
      // the view still shows — and the user still sees — `tabs[0]`.
      const active =
        p.activeTabId && p.tabIds.includes(p.activeTabId) ? p.activeTabId : p.tabIds[0];
      if (active) out.push(active);
    }
    return out;
  });

  /**
   * Drive `suspendItem` and `resumeItem`: every open member that is not its panel's active tab is
   * suspended (it releases `tab.get` and its effects), and each active member is resumed.
   *
   * A cluster monitor is never parked: `pollLoop.ts` promises that only a hidden window pauses its
   * polls. One never shown costs nothing, because its `hasBeenActive` latch keeps the poll off.
   *
   * A suspended member is never woken by a cascade, so the active tab is resumed explicitly here.
   * Resume re-runs effects and re-acquires the cache entry, and the latch survives suspend. The
   * effect re-runs on any shell write, but `suspend()` and `resume()` return early when already in
   * the target state. A tab switch flips `activeTabId` synchronously (`writeShell`), so the new
   * member resumes before React commits the view swap.
   */
  ctx.effect(() => {
    const active = new Set(activeTabIds.value);
    const typeOf = new Map(tabItems.value.map((item) => [item.id, item.type]));
    for (const { key } of tabs.items.value) {
      const type = typeOf.get(key);
      // A surface the registry keeps awake (the cluster monitor) is never parked.
      if (active.has(key) || (type !== undefined && SHIPPED_SURFACES.isAlwaysAwake(type))) {
        tabs.resumeItem(key);
      } else tabs.suspendItem(key);
    }
  });

  return tabs;
}
