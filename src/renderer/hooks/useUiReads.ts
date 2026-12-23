/**
 * The React side of the olas-owned `uiState` reads: the `ui` subscriptions off whichever root this
 * window built (`appController` main / `detachedController` detached — both expose `ui`).
 * `FeatureVisibilityContext`, `KeybindingProvider`, `TipProvider` and the straggler hooks read the
 * `uiState` queries through this — `useQuery(useUiReads().x)` — because olas has no standalone
 * subscription API.
 *
 * `useRoot`'s cast is the same benign assertion `useThemeReads` and `detachedController` make: both
 * real roots expose `ui`, so narrowing to `{ ui: UiReads }` is sound under either.
 */
import { useRoot } from '@kontsedal/olas-react';
import type { UiReads } from '@renderer/data/uiReads';

export function useUiReads(): UiReads {
  return useRoot<{ ui: UiReads }>().ui;
}
