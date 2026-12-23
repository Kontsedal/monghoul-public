/**
 * Interface zoom: the level, the ladder walk, the persistence and the webview apply. A controller
 * because the status bar's zoom control must read and write the level too. `features/footer/components/zoom/useZoom.ts` keeps
 * only the React parts: the `useCommand` registrations and the ctrl+wheel listener.
 *
 * A root child (`app.ensureZoom()`), not a Footer child: zoom is app-global, and the keyboard path
 * must work with the footer item hidden. `isOpen` is here because `setLevel` closes the popover on
 * the preset path but not on the ± path.
 *
 * Every mutator writes `level` only; the effect below is the one path to the host and storage, and
 * its run at construction applies the stored zoom at startup.
 */
import { type CtrlApi, computed, defineController, signal } from '@kontsedal/olas-core';
import {
  DEFAULT_ZOOM,
  snapToStep,
  ZOOM_KEY,
  ZOOM_STEPS
} from '@renderer/features/footer/components/zoom/zoom.constants';
import { formatChord } from '@renderer/keybindings/chord';
import { resolveKeys } from '@renderer/keybindings/commands';

export const zoomController = defineController((ctx) => {
  /**
   * Seeded from storage, snapped onto the current ladder. `deps.kv` swallows a failing
   * `localStorage` and answers `null`, so a private-mode webview starts at 100% rather
   * than throwing here.
   */
  const stored = ctx.deps.kv.get(ZOOM_KEY);
  const level = signal(stored === null ? DEFAULT_ZOOM : snapToStep(Number.parseFloat(stored)));

  const isOpen = signal(false);

  /**
   * The one path to the host and storage; it reads `level`, so it re-runs on every write.
   * `setZoom`'s promise is not awaited: there is nothing to do with the outcome.
   */
  ctx.effect(() => {
    const next = level.value;
    void ctx.deps.platform.setZoom(next);
    ctx.deps.kv.set(ZOOM_KEY, String(next));
  });

  /** Position on the ladder, or `-1` — which `snapToStep` makes unreachable, see `step`. */
  const index = computed(() => ZOOM_STEPS.indexOf(level.value));
  // Both guard on `-1` for the same reason `step` does, so an off-ladder level can never
  // render a live-looking button that does nothing when clicked.
  const canZoomIn = computed(() => index.value >= 0 && index.value < ZOOM_STEPS.length - 1);
  const canZoomOut = computed(() => index.value > 0);
  const isDefault = computed(() => level.value === DEFAULT_ZOOM);

  /**
   * The reset shortcut, as the user has it bound right now — `deps.keybindings.overrides()`
   * is a live read, so a rebind in the Hotkeys modal repaints the popover's hint. Empty when
   * the command has been unbound, which is why the view renders it conditionally rather than
   * assuming a chord exists.
   */
  const resetShortcut = computed(() => {
    const [first] = resolveKeys(ctx.deps.keybindings.overrides(), 'view.zoomReset');
    return first === undefined ? '' : formatChord(first, ctx.deps.platform.isMac());
  });

  /** "⌘ + scroll" on a Mac, "Ctrl + scroll" everywhere else — the wheel path is undiscoverable. */
  const wheelHint = computed(
    () => `${ctx.deps.platform.isMac() ? '⌘' : 'Ctrl'} + scroll to zoom anywhere`
  );

  const step = (delta: 1 | -1) => {
    const at = index.value;
    // -1 means the level is off-ladder, which `snapToStep` should have made impossible;
    // treating it as "no neighbour" is the safe read rather than stepping from index 0.
    if (at === -1) return;
    const next = ZOOM_STEPS[at + delta];
    if (next !== undefined) level.set(next);
  };

  return {
    level,
    isOpen,
    canZoomIn,
    canZoomOut,
    isDefault,
    resetShortcut,
    wheelHint,

    zoomIn: () => step(1),
    zoomOut: () => step(-1),
    reset: () => level.set(DEFAULT_ZOOM),

    /**
     * Jump to a level — the popover's preset chips. Snapped, so a caller may pass anything
     * and still land on a rung the ± buttons can step away from. Closes the popover: a
     * preset is a terminal choice, where ± is not.
     */
    setLevel(next: number): void {
      level.set(snapToStep(next));
      isOpen.set(false);
    },

    /**
     * Take a level another window wrote to the shared `localStorage` key. Unlike `setLevel` it
     * leaves `isOpen` alone, and it does nothing when the level already matches, so two windows
     * cannot trade `storage` events even on a webview that fires one for an identical write.
     */
    adoptLevel(next: number): void {
      const snapped = snapToStep(next);
      if (snapped === level.peek()) return;
      level.set(snapped);
    },

    openMenu: () => isOpen.set(true),
    closeMenu: () => isOpen.set(false)
  };
});

export type ZoomApi = CtrlApi<typeof zoomController>;
