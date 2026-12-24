/**
 * The React side of the `themes` reads: the three olas read subscriptions off whichever root this
 * window built (`appController` main / `detachedController` detached — both expose `theme`).
 * `ThemeProvider`, `ChooseBase` and `ThemeSelector` reach the theme queries through this —
 * `useQuery(useThemeReads().all)` — because olas has no standalone subscription API.
 *
 * `useRoot`'s cast is the same benign assertion `detachedController` makes with `useRoot<AppApi>()`:
 * both real roots expose `theme`, so narrowing to `{ theme: ThemeReads }` is sound under either.
 */
import { useRoot } from '@kontsedal/olas-react';
import type { ThemeReads } from '@renderer/data/themeReads';

export function useThemeReads(): ThemeReads {
  return useRoot<{ theme: ThemeReads }>().theme;
}
