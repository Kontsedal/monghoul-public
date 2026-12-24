/**
 * The Sidebar's expansion, loading-key and focus state: the three signals the tree renders from,
 * the two timers that back them, and the one-shot seed latch that reads `uiState.get`'s
 * `expandedTreeItems` exactly once.
 *
 * It is a small state machine with two hand-rolled timers, a dispose that FLUSHES, and a latch
 * with two failure modes. It reads nothing about the tree, the menu or the connection list: its
 * collaborators are the `uiState.get` subscription it seeds from and the persist write it
 * schedules. The rest of the controller calls into it from many places.
 */

import type { Ctx, ReadSignal, Signal } from '@kontsedal/olas-core';
import { signal } from '@kontsedal/olas-core';
import { isPostgresqlNavigationRowId } from '@shared/providers/postgresql/postgresqlNavigation';
import { profileOfTreeId } from '@shared/tree/treeIdProfile';
import { isHiddenRowId } from './utils/hiddenRowIds';

/** Stable empty, so a sidebar with nothing loading keeps one Set identity forever. */
const NO_LOADING_KEYS: Set<string> = new Set<string>();

const PERSIST_EXPANDED_MS = 500;
const FOCUS_CLEAR_MS = 2000;

export interface SidebarExpansionCollaborators {
  /** The controller's `uiState.get` subscription — the seed source (see the seed effect). */
  uiStateSub: { data: ReadSignal<{ expandedTreeItems?: string[] } | undefined> };
  /** `persistExpandedItemsWrite` from `sidebar.writes.ts` — fire-and-forget, silent. */
  persistExpandedItems: (vars: { items: string[] }) => void;
}

export interface SidebarExpansionState {
  expandedItems: Signal<string[]>;
  loadingKeys: Signal<Set<string>>;
  focusedItemId: Signal<string | null>;
  setExpandedItems: (updater: string[] | ((prev: string[]) => string[])) => void;
  seedExpandedItems: (items: string[] | undefined) => void;
  /**
   * While held, expansion changes show but are not saved: the search filter
   * holds them for its temporary expansion and puts the saved expansion back when it clears.
   */
  holdPersist: (held: boolean) => void;
  /**
   * Drop the IDs of profiles not in `profileIds`: the sidecar removed a deleted
   * profile's saved IDs, so the sidebar drops them in memory too, with no write.
   */
  pruneProfiles: (profileIds: ReadonlySet<string>) => void;
  addLoadingKey: (key: string) => void;
  removeLoadingKey: (key: string) => void;
  expandItem: (itemId: string) => void;
  expandItems: (itemIds: string[]) => void;
  setFocused: (itemId: string | null) => void;
  clearFocusAfterDelay: (delay?: number) => void;
}

export function createSidebarExpansionState(
  ctx: Ctx,
  collaborators: SidebarExpansionCollaborators
): SidebarExpansionState {
  const { uiStateSub, persistExpandedItems } = collaborators;

  const expandedItems = signal<string[]>([]);
  const loadingKeys = signal<Set<string>>(NO_LOADING_KEYS);
  const focusedItemId = signal<string | null>(null);

  /**
   * The 500ms debounced persist, a hand-rolled timer because `debounced(expandedItems, 500)` would
   * also fire for the seed, which must never write back, and once at construction. Dispose flushes
   * rather than cancels: otherwise an expand followed within 500ms by Cmd+B or a window close is
   * lost, and the next show re-seeds the old value. The flush calls the procedure directly and
   * swallows, because a mutation's `run` does not execute on a disposed controller.
   */
  let persistTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingPersist: string[] | null = null;

  ctx.onDispose(() => {
    if (persistTimer !== undefined) clearTimeout(persistTimer);
    persistTimer = undefined;
    const items = pendingPersist;
    pendingPersist = null;
    if (items === null) return;
    void ctx.deps.trpc.uiState.updateExpandedTreeItems.mutate({ items }).catch(() => {});
  });

  function schedulePersist(expanded: string[]): void {
    // A PostgreSQL catalog row is saved under its connection's navigation key.
    // A hidden row's open state is not saved: it is closed when the app starts.
    const items = expanded.filter((id) => !isPostgresqlNavigationRowId(id) && !isHiddenRowId(id));
    pendingPersist = items;
    if (persistTimer !== undefined) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = undefined;
      pendingPersist = null;
      persistExpandedItems({ items });
    }, PERSIST_EXPANDED_MS);
  }

  /**
   * The expansion the user made: the one that is saved. It equals `expandedItems`
   * except while the search filter holds the saves, when `expandedItems` shows the filter's
   * temporary expansion and `durable` keeps the user's. A pending save always holds `durable`.
   */
  let durable: string[] = [];
  let persistHeld = false;

  /** Every expansion write except the seed goes through here. */
  function setExpandedItems(updater: string[] | ((prev: string[]) => string[])): void {
    const previous = expandedItems.peek();
    const next = typeof updater === 'function' ? updater(previous) : updater;
    expandedItems.set(next);
    if (persistHeld) return;
    durable = next;
    schedulePersist(next);
  }

  function holdPersist(held: boolean): void {
    if (held === persistHeld) return;
    persistHeld = held;
    // The hold lifts: the tree shows the user's expansion again, which needs no write.
    if (!held) expandedItems.set(durable);
  }

  /** The rows of profiles in `profileIds`, and every row that names no profile (a folder). */
  const keepProfiles = (items: string[], profileIds: ReadonlySet<string>) =>
    items.filter((id) => {
      const profile = profileOfTreeId(id);
      return profile === undefined || profileIds.has(profile);
    });

  function pruneProfiles(profileIds: ReadonlySet<string>): void {
    const shown = expandedItems.peek();
    const keptShown = keepProfiles(shown, profileIds);
    if (keptShown.length !== shown.length) expandedItems.set(keptShown);
    const keptDurable = keepProfiles(durable, profileIds);
    if (keptDurable.length === durable.length) return;
    durable = keptDurable;
    // A save already scheduled holds the user's expansion with the gone rows: it saves the pruned
    // one instead. The filter's temporary rows never reach it.
    if (pendingPersist !== null) schedulePersist(keptDurable);
  }

  /**
   * The expansion seed and its one-shot latch. `uiState.get` resolves after construction, and the
   * latch makes the seed happen once: a refetch mints a new array with the same contents, and a
   * changed server value (another window expanded a node) must not wipe the user's collapses
   * either, so it is a boolean latch, not a value comparison. `undefined` (still loading) does not
   * arm it.
   */
  let expansionSeeded = false;
  function seedExpandedItems(items: string[] | undefined): void {
    if (expansionSeeded || items === undefined) return;
    expansionSeeded = true;
    // Raw `set`, not `setExpandedItems`: the seed must not write back to the sidecar.
    expandedItems.set(items);
    durable = items;
  }

  /**
   * Drive the expansion seed off the olas `uiState.get` read. `uiStateSub.data` is `undefined`
   * until the fetch resolves, and the latch above makes the first real value the only one that
   * lands. A later `collapsedSections` `setData` re-mints the uiState object and re-runs this
   * effect, but the latch no-ops it (and `expandedTreeItems` is a nested ref the patch leaves
   * untouched).
   */
  ctx.effect(() => {
    const data = uiStateSub.data.value;
    if (data) seedExpandedItems(data.expandedTreeItems);
  });

  function addLoadingKey(key: string): void {
    loadingKeys.update((prev) => new Set(prev).add(key));
  }

  function removeLoadingKey(key: string): void {
    loadingKeys.update((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }

  function expandItem(itemId: string): void {
    setExpandedItems((current) => (current.includes(itemId) ? current : [...current, itemId]));
  }

  function expandItems(itemIds: string[]): void {
    setExpandedItems((current) => Array.from(new Set([...current, ...itemIds])));
  }

  function setFocused(itemId: string | null): void {
    focusedItemId.set(itemId);
  }

  /**
   * The 2s focus auto-clear. Superseded rather than stacked, and cancelled on dispose.
   */
  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  ctx.onDispose(() => {
    if (focusTimer !== undefined) clearTimeout(focusTimer);
  });

  function clearFocusAfterDelay(delay = FOCUS_CLEAR_MS): void {
    if (focusTimer !== undefined) clearTimeout(focusTimer);
    focusTimer = setTimeout(() => {
      focusTimer = undefined;
      focusedItemId.set(null);
    }, delay);
  }

  return {
    expandedItems,
    loadingKeys,
    focusedItemId,
    setExpandedItems,
    seedExpandedItems,
    holdPersist,
    pruneProfiles,
    addLoadingKey,
    removeLoadingKey,
    expandItem,
    expandItems,
    setFocused,
    clearFocusAfterDelay
  };
}
