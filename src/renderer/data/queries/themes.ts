/**
 * The three `themes` reads. Their reader is `ThemeProvider` (`theme/context.tsx`), a React context
 * that resolves and applies the theme; a React component cannot subscribe to a query, so the reads
 * live in the `themeReads(ctx)` factory (`data/themeReads.ts`) that both roots expose as `theme`.
 *
 * `ThemeProvider.setActiveTheme` persists through the vanilla client and refetches the two active
 * reads; the theme editor's writes refresh through `deps.theme.refreshThemes()`; the MCP
 * `themes:invalidate` push invalidates them. The options restate the root defaults.
 */
import { defineQuery } from '@kontsedal/olas-core';
import type { TrpcClient } from '@renderer/platform/deps';

/** Every theme the sidecar knows, built-in and custom, as the procedure returns them. */
export type ThemeList = Awaited<ReturnType<TrpcClient['themes']['getAll']['query']>>;
/** The active theme's stored record (config + metadata), or null. */
export type ActiveTheme = Awaited<ReturnType<TrpcClient['themes']['getActive']['query']>>;
/** The active theme id, or null. */
export type ActiveThemeId = Awaited<ReturnType<TrpcClient['themes']['getActiveThemeId']['query']>>;

const STALE_MS = 5 * 60 * 1000;

export const themesGetAllQuery = defineQuery({
  id: 'themes.getAll',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.themes.getAll.query(undefined, { signal }),
  staleTime: STALE_MS
});

export const activeThemeIdQuery = defineQuery({
  id: 'themes.getActiveThemeId',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.themes.getActiveThemeId.query(undefined, { signal }),
  staleTime: STALE_MS
});

export const activeThemeQuery = defineQuery({
  id: 'themes.getActive',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.themes.getActive.query(undefined, { signal }),
  staleTime: STALE_MS
});
