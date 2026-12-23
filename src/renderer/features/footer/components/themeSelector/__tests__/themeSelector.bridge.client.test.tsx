/**
 * The theme selector bridge. `ThemeSelectorView` is `memo()`-wrapped and receives
 * `getPreviewColors`, a **function**. The palette configs land *after* the menu has painted, which
 * is exactly the window a stable function identity swallows.
 *
 * The configs come from the root's olas `themes.getAll` subscription. This test controls WHEN they
 * land with a **deferred fetcher**: the fetch stays pending until `deliverConfigs` resolves it, so
 * "arrives later" (the whole seam) is expressible. `getActive` / `getActiveThemeId` are the root's
 * other two theme subscriptions and just settle.
 *
 * What the cases guard:
 *
 * 1. `use(api.previewMap)`. Reading `api.previewMap.value` instead means no subscription: the
 *    arrival never reaches React and the custom theme keeps the fallback palette for as long as
 *    the menu stays open ("repaints the strips when the configs land").
 * 2. `previewMap` in the `useMemo` dependency list. Without it the bridge re-renders, the memo
 *    hands back the previous object, and `memo()` bails out. Same case.
 * 3. `getPreviewColors` is passed straight through, not wrapped, and the cases stay green. The
 *    wrapping rule of `AppMenuDrawer` does not apply: this view receives one `controller` object,
 *    and the api method reads the live signal on each call. A fresh object is the whole
 *    requirement; the wrapping is defensive.
 * 4. The click-outside listener is `'mousedown'`, not `'click'`, which is why that case uses
 *    `fireEvent.mouseDown`.
 *
 * `deps.theme` is the **real** `themeService`, driven through `publishThemeList` /
 * `publishCurrentTheme` / `registerThemeCommands` exactly as `ServiceBridge` drives it.
 */
import {
  __resetServicesForTest,
  publishCurrentTheme,
  publishThemeIsLoading,
  publishThemeList,
  registerDrawerCommands,
  registerThemeCommands
} from '@renderer/platform/services';
import { DEFAULT_THEME_VALUES, getDefaultTheme } from '@renderer/theme/defaults';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { getAllState } = vi.hoisted(() => ({
  getAllState: {
    /** Resolves the root's pending `themes.getAll` fetch: the test decides when configs land. */
    resolve: null as ((rows: Array<Record<string, unknown>>) => void) | null
  }
}));

vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    themes: {
      // The root subscribes to all three at construction. `getAll` is a deferred the test
      // resolves via `deliverConfigs`; the other two just settle so `waitForIdle` can drain.
      getAll: {
        query: () =>
          new Promise<Array<Record<string, unknown>>>((res) => {
            getAllState.resolve = res;
          })
      },
      getActive: { query: async () => null },
      getActiveThemeId: { query: async () => null }
    }
  }
}));

import { ThemeSelector } from '@renderer/features/footer/components/themeSelector/index';

const DARK = getDefaultTheme('monghoul-dark');

/** Resolve the root's pending `themes.getAll` fetch and let olas propagate it into React. */
async function deliverConfigs(rows: Array<Record<string, unknown>>) {
  await act(async () => {
    getAllState.resolve?.(rows);
    await Promise.resolve();
  });
}

const customRow = (id: string, background: string) => ({
  id,
  name: id,
  isBuiltIn: false,
  config: { ...DEFAULT_THEME_VALUES, id, colors: { ...DEFAULT_THEME_VALUES.colors, background } }
});

const SUMMARIES = [
  { id: 'monghoul-dark', name: 'Monghoul Dark', isBuiltIn: true },
  { id: 'custom-abc', name: 'My Custom', isBuiltIn: false }
];

function renderSelector(opts: { isLoading?: boolean; themes?: typeof SUMMARIES } = {}) {
  const harness = testHarness();
  // What `ServiceBridge` publishes for `ThemeProvider`.
  publishCurrentTheme(DARK);
  publishThemeList(opts.themes ?? SUMMARIES);
  publishThemeIsLoading(opts.isLoading ?? false);
  const setActiveTheme = vi.fn(async (_id: string) => {});
  registerThemeCommands({
    setActiveTheme,
    refreshThemes: vi.fn(async () => {}),
    previewTheme: vi.fn()
  });
  const open = vi.fn();
  registerDrawerCommands({ open, close: vi.fn(), toggle: vi.fn() });

  render(<ThemeSelector />, { wrapper: harness.wrapper });
  return { setActiveTheme, open };
}

const themeButton = () => screen.getByTestId('footer-theme-btn');
const openMenu = () => fireEvent.click(themeButton());
const rowFor = (name: string) => screen.getByRole('option', { name: new RegExp(name) });
/** The first swatch of a row's palette strip — where a frozen `getPreviewColors` shows. */
const firstSwatch = (name: string) =>
  rowFor(name).querySelector<HTMLElement>('.w-3') as HTMLElement;

beforeEach(() => {
  __resetServicesForTest();
  getAllState.resolve = null;
});

afterEach(() => {
  // Unmount first — see `footer.bridge.client.test.tsx`'s `afterEach` for the full reasoning.
  // `__resetServicesForTest()` writes `currentTheme`, `themeList` and `themeIsLoading`, which
  // is exactly what this selector subscribes to, so resetting them under a mounted tree is a
  // React update outside `act`. RTL's auto-cleanup runs after this hook, not before it.
  cleanup();
  __resetServicesForTest();
});

describe('ThemeSelector bridge — the palette strips', () => {
  it('repaints the strips when the configs land after the menu opened', async () => {
    renderSelector();
    openMenu();

    // Before the round trip: a custom theme has no stored config yet, so it falls back to
    // `DEFAULT_THEME_VALUES`.
    expect(firstSwatch('My Custom')).toHaveStyle({
      backgroundColor: DEFAULT_THEME_VALUES.colors.background as string
    });

    await deliverConfigs([customRow('custom-abc', '#010203')]);

    // Fails with the `previewMap` subscription removed, and with `previewMap` dropped from
    // the bridge's `useMemo` deps: still the fallback colour.
    expect(firstSwatch('My Custom')).toHaveStyle({ backgroundColor: '#010203' });
  });

  it('has built-in strips before any query has run', () => {
    // The built-ins come from the bundled definitions, so the menu is never blank.
    renderSelector();
    openMenu();

    expect(firstSwatch('Monghoul Dark')).toHaveStyle({
      backgroundColor: DARK.colors.background as string
    });
  });
});

describe('ThemeSelector bridge — the menu', () => {
  it('shows the configs the root already fetched as soon as it opens', async () => {
    // There is no `enabled: isOpen` gate: the root keeps `themes.getAll`
    // subscribed from app start, so a config that landed before the menu opened is present
    // on the very first paint of the strips.
    renderSelector();
    await deliverConfigs([customRow('custom-abc', '#010203')]);

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    openMenu();

    expect(screen.getByRole('listbox')).toBeInTheDocument();
    expect(firstSwatch('My Custom')).toHaveStyle({ backgroundColor: '#010203' });
  });

  it('positions itself above the button', () => {
    // `menuPos` is the bridge's, computed from a `getBoundingClientRect` a controller
    // cannot reach. jsdom reports a zero rect, so this pins the arithmetic, not a layout.
    renderSelector();
    vi.spyOn(themeButton(), 'getBoundingClientRect').mockReturnValue({
      top: 700,
      right: 900
    } as DOMRect);

    openMenu();

    expect(screen.getByRole('listbox')).toHaveStyle({
      bottom: `${window.innerHeight - 700 + 4}px`,
      right: `${window.innerWidth - 900}px`
    });
  });

  it('toggles shut on a second click', () => {
    renderSelector();
    openMenu();

    openMenu();

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('closes on Escape', () => {
    renderSelector();
    openMenu();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('closes on a mousedown outside, and stays open for one inside', () => {
    renderSelector();
    openMenu();

    fireEvent.mouseDown(screen.getByRole('listbox'));
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    fireEvent.mouseDown(themeButton());
    expect(screen.getByRole('listbox')).toBeInTheDocument();

    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('has no listeners left once closed', () => {
    // Attached only while open — an Escape that closes nothing must not be swallowed by a
    // detached handler either.
    renderSelector();
    openMenu();
    fireEvent.keyDown(document, { key: 'Escape' });

    fireEvent.mouseDown(document.body);

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});

describe('ThemeSelector bridge — the button', () => {
  it('is disabled while ThemeProvider is still resolving', () => {
    renderSelector({ isLoading: true, themes: [] });
    expect(themeButton()).toBeDisabled();
  });

  it('is enabled once loading clears, even with an empty list', () => {
    // The deliberate non-adoption of `ThemeService`'s OR-guard (see the controller header):
    // an errored `themes.getAll` leaves the list empty, and disabling here would take the
    // "Customize Themes…" escape hatch with it.
    renderSelector({ isLoading: false, themes: [] });

    expect(themeButton()).not.toBeDisabled();
    openMenu();
    expect(screen.getByRole('button', { name: /Customize Themes/ })).toBeInTheDocument();
  });
});

describe('ThemeSelector bridge — the writes reach their services', () => {
  it('selects a theme through ThemeProvider and closes', async () => {
    const { setActiveTheme } = renderSelector();
    openMenu();

    await act(async () => {
      fireEvent.click(rowFor('Monghoul Dark'));
    });

    expect(setActiveTheme).toHaveBeenCalledWith('monghoul-dark');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('opens the theme-editor drawer', () => {
    const { open } = renderSelector();
    openMenu();

    fireEvent.click(screen.getByRole('button', { name: /Customize Themes/ }));

    expect(open).toHaveBeenCalledWith('theme-editor');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});
