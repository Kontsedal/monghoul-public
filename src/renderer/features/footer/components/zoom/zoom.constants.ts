/**
 * The zoom ladder, and the two pure functions over it.
 *
 * They live in their own module rather than in the controller because both sides read
 * them: the controller steps along `ZOOM_STEPS`, and the view renders `ZOOM_PRESETS` as
 * its chips. A constant a view needs is not controller state.
 */

/** `localStorage` key. Renaming it would reset every install. */
export const ZOOM_KEY = 'monghoul-ui-zoom';

/**
 * Every level the keyboard, the wheel and the ± buttons step through. Fine-grained
 * around 100% (5% apart) and coarser at the ends, where a 5% step is imperceptible.
 */
export const ZOOM_STEPS: readonly number[] = [
  0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.25, 1.3, 1.4,
  1.5, 1.6, 1.75, 2
];

/**
 * The one-click levels in the popover. Stepping 100% → 200% is eleven clicks on `+`,
 * which is why these exist at all; every one is also a member of `ZOOM_STEPS`, so a
 * preset click never lands the user between two rungs of the ladder.
 */
export const ZOOM_PRESETS: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 2];

export const DEFAULT_ZOOM = 1;

/**
 * The nearest rung of the ladder to `level`.
 *
 * A stored value off the current ladder (written by an older one) snaps to its nearest
 * rung rather than falling back to 100%, so the user keeps a zoom as close as the ladder
 * allows. Snapping is also what makes `setLevel` safe to hand an arbitrary number.
 */
export function snapToStep(level: number): number {
  if (!Number.isFinite(level)) return DEFAULT_ZOOM;
  let best: number = ZOOM_STEPS[0] ?? DEFAULT_ZOOM;
  for (const step of ZOOM_STEPS) {
    if (Math.abs(step - level) < Math.abs(best - level)) best = step;
  }
  return best;
}

/** `1.05` → `'105%'`. Rounded, because 1.15 × 100 is 114.99999999999999 in binary64. */
export function formatZoom(level: number): string {
  return `${Math.round(level * 100)}%`;
}
