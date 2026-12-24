/**
 * The footer's theme dropdown, a self-contained feature with its own controller.
 *
 * - The theme data comes from `deps.theme`, read inside `computed`s so the label stays live.
 * - `themes.getAll` is pushed in as a signal because `previewMap` needs the configs. It has no
 *   `enabled: isOpen` gate: `ThemeProvider` keeps the entry subscribed from app start.
 * - `isOpen` is the controller's, because the menu closes inside `handleThemeSelect`'s success
 *   path. The refs, position, portal and listeners belong to the bridge.
 *
 * `isLoading` is `deps.theme.isLoading()` alone, not `isLoading() || themes().length === 0` as
 * `ThemeService` suggests. `themes.getAll` always includes the built-ins, so an empty list means
 * the read failed, and disabling on it would kill the button and its "Customize Themes…" escape. An
 * empty list falls back to the bundled built-ins instead.
 */
import { computed, defineController, signal } from '@kontsedal/olas-core';
import { getBuiltInThemes, getDefaultTheme } from '@renderer/theme/defaults';
import { extractPreviewColors } from '@renderer/theme/preview';
import type { ThemeConfig } from '@renderer/theme/types';

/**
 * The shape `themes.getAll` rows are read in. Structural rather than the tRPC output type: only
 * these three fields are touched, and `config` is `unknown` because the column is JSON — hence the
 * `typeof === 'object'` check below.
 */
export interface ThemeConfigRow {
  id: string;
  isBuiltIn: boolean | number | null;
  config: unknown;
}

export const themeSelectorController = defineController((ctx) => {
  /** Pushed in by the bridge from the root's olas `themes.getAll` subscription. */
  const themeConfigs = signal<ThemeConfigRow[] | undefined>(undefined);

  const isOpen = signal(false);

  const isLoading = computed(() => ctx.deps.theme.isLoading());
  const currentThemeId = computed(() => ctx.deps.theme.current().id);
  const currentThemeName = computed(() => ctx.deps.theme.current().name);

  /**
   * Every theme the menu lists. Empty from the service means the read failed rather than
   * "no themes exist" — see the header — so the bundled built-ins stand in. Structurally
   * compatible by construction: `ThemeConfig` carries the `id` / `name` / `isBuiltIn` the
   * service's row type declares.
   */
  const listedThemes = computed<Array<{ id: string; name: string; isBuiltIn: boolean }>>(() => {
    const published = ctx.deps.theme.themes();
    if (published.length > 0) return published;
    return getBuiltInThemes().map((t) => ({ id: t.id, name: t.name, isBuiltIn: true }));
  });

  const builtIn = computed(() => listedThemes.value.filter((t) => t.isBuiltIn));
  const custom = computed(() => listedThemes.value.filter((t) => !t.isBuiltIn));

  /**
   * Theme id to its six preview swatches. Built-ins come from the bundled definitions; custom
   * themes need their stored `config`, which is why the query is read here. It is also the bridge's
   * re-render trigger: `getPreviewColors` is a function, so without this value the memoised view's
   * strips would freeze.
   */
  const previewMap = computed(() => {
    const map = new Map<string, string[]>();
    for (const t of getBuiltInThemes()) map.set(t.id, extractPreviewColors(t));
    const rows = themeConfigs.value;
    if (rows) {
      for (const t of rows) {
        if (!t.isBuiltIn && t.config && typeof t.config === 'object') {
          map.set(t.id, extractPreviewColors(t.config as unknown as ThemeConfig));
        }
      }
    }
    return map;
  });

  return {
    themeConfigs,

    isOpen,
    isLoading,
    currentThemeId,
    currentThemeName,
    builtIn,
    custom,
    previewMap,

    openMenu: () => isOpen.set(true),
    closeMenu: () => isOpen.set(false),

    getPreviewColors(themeId: string): string[] {
      return previewMap.value.get(themeId) || extractPreviewColors(getDefaultTheme(themeId));
    },

    /**
     * Closes **only** on success — a rejected write leaves the menu open on the theme the user
     * picked, which is the more useful outcome. The failure is logged and nothing is toasted.
     */
    async handleThemeSelect(themeId: string): Promise<void> {
      try {
        await ctx.deps.theme.setActiveTheme(themeId);
        isOpen.set(false);
      } catch (error) {
        ctx.deps.log.error('Failed to set theme', error);
      }
    },

    handleOpenEditor(): void {
      isOpen.set(false);
      ctx.deps.drawer.open('theme-editor');
    }
  };
});
