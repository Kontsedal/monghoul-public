/**
 * The three `themes` read subscriptions, owned by whichever root a window builds (`appController`
 * or `detachedController`), because `ThemeProvider` (`theme/context.tsx`) serves both and reads
 * them through `useRoot().theme` (olas has no standalone subscription; see
 * `data/queries/themes.ts`). A plain `ctx` factory like `appInfo(ctx)`, living as long as the
 * root; `useQuery(root.theme.x)` gives consumers `{ data, isLoading, refetch }`.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { createQuery } from '@kontsedal/olas-core';
import { activeThemeIdQuery, activeThemeQuery, themesGetAllQuery } from './queries/themes';

export function themeReads(ctx: Ctx) {
  return {
    /** `themes.getAll` — the theme list (`ThemeProvider`'s `themesQuery`). */
    all: createQuery(ctx, themesGetAllQuery, { key: () => [] }),
    /** `themes.getActiveThemeId` — the persisted active id (`activeThemeIdQuery`). */
    activeId: createQuery(ctx, activeThemeIdQuery, { key: () => [] }),
    /** `themes.getActive` — the active theme's stored config (`activeThemeQuery`). */
    active: createQuery(ctx, activeThemeQuery, { key: () => [] })
  };
}

export type ThemeReads = ReturnType<typeof themeReads>;
