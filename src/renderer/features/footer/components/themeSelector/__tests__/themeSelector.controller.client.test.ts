/**
 * Controller tests on the olas harness, with the real built-in theme definitions throughout. The
 * controller does not import `extractPreviewColors` from the view, so nothing needs mocking.
 *
 * Two groups of cases live elsewhere:
 *
 * - the four hover handlers and `extractPreviewColors` → `themeSelector.helpers.client.test.ts`,
 *   because the bridge owns the handlers but their bodies are pure;
 * - the refs, `menuPos` and the Escape/click-outside listeners → the bridge, covered by
 *   `themeSelector.bridge.client.test.tsx`.
 *
 * The fake `deps.theme` reads signals, so flipping them *after* construction proves the label and
 * the two lists track `ThemeProvider` instead of snapshotting it, the failure mode being a
 * footer permanently labelled "Default".
 */
import { signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  type ThemeConfigRow,
  themeSelectorController
} from '@renderer/features/footer/components/themeSelector/themeSelector.controller';
import { DEFAULT_THEME_VALUES, getDefaultTheme } from '@renderer/theme/defaults';
import type { ThemeConfig } from '@renderer/theme/types';
import { describe, expect, it, vi } from 'vitest';

const DARK = getDefaultTheme('monghoul-dark');
const LIGHT = getDefaultTheme('monghoul-light');

type Summary = { id: string; name: string; isBuiltIn: boolean };

const SUMMARIES: Summary[] = [
  { id: 'monghoul-dark', name: 'Monghoul Dark', isBuiltIn: true },
  { id: 'monghoul-light', name: 'Monghoul Light', isBuiltIn: true },
  { id: 'custom-abc', name: 'My Custom', isBuiltIn: false }
];

/** A stored custom theme, as `themes.getAll` returns it: `config` is a JSON column. */
const customRow = (id: string, colors: Record<string, string>): ThemeConfigRow => ({
  id,
  isBuiltIn: false,
  config: { ...DEFAULT_THEME_VALUES, id, colors } as unknown as ThemeConfig
});

interface SetupOptions {
  current?: ThemeConfig;
  themes?: Summary[];
  isLoading?: boolean;
  setActiveTheme?: (themeId: string) => Promise<void>;
}

function setup(opts: SetupOptions = {}) {
  const current = signal<ThemeConfig>(opts.current ?? DARK);
  const themes = signal<Summary[]>(opts.themes ?? SUMMARIES);
  const isLoading = signal(opts.isLoading ?? false);
  const setActiveTheme = vi.fn(opts.setActiveTheme ?? (async (_id: string) => {}));
  const open = vi.fn((_id: string) => {});
  const logError = vi.fn();

  const deps = {
    theme: {
      current: () => current.value,
      themes: () => themes.value,
      isLoading: () => isLoading.value,
      setActiveTheme,
      refreshThemes: vi.fn(async () => {}),
      previewTheme: vi.fn()
    },
    drawer: { isOpen: () => false, openDrawers: () => [], open, close: vi.fn() },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: logError },
    now: () => 0
  } as unknown as Record<string, unknown>;

  const c = createTestController(themeSelectorController, {
    deps: deps as never,
    props: undefined
  });

  return { c, current, themes, isLoading, setActiveTheme, open, logError };
}

describe('themeSelectorController — initial state', () => {
  it('starts with the menu closed', () => {
    const { c } = setup();
    expect(c.api.isOpen.value).toBe(false);
    c.dispose();
  });

  it('labels the button from the active theme', () => {
    const { c } = setup();
    expect(c.api.currentThemeId.value).toBe('monghoul-dark');
    expect(c.api.currentThemeName.value).toBe(DARK.name);
    c.dispose();
  });

  /**
   * `DEFAULT_THEME_VALUES` / `[]` / `true` are exactly what a React consumer mounted at the same
   * moment sees, and the label and the flag say so. The LISTS do not: an empty published list falls
   * back to the bundled built-ins, because `themes.getAll` always includes them, so empty means the
   * read failed rather than "no themes exist". Unobservable during the load itself, since
   * `isLoading` disables the button.
   */
  it('reads ThemeProvider’s own pre-load values, with the built-ins standing in', () => {
    const { c } = setup({ current: DEFAULT_THEME_VALUES, themes: [], isLoading: true });

    expect(c.api.currentThemeName.value).toBe('Default');
    expect(c.api.isLoading.value).toBe(true);
    // The bundled definitions, every one of them built-in — so the custom list stays empty and
    // the menu is never blank.
    expect(c.api.builtIn.value.length).toBeGreaterThan(0);
    expect(c.api.builtIn.value.every((t) => t.isBuiltIn)).toBe(true);
    expect(c.api.builtIn.value.map((t) => t.id)).toContain('monghoul-dark');
    expect(c.api.custom.value).toEqual([]);

    c.dispose();
  });

  /**
   * A failing `themes.getAll` must not leave the button enabled over an empty menu, so that the app
   * looks like it has no themes, with no message and no retry. The list cannot legitimately be
   * empty (`themesModel.getAll` always includes the built-ins), so empty is treated as failed and
   * the bundled definitions stand in. The escape hatch matters as much as the themes: "Customize
   * Themes…" lives in the same menu.
   */
  it('lists the bundled built-ins when the settled read came back empty', () => {
    const { c } = setup({ themes: [], isLoading: false });

    expect(c.api.isLoading.value).toBe(false);
    expect(c.api.builtIn.value.map((t) => t.id)).toContain('monghoul-dark');
    expect(c.api.builtIn.value.map((t) => t.id)).toContain('monghoul-light');
    // A custom theme is exactly what a failed read cannot tell us about, so none is claimed.
    expect(c.api.custom.value).toEqual([]);
    // The strips still render: `previewMap` seeds itself from the same bundled definitions.
    expect(c.api.getPreviewColors('monghoul-dark').length).toBeGreaterThan(0);

    c.dispose();
  });

  it('splits built-in from custom themes', () => {
    const { c } = setup();

    expect(c.api.builtIn.value.map((t) => t.id)).toEqual(['monghoul-dark', 'monghoul-light']);
    expect(c.api.custom.value.map((t) => t.id)).toEqual(['custom-abc']);

    c.dispose();
  });
});

describe('themeSelectorController — the theme values are live', () => {
  it('follows the active theme', () => {
    const { c, current } = setup();

    current.set(LIGHT);

    expect(c.api.currentThemeId.value).toBe('monghoul-light');
    expect(c.api.currentThemeName.value).toBe(LIGHT.name);
    c.dispose();
  });

  it('follows the list arriving after construction', () => {
    // The Footer is built during app start; `themes.getAll` resolves later.
    const { c, themes } = setup({ themes: [] });
    expect(c.api.custom.value).toEqual([]);

    themes.set(SUMMARIES);

    expect(c.api.builtIn.value).toHaveLength(2);
    expect(c.api.custom.value).toHaveLength(1);
    c.dispose();
  });

  it('follows isLoading, and reads it alone', () => {
    // Deliberately *not* OR-ed with `themes().length === 0` (see the controller header):
    // an errored `getAll` leaves the list empty, and the guard would disable this button
    // permanently along with the "Customize Themes…" escape hatch.
    const { c, isLoading, themes } = setup({ isLoading: true, themes: [] });
    expect(c.api.isLoading.value).toBe(true);

    isLoading.set(false);

    expect(c.api.isLoading.value).toBe(false);
    expect(themes.value).toEqual([]);
    c.dispose();
  });
});

describe('themeSelectorController — the menu', () => {
  it('opens and closes', () => {
    const { c } = setup();

    c.api.openMenu();
    expect(c.api.isOpen.value).toBe(true);

    c.api.closeMenu();
    expect(c.api.isOpen.value).toBe(false);

    c.dispose();
  });
});

describe('themeSelectorController — preview colours', () => {
  it('has every built-in theme’s strip before the query has ever run', () => {
    // The configs query is gated on `isOpen`, so this is what the first paint of the menu
    // shows.
    const { c } = setup();

    expect(c.api.previewMap.value.has('monghoul-dark')).toBe(true);
    expect(c.api.getPreviewColors('monghoul-dark')).toEqual([
      DARK.colors.background,
      DARK.colors.backgroundSecondary,
      DARK.colors.primary,
      DARK.colors.secondary,
      DARK.colors.foreground,
      DARK.colors.error
    ]);

    c.dispose();
  });

  it('adds custom themes when the bridge pushes the configs', () => {
    const { c } = setup();
    // Before: the fallback, which is `DEFAULT_THEME_VALUES` for an unknown id.
    expect(c.api.getPreviewColors('custom-abc')[0]).toBe(DEFAULT_THEME_VALUES.colors.background);

    c.api.themeConfigs.set([customRow('custom-abc', { background: '#010203' })]);

    expect(c.api.getPreviewColors('custom-abc')[0]).toBe('#010203');
    c.dispose();
  });

  it('ignores rows that are built-in or carry no config object', () => {
    // The server returns built-ins in the same list, and `config` is a JSON column that can be
    // null.
    const { c } = setup();

    c.api.themeConfigs.set([
      { id: 'monghoul-dark', isBuiltIn: true, config: { colors: { background: '#ffffff' } } },
      { id: 'custom-null', isBuiltIn: false, config: null },
      { id: 'custom-string', isBuiltIn: false, config: 'nonsense' }
    ]);

    // The built-in row did not overwrite the bundled definition…
    expect(c.api.getPreviewColors('monghoul-dark')[0]).toBe(DARK.colors.background);
    // …and neither malformed row landed in the map.
    expect(c.api.previewMap.value.has('custom-null')).toBe(false);
    expect(c.api.previewMap.value.has('custom-string')).toBe(false);

    c.dispose();
  });

  it('falls back to the default theme for an id it has never seen', () => {
    const { c } = setup();
    expect(c.api.getPreviewColors('who-knows')).toHaveLength(6);
    c.dispose();
  });
});

describe('themeSelectorController — selecting a theme', () => {
  it('applies it and closes the menu', async () => {
    const { c, setActiveTheme } = setup();
    c.api.openMenu();

    await c.api.handleThemeSelect('monghoul-light');

    expect(setActiveTheme).toHaveBeenCalledWith('monghoul-light');
    expect(c.api.isOpen.value).toBe(false);
    c.dispose();
  });

  it('leaves the menu open and logs when the write fails', async () => {
    // No toast, and the menu stays up on the theme the user picked rather than closing as if it had
    // worked.
    const { c, logError } = setup({
      setActiveTheme: async () => {
        throw new Error('sidecar down');
      }
    });
    c.api.openMenu();

    await c.api.handleThemeSelect('monghoul-light');

    expect(c.api.isOpen.value).toBe(true);
    expect(logError).toHaveBeenCalledWith('Failed to set theme', expect.any(Error));
    c.dispose();
  });
});

describe('themeSelectorController — the editor link', () => {
  it('closes the menu and opens the theme-editor drawer', () => {
    const { c, open } = setup();
    c.api.openMenu();

    c.api.handleOpenEditor();

    expect(c.api.isOpen.value).toBe(false);
    expect(open).toHaveBeenCalledWith('theme-editor');
    c.dispose();
  });
});
