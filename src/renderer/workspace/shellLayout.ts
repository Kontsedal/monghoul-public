/**
 * The app shell's persisted layout: sidebar visibility (with its bus wiring and one-shot seed), the
 * debounced sidebar-width persist and the panel sizes persist. Its only input is the root's
 * `uiState.get` subscription.
 *
 * - A user change persists, through `setSidebarVisible` only.
 * - The seed never persists: `seedSidebarVisible` writes the signal behind a plain-`let` latch, so
 *   the restored value is not written back and a later `collapsedSections` patch re-running the
 *   seed effect is a no-op.
 * - Both mutations are raw, with no toast; a failed preference write is ignorable.
 *
 * Nothing else hides the sidebar: a docked drawer narrows it, and below its floor it shows what it
 * is.
 */

import type { Ctx, ReadSignal, Signal } from '@kontsedal/olas-core';
import { createMutation, signal } from '@kontsedal/olas-core';

export interface ShellLayoutCollaborators {
  /** The root's `uiState.get` subscription — the visibility seed's only source. */
  uiStateSub: { data: ReadSignal<{ sidebarVisible: boolean } | undefined> };
}

export interface ShellLayout {
  /** Live sidebar visibility. The root exposes it; the bridge reads it via `use(...)`. */
  sidebarVisible: Signal<boolean>;
  toggle: () => void;
  show: () => void;
  hide: () => void;
  /** The one-shot seed, exposed so tests can drive the latch directly. Does NOT persist. */
  seedSidebarVisible: (visible: boolean) => void;
  /** Debounced (~300ms) persist of the sidebar panel's width. */
  updateSidebarWidth: (layout: Record<string, number>) => void;
  /** Panel layout-sizes persist (fire-and-forget). */
  updateLayoutSizes: (panelIds: string[], sizes: number[]) => void;
}

export function shellLayout(ctx: Ctx, collaborators: ShellLayoutCollaborators): ShellLayout {
  const { uiStateSub } = collaborators;

  /** Defaults to `true` before the persisted value lands. The seed below overwrites it once. */
  const sidebarVisible = signal(true);

  /**
   * Persist visibility changes. A raw `createMutation` with **no error toast**: a failed preference
   * write is ignorable, so the rejection is swallowed (olas's `run()` rejects for real, hence the
   * `.catch`).
   */
  const setSidebarVisibleMutation = createMutation<{ visible: boolean }, void>(ctx, {
    id: 'uiState.setSidebarVisible',
    mutate: (vars) => ctx.deps.trpc.uiState.setSidebarVisible.mutate(vars)
  });

  /**
   * The one write path for a *user* change: writes the signal and persists. The equality guard is
   * what stops `show()` while already visible from churning the signal and firing a redundant
   * persist.
   */
  const setSidebarVisible = (visible: boolean): void => {
    if (sidebarVisible.peek() === visible) return;
    sidebarVisible.set(visible);
    void setSidebarVisibleMutation.run({ visible }).catch(() => {});
  };
  const toggle = (): void => setSidebarVisible(!sidebarVisible.peek());
  const show = (): void => setSidebarVisible(true);
  const hide = (): void => setSidebarVisible(false);

  /**
   * One-shot seed from the persisted `uiState.sidebarVisible`. A plain-`let` latch — NOT an effect
   * that WRITES the value it reads (that loops on fresh identity) and NOT `setSidebarVisible` (the
   * seed must not persist).
   */
  let sidebarSeeded = false;
  const seedSidebarVisible = (visible: boolean): void => {
    if (sidebarSeeded) return;
    sidebarSeeded = true;
    sidebarVisible.set(visible);
  };

  /**
   * Seed visibility from the `uiState.get` read. `uiStateSub.data` is `undefined` until the fetch
   * resolves — which is after the first paint, so the default-`true` one-frame flash is preserved.
   * The latch makes it one-shot: a later `collapsedSections` `setData` re-mints the uiState object
   * and re-runs this effect, but the latch no-ops it, and seeding never writes `uiStateSub`, so
   * there is no loop.
   */
  ctx.effect(() => {
    const data = uiStateSub.data.value;
    if (data) seedSidebarVisible(data.sidebarVisible);
  });

  // Sidebar visibility bus — the hotkey (via `useGlobalCommands`) and the MCP server both emit
  // here, so visibility still responds while the component tree is torn down. Cleanup is the
  // controller's lifetime, so `ctx.on` rather than an effect returning an unsubscribe.
  ctx.on(ctx.deps.events.sidebarToggle, () => toggle());
  ctx.on(ctx.deps.events.sidebarShow, () => show());
  ctx.on(ctx.deps.events.sidebarHide, () => hide());

  const updateSidebarWidthMutation = createMutation<{ width: number }, void>(ctx, {
    id: 'uiState.updateSidebarWidth',
    mutate: (vars) => ctx.deps.trpc.uiState.updateSidebarWidth.mutate(vars)
  });

  let sidebarWidthTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingSidebarWidth: number | null = null;

  /**
   * Debounced persist of the sidebar panel's width: read `layout['sidebar']`, round it, and
   * persist 300ms after the last change, resetting the timer on every call.
   */
  const updateSidebarWidth = (layout: Record<string, number>): void => {
    const size = layout['sidebar'];
    if (size == null) return;
    pendingSidebarWidth = Math.round(size);
    if (sidebarWidthTimer !== null) clearTimeout(sidebarWidthTimer);
    sidebarWidthTimer = setTimeout(() => {
      sidebarWidthTimer = null;
      const width = pendingSidebarWidth;
      pendingSidebarWidth = null;
      if (width !== null) void updateSidebarWidthMutation.run({ width }).catch(() => {});
    }, 300);
  };

  /**
   * Write a pending width NOW, through the **direct procedure** — a mutation rejects on a disposed
   * controller, and one of this function's two callers runs at dispose time. Returns the write so
   * a caller that can wait for it does; returns nothing when the timer was idle.
   */
  const flushSidebarWidth = (): Promise<unknown> | undefined => {
    if (sidebarWidthTimer === null) return undefined;
    clearTimeout(sidebarWidthTimer);
    sidebarWidthTimer = null;
    const width = pendingSidebarWidth;
    pendingSidebarWidth = null;
    if (width === null) return undefined;
    return ctx.deps.trpc.uiState.updateSidebarWidth.mutate({ width }).catch(() => {});
  };

  /**
   * The window's close path drains this. Closing a window does not unmount React, so the dispose
   * flush below never runs for a quit, and a quit inside the 300ms would lose the width. See
   * `services/pendingWrites.ts`.
   */
  const unregisterFlush = ctx.deps.pendingWrites.register(flushSidebarWidth);

  /**
   * On dispose, flush and then stop being drained — in that order, which is what the LIFO teardown
   * gives for these two registered in this order. The root is never disposed in the app, so this
   * pair only runs under StrictMode and in tests.
   */
  ctx.onDispose(unregisterFlush);
  ctx.onDispose(() => {
    void flushSidebarWidth();
  });

  // `boolean`, not `void`: the sidecar answers whether a split matching these panels was found.
  // The drag that calls this always names a real split, so the renderer ignores it — MCP is the
  // caller that can get it wrong, and `panel_resize` is where the answer is reported.
  const updateLayoutSizesMutation = createMutation<
    { panelIds: string[]; sizes: number[] },
    boolean
  >(ctx, {
    id: 'workspace.updateLayoutSizes',
    mutate: (vars) => ctx.deps.trpc.workspace.updateLayoutSizes.mutate(vars)
  });
  const updateLayoutSizes = (panelIds: string[], sizes: number[]): void => {
    void updateLayoutSizesMutation.run({ panelIds, sizes }).catch(() => {});
  };

  return {
    sidebarVisible,
    toggle,
    show,
    hide,
    seedSidebarVisible,
    updateSidebarWidth,
    updateLayoutSizes
  };
}
