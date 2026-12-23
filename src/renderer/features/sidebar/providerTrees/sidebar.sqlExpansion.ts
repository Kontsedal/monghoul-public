/**
 * The saved expansion of a SQL connection's catalog rows, every engine's navigation member's. The
 * member's expanded `pr:` and `nav:` rows are saved under the connection's navigation key, apart
 * from `expandedTreeItems`; on its first build it expands the saved rows again. The profile delete
 * removes the key.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import type { ProviderUiState } from '@shared/providers/providerUiState';

/** How long the member waits before it saves its expansion, as the tree's own save. */
const SAVE_EXPANSION_MS = 500;
/** The most rows the navigation key keeps (`NAVIGATION_EXPANDED_MAX` in the sidecar). */
const NAVIGATION_EXPANDED_KEPT = 2000;

export interface SavedExpansionOptions {
  connectionId: string;
  /** The connection's stored state; undefined until it is read. */
  saved: ReadSignal<ProviderUiState | undefined>;
  expandedItems: ReadSignal<readonly string[]>;
  expandItems?: ((ids: string[]) => void) | undefined;
  /**
   * The member's own rows of `expanded`: the rows it learned, and the saved rows (`restored`)
   * that no listing returned yet, which it keeps while they load. Read in an effect, so the
   * signals it reads are tracked.
   */
  ownRows(expanded: readonly string[], restored: ReadonlySet<string>): string[];
}

/** Restores the saved rows once, then saves the member's expanded rows after each change. */
export function keepSavedExpansion(ctx: Ctx, options: SavedExpansionOptions): void {
  const { connectionId, saved, expandedItems } = options;
  let restored = new Set<string>();
  /** The value the store holds, as JSON. */
  let lastSaved: string | undefined;
  let restoreDone = false;
  ctx.effect(() => {
    const state = saved.value;
    if (restoreDone || state === undefined) return;
    restoreDone = true;
    const ids = state.navigation?.expanded ?? [];
    restored = new Set(ids);
    // What the store holds now: a later difference, the user's own first expansion included,
    // is written.
    lastSaved = JSON.stringify(ids);
    const missing = ids.filter((id) => !expandedItems.peek().includes(id));
    if (missing.length > 0) options.expandItems?.(missing);
  });

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let pending: string[] | null = null;
  const save = (expanded: string[]) => {
    pending = null;
    void ctx.deps.trpc.uiState.setProviderNavigation
      .mutate({ connectionId, expanded })
      .catch(() => {});
  };
  ctx.onDispose(() => {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    if (pending) save(pending);
  });
  ctx.effect(() => {
    const expanded = expandedItems.value;
    // Read before the restore check, so the rows the member learns are tracked from the start.
    const own = options.ownRows(expanded, restored);
    if (!restoreDone) return;
    // The route keeps 2000 rows at most; the newest ones stay.
    const kept = own.slice(-NAVIGATION_EXPANDED_KEPT);
    const text = JSON.stringify(kept);
    if (text === lastSaved) return;
    lastSaved = text;
    pending = kept;
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      if (pending) save(pending);
    }, SAVE_EXPANSION_MS);
  });
}
