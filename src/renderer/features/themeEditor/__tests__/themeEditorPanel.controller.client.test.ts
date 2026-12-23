/**
 * The olas harness with a plain `deps` object. `applyThemeToDocument` and `validateTheme` run for
 * real: the first is observable through `document.documentElement.style`, which is a stronger
 * assertion than "the spy was called", and the second is a pure function whose output is the thing
 * worth checking.
 *
 * Four mechanics worth knowing before changing anything here:
 *
 * 1. **The fakes read signals**, so flipping `openDrawers` or the current theme *after*
 *    construction is what proves the controller tracks them rather than snapshotting.
 * 2. **`previewTheme` writes `current`**, exactly as `ThemeProvider` does
 *    (`setCurrentTheme(theme)` on a preview, flag-only on `null`). That is what makes the "a
 *    preview must not re-run the reset effect" test real, and that effect is the one place that
 *    could silently eat a user's unsaved draft.
 * 3. **olas effects are synchronous**: a signal write re-runs its readers before `set` returns,
 *    so no `flush()` is needed anywhere below.
 * 4. **The mutations' `onSuccess` is fire-and-forget** and so is what it calls; a test that wants
 *    to observe an invalidation must not expect `handleSave` to have waited for it. See "write
 *    fan-out".
 *
 * The fork happens in `handleCustomizeTheme` (eager, at entry), so the fork suite lives under
 * "customize". Delete asks `deps.confirm` on every path, Back asks it when dirty, import and
 * export failures toast, and the Adjust sliders, undo/redo and hold-to-compare each have a suite
 * of their own.
 *
 * Not represented here, deliberately: what `deps.theme.refreshThemes()` does on the React side.
 * The three theme reads are olas-owned, so a write's whole refresh is `refreshThemes()` (which
 * refetches all three via `ThemeProvider`). `setActiveTheme` and `refreshThemes` are
 * `ThemeProvider`'s, so a green suite here says nothing about them. The bridge's Cmd+S and Ctrl+Z
 * listeners have their own file.
 */
import { signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import type { DrawerId } from '@renderer/contexts/drawerContext';
import { themeEditorPanelController } from '@renderer/features/themeEditor/themeEditorPanel.controller';
import {
  GENERATE_FORM_DEFAULTS,
  type GenerateFormState
} from '@renderer/features/themeEditor/themeEditorPanel.types';
import { applyThemeAdjustments, ZERO_ADJUSTMENTS } from '@renderer/theme/adjustments';
import { DEFAULT_THEME_VALUES, getDefaultTheme } from '@renderer/theme/defaults';
import type { ThemeSeed } from '@renderer/theme/generate';
import type { ThemeConfig } from '@renderer/theme/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DARK_THEME: ThemeConfig = {
  id: 'monghoul-dark',
  name: 'Monghoul Dark',
  isBuiltIn: true,
  version: 2,
  colors: {
    primary: '#6366f1',
    secondary: '#818cf8',
    background: '#0f0f0f',
    foreground: '#e5e5e5'
  },
  fonts: {
    family: 'Inter',
    sizes: { xs: '11px', sm: '12px', base: '13px', lg: '14px', xl: '16px' }
  },
  monaco: { source: 'preset', presetName: 'vs-dark' }
};

const CUSTOM_THEME: ThemeConfig = {
  id: 'custom-abc123',
  name: 'My Custom',
  isBuiltIn: false,
  version: 2,
  colors: {
    primary: '#ff0000',
    secondary: '#00ff00',
    background: '#111111',
    foreground: '#eeeeee'
  },
  fonts: {
    family: 'Fira Code',
    sizes: { xs: '11px', sm: '12px', base: '13px', lg: '14px', xl: '16px' }
  },
  monaco: { source: 'preset', presetName: 'vs-dark' }
};

/**
 * What the New theme form hands over. It is a SEED, not a theme: the controller builds the
 * theme from it (`buildThemeFromSeed`) so the Generate button and the live preview cannot
 * produce two different themes from one set of colours.
 */
const SEED: ThemeSeed = {
  brand: '#ff0000',
  base: 'dark',
  style: 'balanced',
  harmony: 'auto',
  temperature: 'brand',
  highContrast: false,
  background: '',
  foreground: '',
  accent: ''
};

/** The real built-in both delete paths apply. `DARK_THEME` above is a fixture with the same id. */
const FALLBACK = getDefaultTheme('monghoul-dark');

/** `deps.now()` is fixed so `custom-${now.toString(36)}` is a known string. */
const NOW = 1_800_000_000_000;
const NOW_ID = `custom-${NOW.toString(36)}`;

const IMPORTED_JSON = JSON.stringify({
  name: 'Imported Theme',
  colors: { primary: '#aabbcc', secondary: '#112233', background: '#000', foreground: '#fff' }
});

/** What `applyThemeToDocument` actually wrote — the observable half of a revert. */
const appliedPrimary = (): string =>
  document.documentElement.style.getPropertyValue('--color-primary');

interface SetupOptions {
  /** Which drawers are open at construction. Defaults to none, as the app starts. */
  openDrawers?: DrawerId[];
  /** What `ThemeProvider` says is active. */
  current?: ThemeConfig;
  themes?: Array<{ id: string; name: string; isBuiltIn: boolean }>;
  themeIsLoading?: boolean;
  /** What `system.readFile` returns for an import. */
  fileContent?: string;
  /** What `themes.getAll` returns — the import path's name de-dupe reads it. */
  existingThemes?: Array<{ id: string; name: string }>;
}

function setup(opts: SetupOptions = {}) {
  const openDrawers = signal<DrawerId[]>(opts.openDrawers ?? []);
  const current = signal<ThemeConfig>(opts.current ?? DARK_THEME);
  const themeList = signal(opts.themes ?? []);
  const themeIsLoading = signal(opts.themeIsLoading ?? false);

  /**
   * Mirrors `ThemeProvider.previewTheme`: a theme replaces `currentTheme` (and the
   * CSS vars, which the controller's own `applyThemeToDocument` calls cover), while
   * `null` only clears the suppression flag — it deliberately restores nothing.
   */
  const previewTheme = vi.fn((theme: ThemeConfig | null) => {
    if (theme) current.set(theme);
  });
  const setActiveTheme = vi.fn(async (_themeId: string) => {});
  const refreshThemes = vi.fn(async () => {});

  const theme = {
    current: () => current.value,
    themes: () => themeList.value,
    isLoading: () => themeIsLoading.value,
    setActiveTheme,
    refreshThemes,
    previewTheme
  };

  const drawer = {
    isOpen: (id: DrawerId) => openDrawers.value.includes(id),
    openDrawers: () => openDrawers.value,
    open: vi.fn((_id: DrawerId) => {}),
    close: vi.fn((_id: DrawerId) => {})
  };

  const trpc = {
    themes: {
      getAll: { query: vi.fn(async () => opts.existingThemes ?? []) },
      create: { mutate: vi.fn(async (_vars: unknown) => ({ id: 'created' })) },
      update: { mutate: vi.fn(async (_vars: unknown) => ({ success: true })) },
      delete: { mutate: vi.fn(async (_themeId: string) => ({ success: true })) },
      /** The Undo's conditional activation. It answers with the theme it activated. */
      setActiveIf: {
        mutate: vi.fn(
          async (vars: {
            themeId: string;
            expectedActiveId: string;
          }): Promise<
            | { applied: true; theme: { id: string; config: unknown } }
            | { applied: false; reason: 'changed' | 'missing' }
          > => ({
            applied: true,
            theme: {
              id: vars.themeId,
              config: vars.themeId === DARK_THEME.id ? DARK_THEME : CUSTOM_THEME
            }
          })
        )
      }
    },
    system: {
      writeFile: { mutate: vi.fn(async (_vars: { grant: string; content: string }) => undefined) },
      readFile: {
        query: vi.fn(async (_vars: { grant: string }) => ({
          content: opts.fileContent ?? IMPORTED_JSON
        }))
      }
    }
  };

  /** The host dialogs answer the picked path with its grant. */
  type Picked = { path: string; grant: string } | null;
  const dialog = {
    openFileGrant: vi.fn(
      async (_fileType: string): Promise<Picked> => ({ path: '/in/theme.json', grant: 'g-read' })
    ),
    openDirectory: vi.fn(async (): Promise<string | null> => null),
    saveFileGrant: vi.fn(
      async (_fileType: string, _defaultName: string): Promise<Picked> => ({
        path: '/out/theme.json',
        grant: 'g-write'
      })
    )
  };

  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

  const toast = {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn()
  };
  const confirm = { ask: vi.fn(async (_request: { message: string }) => true) };

  const deps = {
    trpc,
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals: { close: vi.fn(), closeAll: vi.fn() },
    confirm,
    keybindings: {} as never,
    drawer,
    features: {} as never,
    theme,
    diagnostics: {} as never,
    clipboard: {} as never,
    dialog,
    formatter: {} as never,
    opener: {} as never,
    updater: {} as never,
    platform: { isMac: () => true, reload: vi.fn() },
    health: {} as never,
    log,
    now: () => NOW
  } as unknown as Record<string, unknown>;

  const c = createTestController(themeEditorPanelController, {
    deps: deps as never,
    props: undefined as never
  });

  return {
    c,
    confirm,
    toast,
    openDrawers,
    current,
    themeList,
    themeIsLoading,
    theme,
    drawer,
    trpc,
    dialog,
    log,
    open: () => openDrawers.set([...openDrawers.value, 'theme-editor']),
    close: () => openDrawers.set(openDrawers.value.filter((d) => d !== 'theme-editor'))
  };
}

/** The state a dirty refine session is in — the precondition of half the suite. */
function dirtySession(s: ReturnType<typeof setup>, base: ThemeConfig = CUSTOM_THEME) {
  s.c.api.handleCustomizeTheme(base);
  s.c.api.handleThemeChange({ ...base, name: 'Changed' });
}

beforeEach(() => {
  // `applyThemeToDocument` writes to the real document, which outlives a test.
  document.documentElement.style.cssText = '';
  window.confirm = vi.fn(() => true);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('themeEditorPanelController — initial state', () => {
  it('starts with choose step, no editing theme, and idle save status', () => {
    const { c } = setup();

    expect(c.api.step.value).toBe('choose');
    expect(c.api.editingTheme.value).toBeNull();
    expect(c.api.saveStatus.value).toBe('idle');
    expect(c.api.isDirty.value).toBe(false);
    expect(c.api.isNewTheme.value).toBe(false);
    expect(c.api.forkedFromName.value).toBeNull();
    expect(c.api.adjustments.value).toEqual(ZERO_ADJUSTMENTS);
    expect(c.api.canUndo.value).toBe(false);
    expect(c.api.canRedo.value).toBe(false);
    expect(c.api.themeName.value).toBe('');

    c.dispose();
  });

  it('exposes the current theme id from `deps.theme`', () => {
    const { c } = setup();
    expect(c.api.currentThemeId.value).toBe('monghoul-dark');
    c.dispose();
  });

  it('reflects panel open state from `deps.drawer`', () => {
    const closed = setup();
    expect(closed.c.api.isOpen.value).toBe(false);
    closed.c.dispose();

    const opened = setup({ openDrawers: ['theme-editor'] });
    expect(opened.c.api.isOpen.value).toBe(true);
    opened.c.dispose();
  });

  it('ignores a different drawer being open', () => {
    const { c } = setup({ openDrawers: ['app-menu'] });
    expect(c.api.isOpen.value).toBe(false);
    c.dispose();
  });
});

describe('themeEditorPanelController — open and close', () => {
  it('resets state when the panel opens', () => {
    const s = setup();
    dirtySession(s);
    s.c.api.isNewTheme.set(true);
    s.c.api.forkedFromName.set('Somewhere');
    expect(s.c.api.step.value).toBe('refine');
    expect(s.c.api.canUndo.value).toBe(true);

    s.open();

    expect(s.c.api.isOpen.value).toBe(true);
    expect(s.c.api.step.value).toBe('choose');
    expect(s.c.api.editingTheme.value).toBeNull();
    expect(s.c.api.isDirty.value).toBe(false);
    expect(s.c.api.saveStatus.value).toBe('idle');
    expect(s.c.api.isNewTheme.value).toBe(false);
    expect(s.c.api.forkedFromName.value).toBeNull();
    expect(s.c.api.adjustments.value).toEqual(ZERO_ADJUSTMENTS);
    expect(s.c.api.canUndo.value).toBe(false);
    expect(s.c.api.canRedo.value).toBe(false);

    s.c.dispose();
  });

  it('snapshots whatever theme was active at the moment it opened', async () => {
    const s = setup({ current: CUSTOM_THEME });
    s.open();
    // Edit, then back out: the revert must reach for the open-time snapshot.
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    s.c.api.handleThemeChange({ ...CUSTOM_THEME, name: 'Tweaked' });
    s.theme.previewTheme.mockClear();

    await s.c.api.handleBack();

    expect(s.theme.previewTheme).toHaveBeenCalledWith(
      expect.objectContaining({ id: CUSTOM_THEME.id })
    );
    s.c.dispose();
  });

  it('re-snapshots on a *second* open, so a theme changed while closed wins', async () => {
    // The only live path through `originalTheme = deps.theme.current()` in the
    // reset effect: the construction seed is dead (nothing can reach it before the
    // first open), so without a *re*-open the assignment is deletable. Routine flow
    // from the next commit on — the Footer's `ThemeSelector` switches the active
    // theme without going anywhere near this panel.
    const s = setup();
    s.open();
    s.close();

    // The user picks a different theme from the footer while the panel is closed.
    s.current.set(CUSTOM_THEME);
    s.open();

    s.c.api.handleCustomizeTheme(DARK_THEME);
    s.c.api.handleThemeChange({ ...DARK_THEME, name: 'Tweaked' });
    s.theme.previewTheme.mockClear();

    await s.c.api.handleBack();

    // The new theme, not the one that was active at construction.
    expect(s.theme.previewTheme).toHaveBeenCalledWith(CUSTOM_THEME);
    s.c.dispose();
  });

  it('closes without confirmation when not dirty', async () => {
    const { c, theme, drawer, confirm: confirmFake } = setup({ openDrawers: ['theme-editor'] });

    await c.api.handleClose();

    expect(confirmFake.ask).not.toHaveBeenCalled();
    expect(theme.previewTheme).toHaveBeenCalledWith(null);
    expect(drawer.close).toHaveBeenCalledWith('theme-editor');

    c.dispose();
  });

  it('asks for confirmation when dirty with an editing theme, then reverts the CSS', async () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    dirtySession(s);
    document.documentElement.style.cssText = '';

    await s.c.api.handleClose();

    // The app's own dialog, not `window.confirm`, which is an OS-chrome box that ignores the theme
    // being edited and blocks the webview.
    expect(s.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'You have unsaved changes. Close without saving?' })
    );
    // The real `applyThemeToDocument` ran, with the open-time snapshot.
    expect(appliedPrimary()).toBe(DARK_THEME.colors.primary);
    expect(s.drawer.close).toHaveBeenCalledWith('theme-editor');

    s.c.dispose();
  });

  it('does not close, revert or end preview when the user declines', async () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    dirtySession(s);
    s.confirm.ask.mockResolvedValueOnce(false);
    document.documentElement.style.cssText = '';
    s.theme.previewTheme.mockClear();

    await s.c.api.handleClose();

    expect(s.drawer.close).not.toHaveBeenCalled();
    // The guard precedes both the revert and the preview reset (point 2).
    expect(appliedPrimary()).toBe('');
    expect(s.theme.previewTheme).not.toHaveBeenCalled();

    s.c.dispose();
  });

  it('skips the confirm when dirty but there is no editing theme', async () => {
    // Reachable: the name input sets `isDirty` and `handleBack` nulls the draft.
    const s = setup({ openDrawers: ['theme-editor'] });
    s.c.api.isDirty.set(true);

    await s.c.api.handleClose();

    expect(s.confirm.ask).not.toHaveBeenCalled();
    expect(s.drawer.close).toHaveBeenCalledWith('theme-editor');
    s.c.dispose();
  });

  it('reverts the live preview to the original theme when the panel deactivates', () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    document.documentElement.style.cssText = '';
    s.theme.previewTheme.mockClear();

    // Deactivate (close button, or another drawer opened over it).
    s.close();

    expect(appliedPrimary()).toBe(DARK_THEME.colors.primary);
    expect(s.theme.previewTheme).toHaveBeenCalledWith(null);
    s.c.dispose();
  });

  it('restores the provider theme on deactivate, not only the CSS variables', () => {
    // The CSS half was already reverted and the other half was not, which is a state a user
    // could see: `useMonacoEditor` re-registers the editor's Monaco theme from
    // `ThemeProvider.currentTheme`, so generating a theme and closing without saving put the
    // chrome back and left the EDITOR painted in the theme the user backed out of.
    const s = setup({ openDrawers: ['theme-editor'] });
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    // By id, because `handleCustomizeTheme` previews a validated CLONE rather than the object.
    expect(s.theme.current().id).toBe(CUSTOM_THEME.id);

    s.close();

    expect(s.theme.current()).toBe(DARK_THEME);
    expect(s.theme.previewTheme).toHaveBeenCalledWith(DARK_THEME);
    s.c.dispose();
  });

  it('does not revert on a close it never saw an open for', () => {
    // The hook's `wasOpenRef` starts false, so a stack change that leaves this
    // drawer closed must not fire the revert.
    const s = setup();
    s.openDrawers.set(['app-menu']);
    s.openDrawers.set([]);

    expect(appliedPrimary()).toBe('');
    expect(s.theme.previewTheme).not.toHaveBeenCalled();
    s.c.dispose();
  });
});

describe('themeEditorPanelController — the effect dependency traps', () => {
  it('keeps the draft when a preview republishes the current theme', () => {
    // The reset effect reads `deps.theme.current()`, so its olas dependency set
    // includes the theme signal — which `previewTheme` moves on every keystroke.
    // Without the transition guard this wipes the user's unsaved work.
    const s = setup({ openDrawers: ['theme-editor'] });
    dirtySession(s);
    expect(s.c.api.step.value).toBe('refine');

    // A DB refetch landing, or another preview from the refine view.
    s.current.set({ ...CUSTOM_THEME, name: 'From the server' });

    expect(s.c.api.step.value).toBe('refine');
    expect(s.c.api.editingTheme.value).not.toBeNull();
    expect(s.c.api.isDirty.value).toBe(true);
    s.c.dispose();
  });

  it('keeps the draft when a second drawer opens over it', () => {
    // Opening the app menu with unsaved theme edits. `deps.drawer.isOpen` is an
    // accessor over the whole stack, so this is a stack change the reset effect can
    // see; the same guard is what makes it a no-op.
    const s = setup({ openDrawers: ['theme-editor'] });
    dirtySession(s);

    s.openDrawers.set(['theme-editor', 'app-menu']);

    expect(s.c.api.step.value).toBe('refine');
    expect(s.c.api.isDirty.value).toBe(true);
    expect(s.c.api.isOpen.value).toBe(true);
    s.c.dispose();
  });

  it('still resets on a genuine close-then-reopen', () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    dirtySession(s);

    s.close();
    s.open();

    expect(s.c.api.step.value).toBe('choose');
    expect(s.c.api.editingTheme.value).toBeNull();
    s.c.dispose();
  });

  it('keeps the draft when a slider drag republishes the current theme', () => {
    // The Adjust path previews on every move, so it hammers the same signal the reset
    // effect reads. One drag must not wipe its own draft.
    const s = setup({ openDrawers: ['theme-editor'] });
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);

    s.c.api.handleAdjustChange({ ...ZERO_ADJUSTMENTS, hue: 40 });
    s.c.api.handleAdjustChange({ ...ZERO_ADJUSTMENTS, hue: 80 });

    expect(s.c.api.step.value).toBe('refine');
    expect(s.c.api.editingTheme.value).not.toBeNull();
    expect(s.c.api.adjustments.value.hue).toBe(80);
    s.c.dispose();
  });
});

describe('themeEditorPanelController — apply', () => {
  it('paints immediately and persists the id, staying on the choose step', async () => {
    const s = setup({ openDrawers: ['theme-editor'] });

    await s.c.api.handleApplyTheme(CUSTOM_THEME);

    expect(appliedPrimary()).toBe(CUSTOM_THEME.colors.primary);
    expect(s.theme.setActiveTheme).toHaveBeenCalledWith(CUSTOM_THEME.id);
    expect(s.c.api.step.value).toBe('choose');
    expect(s.c.api.editingTheme.value).toBeNull();
    s.c.dispose();
  });

  it('ends preview mode AFTER the write settles, not before', async () => {
    // While preview mode is on, `setActiveTheme`'s refetch-driven re-apply is suppressed.
    // Ending preview first would let a stale refetch land over the instant paint. A DEFERRED
    // write is what pins settlement rather than mere call order.
    const s = setup({ openDrawers: ['theme-editor'] });
    let release!: () => void;
    s.theme.setActiveTheme.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve;
      })
    );

    const applying = s.c.api.handleApplyTheme(CUSTOM_THEME);
    expect(s.theme.previewTheme.mock.calls.some(([t]) => t === null)).toBe(false);

    release();
    await applying;
    expect(s.theme.previewTheme.mock.calls.some(([t]) => t === null)).toBe(true);
    s.c.dispose();
  });

  it('a stale Apply completion leaves a newer editing session alone', async () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    let release!: () => void;
    s.theme.setActiveTheme.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve;
      })
    );

    const applying = s.c.api.handleApplyTheme(CUSTOM_THEME);
    // The user moves on: customize and edit while the write is still in flight.
    s.c.api.handleCustomizeTheme(DARK_THEME);
    const fork = s.c.api.editingTheme.value as ThemeConfig;
    s.c.api.handleThemeChange({ ...fork, colors: { ...fork.colors, primary: '#454545' } });
    s.theme.previewTheme.mockClear();

    release();
    await applying;

    // The stale completion neither ends preview mode nor repaints anything over the draft.
    expect(s.theme.previewTheme).not.toHaveBeenCalled();
    expect(s.c.api.editingTheme.value?.colors.primary).toBe('#454545');
    expect(s.c.api.isDirty.value).toBe(true);
    s.c.dispose();
  });

  it('makes the applied theme the revert baseline, so closing keeps it', async () => {
    const s = setup({ openDrawers: ['theme-editor'] });

    await s.c.api.handleApplyTheme(CUSTOM_THEME);
    document.documentElement.style.cssText = '';
    s.close();

    // The deactivate revert reaches for the APPLIED theme, not the open-time one.
    expect(appliedPrimary()).toBe(CUSTOM_THEME.colors.primary);
    s.c.dispose();
  });

  it('restores the previous theme and toasts when the write fails', async () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    s.theme.setActiveTheme.mockRejectedValueOnce(new Error('db locked'));

    await s.c.api.handleApplyTheme(CUSTOM_THEME);

    expect(appliedPrimary()).toBe(DARK_THEME.colors.primary);
    expect(s.toast.error).toHaveBeenCalledWith('Failed to apply theme', { detail: 'db locked' });
    s.c.dispose();
  });

  /** The Undo the gallery click wanted and a toast could not carry until it had an action. */
  type ApplyToast = { action: { label: string; onClick: () => unknown } };
  const lastAction = (s: ReturnType<typeof setup>) =>
    (s.toast.success.mock.calls.at(-1)?.[1] as ApplyToast | undefined)?.action;

  it('toasts "Theme applied" with an Undo that applies the theme before it', async () => {
    const s = setup({ openDrawers: ['theme-editor'] });

    await s.c.api.handleApplyTheme(CUSTOM_THEME);

    expect(s.toast.success).toHaveBeenCalledTimes(1);
    expect(s.toast.success.mock.calls[0]?.[0]).toBe('Theme "My Custom" applied');
    const action = lastAction(s);
    expect(action?.label).toBe('Undo');

    await action?.onClick();
    // One conditional write: the theme before it, only while this apply is still the active one.
    expect(s.trpc.themes.setActiveIf.mutate).toHaveBeenCalledWith({
      themeId: DARK_THEME.id,
      expectedActiveId: CUSTOM_THEME.id
    });
    expect(appliedPrimary()).toBe(DARK_THEME.colors.primary);
    expect(s.theme.refreshThemes).toHaveBeenCalled();
    // The Undo is not offered again for itself.
    expect(s.toast.success).toHaveBeenCalledTimes(1);
    s.c.dispose();
  });

  it("a later apply stops the earlier toast's Undo: it does not put A over C", async () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    await s.c.api.handleApplyTheme(CUSTOM_THEME);
    const firstUndo = lastAction(s);
    const third = { ...CUSTOM_THEME, id: 'custom-third', name: 'Third' };
    await s.c.api.handleApplyTheme(third);

    await firstUndo?.onClick();

    expect(s.trpc.themes.setActiveIf.mutate).not.toHaveBeenCalled();
    expect(appliedPrimary()).toBe(third.colors.primary);
    s.c.dispose();
  });

  it('changes nothing when the sidecar says the theme was deleted or another window moved on', async () => {
    for (const reason of ['missing', 'changed'] as const) {
      const s = setup({ openDrawers: ['theme-editor'] });
      await s.c.api.handleApplyTheme(CUSTOM_THEME);
      s.trpc.themes.setActiveIf.mutate.mockResolvedValueOnce({ applied: false, reason });

      await lastAction(s)?.onClick();

      expect(appliedPrimary(), reason).toBe(CUSTOM_THEME.colors.primary);
      expect(s.theme.refreshThemes, reason).not.toHaveBeenCalled();
      s.c.dispose();
    }
  });

  it('a refine session started after the apply ends its Undo, before any paint or write', async () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    await s.c.api.handleApplyTheme(CUSTOM_THEME);
    const undo = lastAction(s);
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    const draft = s.c.api.editingTheme.value as ThemeConfig;
    s.c.api.handleThemeChange({ ...draft, colors: { ...draft.colors, primary: '#454545' } });

    // The toast goes with its Undo.
    expect(s.toast.dismiss).toHaveBeenCalledWith('theme-apply');
    expect(s.toast.success.mock.calls[0]?.[1]).toMatchObject({ key: 'theme-apply' });

    await undo?.onClick();

    expect(s.trpc.themes.setActiveIf.mutate).not.toHaveBeenCalled();
    // Nothing painted the theme before the apply over the draft.
    expect(appliedPrimary()).not.toBe(DARK_THEME.colors.primary);
    expect(s.c.api.editingTheme.value?.colors.primary).toBe('#454545');

    // Back leaves no draft, and the ended Undo stays ended.
    s.c.api.isDirty.set(false);
    await s.c.api.handleBack();
    await undo?.onClick();
    expect(s.trpc.themes.setActiveIf.mutate).not.toHaveBeenCalled();
    s.c.dispose();
  });

  it('says so when the Undo write fails, and paints nothing', async () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    await s.c.api.handleApplyTheme(CUSTOM_THEME);
    s.trpc.themes.setActiveIf.mutate.mockRejectedValueOnce(new Error('db locked'));

    await lastAction(s)?.onClick();

    expect(s.toast.error).toHaveBeenCalledWith('Failed to undo the theme change', {
      detail: 'db locked'
    });
    expect(appliedPrimary()).toBe(CUSTOM_THEME.colors.primary);
    s.c.dispose();
  });

  it('offers no Undo for a click on the theme already active, and one for another theme', async () => {
    const s = setup({ openDrawers: ['theme-editor'] });

    await s.c.api.handleApplyTheme(DARK_THEME);
    expect(s.toast.success).not.toHaveBeenCalled();

    await s.c.api.handleApplyTheme(CUSTOM_THEME);
    expect(s.toast.success).toHaveBeenCalledTimes(1);
    expect(lastAction(s)?.label).toBe('Undo');
    s.c.dispose();
  });

  it('offers no Undo when the write fails, and one when the next write works', async () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    s.theme.setActiveTheme.mockRejectedValueOnce(new Error('db locked'));

    await s.c.api.handleApplyTheme(CUSTOM_THEME);
    expect(s.toast.success).not.toHaveBeenCalled();
    expect(s.toast.error).toHaveBeenCalledWith('Failed to apply theme', { detail: 'db locked' });

    await s.c.api.handleApplyTheme(CUSTOM_THEME);
    expect(lastAction(s)?.label).toBe('Undo');
    s.c.dispose();
  });
});

// The colour filter and the recently used row.

describe('themeEditorPanelController — the colour fields', () => {
  it('names the fields the session changed, and none after a Revert', () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    expect(s.c.api.modifiedColorFields.value.colors.size).toBe(0);

    const draft = s.c.api.editingTheme.value as ThemeConfig;
    s.c.api.handleThemeChange({ ...draft, colors: { ...draft.colors, primary: '#123456' } });
    expect([...s.c.api.modifiedColorFields.value.colors]).toEqual(['primary']);

    s.c.api.handleRevert();
    expect(s.c.api.modifiedColorFields.value.colors.size).toBe(0);
    s.c.dispose();
  });

  it('keeps the recently used colours, newest first, across a close and an open', () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    s.c.api.handleColorUsed('#111111');
    s.c.api.handleColorUsed('#222222');
    s.c.api.handleColorUsed('#111111');
    expect(s.c.api.recentColors.value).toEqual(['#111111', '#222222']);

    s.close();
    expect(s.c.api.recentColors.value).toEqual(['#111111', '#222222']);
    s.c.dispose();
  });
});

// The New theme form's live preview.

describe('themeEditorPanelController — the live preview', () => {
  /** The form open, as it is whenever the preview can paint. */
  const openForm = (s: ReturnType<typeof setup>) =>
    s.c.api.handleGenerateFormChange({ ...GENERATE_FORM_DEFAULTS, open: true });

  it('paints the seed, and keeps the id and name of the ACTIVE theme while it does', () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    openForm(s);

    s.c.api.handlePreviewGenerated(SEED);

    // Painted: the document has the seed's colours, not the active theme's.
    expect(appliedPrimary()).not.toBe(DARK_THEME.colors.primary);
    expect(appliedPrimary()).toMatch(/^#/);
    /*
     * The identity does NOT move. `currentThemeId` draws the gallery's checkmark and a delete
     * compares against `deps.theme.current().id`, so a preview id would take the check off the
     * applied theme and put it back when the box is unchecked.
     */
    expect(s.c.api.currentThemeId.value).toBe(DARK_THEME.id);
    expect(s.current.value.name).toBe(DARK_THEME.name);
    s.c.dispose();
  });

  it('paints exactly what Generate would build from the same seed', () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    openForm(s);

    s.c.api.handlePreviewGenerated(SEED);
    const previewed = s.current.value;
    s.c.api.handleGenerateTheme(SEED);
    const draft = s.c.api.editingTheme.value as ThemeConfig;

    // One builder, two callers: what the user judged is what they get.
    expect(previewed.colors).toEqual(draft.colors);
    expect(previewed.palette).toEqual(draft.palette);
    // Only the identity differs: the draft is a new theme, the preview borrowed the active one.
    expect(draft.id).toBe(NOW_ID);
    expect(draft.name).toBe('My Theme');
    s.c.dispose();
  });

  it('puts the active theme back, and ends preview mode, on the take-down', () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    openForm(s);
    s.c.api.handlePreviewGenerated(SEED);

    s.c.api.handlePreviewGenerated(null);

    expect(appliedPrimary()).toBe(DARK_THEME.colors.primary);
    expect(s.theme.previewTheme).toHaveBeenLastCalledWith(null);
    s.c.dispose();
  });

  it('does nothing on a take-down when no preview is up', () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    openForm(s);

    s.c.api.handlePreviewGenerated(null);

    // The form asks for a take-down on every render where the box is off, including the first.
    expect(s.theme.previewTheme).not.toHaveBeenCalled();
    s.c.dispose();
  });

  it('leaves a refine session alone — the draft owns the paint', () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    const draftPrimary = appliedPrimary();

    // This is the unmount of the gallery after Generate or Customize: the view asks for a
    // take-down of a preview the session has already taken over.
    s.c.api.handlePreviewGenerated(null);
    expect(appliedPrimary()).toBe(draftPrimary);

    s.c.api.handlePreviewGenerated(SEED);
    expect(appliedPrimary()).toBe(draftPrimary);
    s.c.dispose();
  });

  it('switches the box off on Apply, and the take-down that follows keeps the applied theme', async () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    openForm(s);
    s.c.api.handlePreviewGenerated(SEED);

    const applying = s.c.api.handleApplyTheme(CUSTOM_THEME);

    // The box goes off at once, so the form asks for the take-down while the write is still in
    // flight — before `originalTheme` becomes the applied theme. Without the painted flag that
    // take-down repaints the theme from BEFORE the apply, and nothing puts it right again.
    expect(s.c.api.generateForm.value.livePreview).toBe(false);
    s.c.api.handlePreviewGenerated(null);
    await applying;

    expect(appliedPrimary()).toBe(CUSTOM_THEME.colors.primary);
    s.c.dispose();
  });

  it('leaves the checkbox alone when the form is closed', async () => {
    const s = setup({ openDrawers: ['theme-editor'] });

    await s.c.api.handleApplyTheme(CUSTOM_THEME);

    // Nothing was painting, so nothing was in conflict: the next open finds the box as it was.
    expect(s.c.api.generateForm.value.livePreview).toBe(true);
    s.c.dispose();
  });

  it('takes the preview down when the drawer closes', () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    openForm(s);
    s.c.api.handlePreviewGenerated(SEED);

    s.close();

    expect(appliedPrimary()).toBe(DARK_THEME.colors.primary);
    s.c.dispose();
  });
});

describe('themeEditorPanelController — step navigation', () => {
  it('moves from choose to refine when customizing a theme', () => {
    const { c } = setup();
    expect(c.api.step.value).toBe('choose');

    c.api.handleCustomizeTheme(DARK_THEME);

    expect(c.api.step.value).toBe('refine');
    c.dispose();
  });

  it('moves from choose to refine when generating a theme', () => {
    const { c } = setup();
    c.api.handleGenerateTheme(SEED);
    expect(c.api.step.value).toBe('refine');
    c.dispose();
  });

  it('moves back to choose from refine', async () => {
    const { c } = setup();
    c.api.handleCustomizeTheme(CUSTOM_THEME);
    expect(c.api.step.value).toBe('refine');

    await c.api.handleBack();

    expect(c.api.step.value).toBe('choose');
    expect(c.api.editingTheme.value).toBeNull();
    expect(c.api.isDirty.value).toBe(false);
    c.dispose();
  });

  it('asks before discarding dirty changes on Back, exactly as Close does', async () => {
    // Back must not throw dirty edits away with no prompt.
    const s = setup();
    dirtySession(s);

    await s.c.api.handleBack();

    expect(s.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'You have unsaved changes. Go back without saving?' })
    );
    expect(s.c.api.step.value).toBe('choose');
    s.c.dispose();
  });

  it('stays on refine with the draft intact when the user declines', async () => {
    const s = setup();
    dirtySession(s);
    s.confirm.ask.mockResolvedValueOnce(false);

    await s.c.api.handleBack();

    expect(s.c.api.step.value).toBe('refine');
    expect(s.c.api.editingTheme.value).not.toBeNull();
    expect(s.c.api.isDirty.value).toBe(true);
    s.c.dispose();
  });

  it('reverts the preview when going back with dirty changes', async () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    s.c.api.handleThemeChange({ ...CUSTOM_THEME, name: 'Modified' });
    expect(s.c.api.isDirty.value).toBe(true);
    s.theme.previewTheme.mockClear();

    await s.c.api.handleBack();

    expect(s.theme.previewTheme).toHaveBeenCalledWith(DARK_THEME);
    s.c.dispose();
  });

  it('reverts the preview when going back clean too', async () => {
    // Entering refine previews the draft, so a clean Back still has a preview to take down.
    // The old conditional left the customize preview painted while the gallery said another
    // theme was active.
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    s.theme.previewTheme.mockClear();

    await s.c.api.handleBack();

    expect(s.theme.previewTheme).toHaveBeenCalledWith(DARK_THEME);
    s.c.dispose();
  });

  it('keeps the New theme form seed across a generate round-trip, resetting it on open', async () => {
    // The form unmounts with the gallery when the refine step takes over, so its seed lives on
    // the controller: Back has to find it expanded, with its colours, mode and style intact.
    const s = setup({ openDrawers: ['theme-editor'] });
    const seed: GenerateFormState = {
      open: true,
      moreOpen: true,
      brand: '#ff0000',
      base: 'black',
      style: 'mono',
      harmony: 'triadic',
      temperature: 'warm',
      highContrast: true,
      background: '',
      foreground: '',
      accent: '#00ff00',
      livePreview: false
    };
    s.c.api.handleGenerateFormChange(seed);
    s.c.api.handleGenerateTheme(SEED);

    await s.c.api.handleBack();
    expect(s.c.api.generateForm.value).toEqual(seed);

    // A fresh open is a fresh session, like every other session signal.
    s.close();
    s.open();
    expect(s.c.api.generateForm.value).toEqual(GENERATE_FORM_DEFAULTS);
    s.c.dispose();
  });

  it('clears the fork notice and the undo history on Back', async () => {
    const s = setup();
    dirtySession(s, DARK_THEME);
    expect(s.c.api.forkedFromName.value).toBe(DARK_THEME.name);
    expect(s.c.api.canUndo.value).toBe(true);

    await s.c.api.handleBack();

    expect(s.c.api.forkedFromName.value).toBeNull();
    expect(s.c.api.canUndo.value).toBe(false);
    expect(s.c.api.adjustments.value).toEqual(ZERO_ADJUSTMENTS);
    s.c.dispose();
  });
});

// Customize — the eager fork.

describe('themeEditorPanelController — customize', () => {
  it('forks a built-in at ENTRY: fresh id, (Custom) name, isNewTheme, and the notice', () => {
    // The fork does not happen silently inside Save: by the time the user is editing, the draft
    // already says what it is.
    const { c } = setup();

    c.api.handleCustomizeTheme(DARK_THEME);

    expect(c.api.editingTheme.value?.id).toBe(NOW_ID);
    expect(c.api.editingTheme.value?.isBuiltIn).toBe(false);
    expect(c.api.editingTheme.value?.name).toBe(`${DARK_THEME.name} (Custom)`);
    expect(c.api.themeName.value).toBe(`${DARK_THEME.name} (Custom)`);
    expect(c.api.isNewTheme.value).toBe(true);
    expect(c.api.forkedFromName.value).toBe(DARK_THEME.name);
    // The fork alone is not an edit: an untouched fork closes without a prompt.
    expect(c.api.isDirty.value).toBe(false);
    c.dispose();
  });

  it('edits a custom theme in place — no fork, no notice', () => {
    const { c } = setup();

    c.api.handleCustomizeTheme(CUSTOM_THEME);

    expect(c.api.editingTheme.value?.id).toBe(CUSTOM_THEME.id);
    expect(c.api.themeName.value).toBe(CUSTOM_THEME.name);
    expect(c.api.isNewTheme.value).toBe(false);
    expect(c.api.forkedFromName.value).toBeNull();
    expect(c.api.isDirty.value).toBe(false);
    c.dispose();
  });

  it('runs the theme through validateTheme', () => {
    const { c } = setup();

    // A half-filled theme: validation is what supplies the rest.
    c.api.handleCustomizeTheme({
      id: 'sparse',
      name: 'Sparse',
      colors: {}
    } as unknown as ThemeConfig);

    expect(c.api.editingTheme.value?.version).toBe(2);
    expect(c.api.editingTheme.value?.fonts.family).toBe(DEFAULT_THEME_VALUES.fonts.family);
    expect(c.api.editingTheme.value?.colors.primary).toBe(DEFAULT_THEME_VALUES.colors.primary);
    c.dispose();
  });

  it('previews the draft', () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    expect(s.theme.previewTheme).toHaveBeenCalledWith(
      expect.objectContaining({ id: CUSTOM_THEME.id })
    );
    s.c.dispose();
  });

  it('marks a generated theme as new and dirty', () => {
    const { c } = setup();
    c.api.handleGenerateTheme(SEED);
    expect(c.api.isNewTheme.value).toBe(true);
    expect(c.api.isDirty.value).toBe(true);
    expect(c.api.forkedFromName.value).toBeNull();
    c.dispose();
  });

  it('mints the generated theme its own id', () => {
    // The id format is a persisted primary key, so it lives in one place: the view passes a SEED,
    // which carries no id at all, and this is where the id appears.
    const { c } = setup();

    c.api.handleGenerateTheme(SEED);

    expect(c.api.editingTheme.value?.id).toBe(NOW_ID);
    expect(c.api.editingTheme.value?.id).toMatch(/^custom-/);
    c.dispose();
  });
});

describe('themeEditorPanelController — cloning the caller’s theme', () => {
  /**
   * `validateTheme` rebuilds `colors` and `fonts` but passes `palette` and `monaco`
   * through by reference, so those two are exactly what `deepClone` protects — and
   * `ChooseBase` hands over an object it keeps rendering from.
   */
  const withNested = (base: ThemeConfig): ThemeConfig => ({
    ...base,
    palette: { brand: '#00D474', background: '#101010', foreground: '#f0f0f0' }
  });

  it('deep-clones the theme before validating on customize', () => {
    const { c } = setup();
    const source = withNested(CUSTOM_THEME);

    c.api.handleCustomizeTheme(source);

    expect(c.api.editingTheme.value?.palette).toEqual(source.palette);
    expect(c.api.editingTheme.value?.palette).not.toBe(source.palette);
    expect(c.api.editingTheme.value?.monaco).not.toBe(source.monaco);
    c.dispose();
  });

  /**
   * Generate takes a seed, so there is no caller object left to share. What replaces the clone
   * assertion is the build itself: the draft's palette IS the seed, with the two surfaces the
   * form left empty filled in, and the style carried so Regenerate can re-derive later.
   */
  it('builds the generated theme from the seed, resolving the surfaces it left empty', () => {
    const { c } = setup();

    c.api.handleGenerateTheme({ ...SEED, style: 'mono' });

    const palette = c.api.editingTheme.value?.palette;
    expect(palette?.brand).toBe(SEED.brand);
    expect(palette?.style).toBe('mono');
    expect(palette?.background).toMatch(/^#[0-9a-f]{6}$/i);
    expect(palette?.foreground).toMatch(/^#[0-9a-f]{6}$/i);
    expect(c.api.editingTheme.value?.name).toBe('My Theme');
    c.dispose();
  });
});

describe('themeEditorPanelController — draft changes', () => {
  it('updates the editing theme and marks it dirty', () => {
    const { c } = setup();
    c.api.handleCustomizeTheme(CUSTOM_THEME);
    expect(c.api.isDirty.value).toBe(false);

    const modified = { ...CUSTOM_THEME, colors: { ...CUSTOM_THEME.colors, primary: '#123456' } };
    c.api.handleThemeChange(modified);

    expect(c.api.editingTheme.value).toEqual(modified);
    expect(c.api.isDirty.value).toBe(true);
    c.dispose();
  });

  it('previews the theme on every change', () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    s.theme.previewTheme.mockClear();

    const modified = {
      ...CUSTOM_THEME,
      fonts: { ...CUSTOM_THEME.fonts, family: 'JetBrains Mono' }
    };
    s.c.api.handleThemeChange(modified);

    expect(s.theme.previewTheme).toHaveBeenCalledWith(modified);
    s.c.dispose();
  });

  it('allows setting the theme name independently', () => {
    const { c } = setup();
    c.api.handleCustomizeTheme(CUSTOM_THEME);

    c.api.themeName.set('My Renamed Theme');

    expect(c.api.themeName.value).toBe('My Renamed Theme');
    c.dispose();
  });
});

describe('themeEditorPanelController — adjust', () => {
  it('transforms the draft and paints it on every change', () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    const base = s.c.api.editingTheme.value as ThemeConfig;

    s.c.api.handleAdjustChange({ ...ZERO_ADJUSTMENTS, hue: 60 });

    const expected = applyThemeAdjustments(base, { ...ZERO_ADJUSTMENTS, hue: 60 });
    expect(s.c.api.editingTheme.value?.colors.primary).toBe(expected.colors.primary);
    expect(s.c.api.editingTheme.value?.colors.primary).not.toBe(base.colors.primary);
    expect(appliedPrimary()).toBe(expected.colors.primary as string);
    expect(s.c.api.isDirty.value).toBe(true);
    expect(s.c.api.adjustments.value.hue).toBe(60);
    s.c.dispose();
  });

  it('never compounds: 30 then 60 equals one 60 from the base', () => {
    // The transform runs over a SNAPSHOT, not over its own output. Re-running it over an
    // already-adjusted theme would shift every colour twice.
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    const base = s.c.api.editingTheme.value as ThemeConfig;

    s.c.api.handleAdjustChange({ ...ZERO_ADJUSTMENTS, hue: 30 });
    s.c.api.handleAdjustChange({ ...ZERO_ADJUSTMENTS, hue: 60 });

    const expected = applyThemeAdjustments(base, { ...ZERO_ADJUSTMENTS, hue: 60 });
    expect(s.c.api.editingTheme.value?.colors.primary).toBe(expected.colors.primary);
    s.c.dispose();
  });

  it('a manual edit commits the sliders: they zero and the edit becomes the new base', () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    s.c.api.handleAdjustChange({ ...ZERO_ADJUSTMENTS, hue: 60 });
    const adjusted = s.c.api.editingTheme.value as ThemeConfig;

    const edited = { ...adjusted, colors: { ...adjusted.colors, primary: '#101010' } };
    s.c.api.handleThemeChange(edited);

    expect(s.c.api.adjustments.value).toEqual(ZERO_ADJUSTMENTS);

    // The next drag transforms the EDITED theme, so the manual edit survives it.
    s.c.api.handleAdjustChange({ ...ZERO_ADJUSTMENTS, saturation: -20 });
    const expected = applyThemeAdjustments(edited, { ...ZERO_ADJUSTMENTS, saturation: -20 });
    expect(s.c.api.editingTheme.value?.colors.primary).toBe(expected.colors.primary);
    s.c.dispose();
  });

  it('reset puts the base back and zeroes the sliders', () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    const base = s.c.api.editingTheme.value as ThemeConfig;
    s.c.api.handleAdjustChange({ ...ZERO_ADJUSTMENTS, saturation: -100 });

    s.c.api.handleResetAdjustments();

    // Grayscale at -100 destroys hue information in the OUTPUT; the base snapshot is what
    // makes it recoverable.
    expect(s.c.api.editingTheme.value).toBe(base);
    expect(s.c.api.adjustments.value).toEqual(ZERO_ADJUSTMENTS);
    expect(appliedPrimary()).toBe(base.colors.primary as string);
    s.c.dispose();
  });

  it('a whole drag is ONE undo step, bounded by the commit', () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    const base = s.c.api.editingTheme.value as ThemeConfig;

    // One gesture: many moves, one commit (pointer up).
    s.c.api.handleAdjustChange({ ...ZERO_ADJUSTMENTS, hue: 10 });
    s.c.api.handleAdjustChange({ ...ZERO_ADJUSTMENTS, hue: 20 });
    s.c.api.handleAdjustChange({ ...ZERO_ADJUSTMENTS, hue: 30 });
    s.c.api.handleAdjustCommit();

    expect(s.c.api.canUndo.value).toBe(true);
    s.c.api.handleUndo();

    // One undo returns to the pre-drag state, not to hue 20.
    expect(s.c.api.editingTheme.value).toBe(base);
    expect(s.c.api.adjustments.value).toEqual(ZERO_ADJUSTMENTS);
    expect(s.c.api.canUndo.value).toBe(false);
    s.c.dispose();
  });

  it('a commit with no movement pushes nothing', () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);

    s.c.api.handleAdjustCommit();

    expect(s.c.api.canUndo.value).toBe(false);
    s.c.dispose();
  });

  it('save COMMITS the sliders: they zero, and Reset right after a save is a no-op', async () => {
    // Without the commit, Reset after a save restored pre-save colours into a "clean" editor:
    // the theme changed, Save stayed disabled, and closing asked nothing.
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    s.c.api.handleAdjustChange({ ...ZERO_ADJUSTMENTS, hue: 60 });
    s.c.api.handleAdjustCommit();

    await s.c.api.handleSave();
    expect(s.c.api.adjustments.value).toEqual(ZERO_ADJUSTMENTS);
    expect(s.c.api.isDirty.value).toBe(false);

    const saved = s.c.api.editingTheme.value;
    s.c.api.handleResetAdjustments();
    expect(s.c.api.editingTheme.value).toBe(saved);
    expect(s.c.api.isDirty.value).toBe(false);
    s.c.dispose();
  });
});

describe('themeEditorPanelController — undo and redo', () => {
  it('undoes a colour edit and redoes it', () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    const before = s.c.api.editingTheme.value as ThemeConfig;
    const edited = { ...before, colors: { ...before.colors, primary: '#333333' } };
    s.c.api.handleThemeChange(edited);

    s.c.api.handleUndo();
    expect(s.c.api.editingTheme.value).toBe(before);
    expect(appliedPrimary()).toBe(before.colors.primary as string);
    expect(s.c.api.canRedo.value).toBe(true);

    s.c.api.handleRedo();
    expect(s.c.api.editingTheme.value?.colors.primary).toBe('#333333');
    expect(s.c.api.canRedo.value).toBe(false);
    s.c.dispose();
  });

  it('keeps a colour-picker drag as ONE undo step, however many moves it sent', () => {
    // The picker sends one change per pointer move. Pushing each one filled the 50-step stack in
    // about a second and evicted everything before the drag.
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    const before = s.c.api.editingTheme.value as ThemeConfig;
    for (let i = 0; i < 60; i++) {
      const primary = `#ff00${(16 + i).toString(16)}`;
      s.c.api.handleThemeChange({ ...before, colors: { ...before.colors, primary } }, true);
    }
    expect(s.c.api.canUndo.value).toBe(false);

    s.c.api.handleAdjustCommit();
    expect(s.c.api.canUndo.value).toBe(true);
    s.c.api.handleUndo();

    expect(s.c.api.editingTheme.value).toBe(before);
    expect(s.c.api.canUndo.value).toBe(false);
    s.c.dispose();
  });

  it('closes an open picker gesture before an ordinary edit, as a step of its own', () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    const before = s.c.api.editingTheme.value as ThemeConfig;
    s.c.api.handleThemeChange(
      { ...before, colors: { ...before.colors, primary: '#222222' } },
      true
    );
    const dragged = s.c.api.editingTheme.value as ThemeConfig;
    // No end event arrived, and a finished value comes next.
    s.c.api.handleThemeChange({ ...dragged, colors: { ...dragged.colors, primary: '#333333' } });

    s.c.api.handleUndo();
    expect(s.c.api.editingTheme.value).toBe(dragged);
    s.c.api.handleUndo();
    expect(s.c.api.editingTheme.value).toBe(before);
    s.c.dispose();
  });

  it('a new edit clears the redo stack', () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    const base = s.c.api.editingTheme.value as ThemeConfig;
    s.c.api.handleThemeChange({ ...base, colors: { ...base.colors, primary: '#333333' } });
    s.c.api.handleUndo();
    expect(s.c.api.canRedo.value).toBe(true);

    s.c.api.handleThemeChange({ ...base, colors: { ...base.colors, primary: '#444444' } });

    expect(s.c.api.canRedo.value).toBe(false);
    s.c.dispose();
  });

  it('undo restores the slider positions along with the theme', () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    const sessionEntry = s.c.api.editingTheme.value as ThemeConfig;
    s.c.api.handleAdjustChange({ ...ZERO_ADJUSTMENTS, hue: 45 });
    s.c.api.handleAdjustCommit();
    const afterDrag = s.c.api.editingTheme.value as ThemeConfig;
    // A second gesture on top of the first.
    s.c.api.handleAdjustChange({ ...ZERO_ADJUSTMENTS, hue: 90 });
    s.c.api.handleAdjustCommit();

    s.c.api.handleUndo();

    expect(s.c.api.editingTheme.value).toBe(afterDrag);
    expect(s.c.api.adjustments.value.hue).toBe(45);

    // And the restored BASE is still the session's, so the next drag is an absolute value over
    // it — not a compound over the 45 degrees already showing.
    s.c.api.handleAdjustChange({ ...ZERO_ADJUSTMENTS, hue: 100 });
    const expected = applyThemeAdjustments(sessionEntry, { ...ZERO_ADJUSTMENTS, hue: 100 });
    expect(s.c.api.editingTheme.value?.colors.primary).toBe(expected.colors.primary);
    s.c.dispose();
  });

  it('undo on an empty stack is a no-op', () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    const before = s.c.api.editingTheme.value;

    s.c.api.handleUndo();

    expect(s.c.api.editingTheme.value).toBe(before);
    s.c.dispose();
  });

  it('revert is undoable, name included', () => {
    const s = setup();
    dirtySession(s, CUSTOM_THEME);
    const edited = s.c.api.editingTheme.value as ThemeConfig;
    s.c.api.themeName.set('Renamed Mid-Session');

    s.c.api.handleRevert();
    expect(s.c.api.editingTheme.value?.name).toBe(CUSTOM_THEME.name);
    expect(s.c.api.themeName.value).toBe(CUSTOM_THEME.name);

    s.c.api.handleUndo();
    expect(s.c.api.editingTheme.value).toBe(edited);
    // The field comes back with the colours — an undo entry carries the name too.
    expect(s.c.api.themeName.value).toBe('Renamed Mid-Session');
    s.c.dispose();
  });
});

describe('themeEditorPanelController — hold to compare', () => {
  it('paints the pre-edit theme while held and the draft on release', () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    dirtySession(s, CUSTOM_THEME);
    const draft = s.c.api.editingTheme.value as ThemeConfig;

    s.c.api.handleCompareStart();
    expect(appliedPrimary()).toBe(DARK_THEME.colors.primary);

    s.c.api.handleCompareEnd();
    expect(appliedPrimary()).toBe(draft.colors.primary as string);
    // The draft itself never moved.
    expect(s.c.api.editingTheme.value).toBe(draft);
    expect(s.c.api.isDirty.value).toBe(true);
    s.c.dispose();
  });

  it('does nothing outside a refine session', () => {
    const s = setup({ openDrawers: ['theme-editor'] });
    s.theme.previewTheme.mockClear();

    s.c.api.handleCompareStart();
    s.c.api.handleCompareEnd();

    expect(s.theme.previewTheme).not.toHaveBeenCalled();
    s.c.dispose();
  });
});

describe('themeEditorPanelController — save', () => {
  it('does nothing when there is no editing theme', async () => {
    const s = setup();

    await s.c.api.handleSave();

    expect(s.trpc.themes.create.mutate).not.toHaveBeenCalled();
    expect(s.trpc.themes.update.mutate).not.toHaveBeenCalled();
    s.c.dispose();
  });

  it('creates a new theme when isNewTheme is true', async () => {
    const s = setup();
    s.c.api.handleGenerateTheme(SEED);

    await s.c.api.handleSave();

    // `NOW_ID` and the generated name: the seed carries neither an id nor a name, so both come from
    // the controller. A generated theme is saved under a FRESH key and cannot overwrite the theme
    // it was generated from.
    expect(s.trpc.themes.create.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: NOW_ID, name: 'My Theme' }),
      expect.anything()
    );
    expect(s.theme.setActiveTheme).toHaveBeenCalledWith(NOW_ID);
    expect(s.c.api.isNewTheme.value).toBe(false);
    expect(s.c.api.isDirty.value).toBe(false);
    s.c.dispose();
  });

  it('updates an existing custom theme', async () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    s.c.api.handleThemeChange({ ...CUSTOM_THEME, name: 'Updated Name' });
    s.c.api.themeName.set('Updated Name');

    await s.c.api.handleSave();

    expect(s.trpc.themes.update.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: CUSTOM_THEME.id, name: 'Updated Name' }),
      expect.anything()
    );
    expect(s.theme.setActiveTheme).toHaveBeenCalledWith(CUSTOM_THEME.id);
    s.c.dispose();
  });

  it('saves a customized built-in as a CREATE under the fork’s fresh id', async () => {
    // The fork happened at entry (`handleCustomizeTheme`), so by save time this is an
    // ordinary new theme. The old silent save-time fork branch is gone.
    const s = setup();
    s.c.api.handleCustomizeTheme(DARK_THEME);
    s.c.api.handleThemeChange({
      ...(s.c.api.editingTheme.value as ThemeConfig),
      colors: { ...DARK_THEME.colors, primary: '#999999' }
    });

    await s.c.api.handleSave();

    expect(s.trpc.themes.update.mutate).not.toHaveBeenCalled();
    const [vars] = s.trpc.themes.create.mutate.mock.calls[0] as [{ id: string; name: string }];
    expect(vars.id).toBe(NOW_ID);
    expect(vars.id).not.toBe(DARK_THEME.id);
    expect(vars.name).toBe(`${DARK_THEME.name} (Custom)`);
    expect(s.c.api.editingTheme.value?.isBuiltIn).toBe(false);
    expect(s.theme.setActiveTheme).toHaveBeenCalledWith(NOW_ID);
    // Saved: the draft is a real custom theme now, not a fork-in-progress.
    expect(s.c.api.forkedFromName.value).toBeNull();
    s.c.dispose();
  });

  it('keeps the user’s name verbatim when they renamed the fork', async () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(DARK_THEME);
    s.c.api.themeName.set('Midnight');
    s.c.api.isDirty.set(true);

    await s.c.api.handleSave();

    const [vars] = s.trpc.themes.create.mutate.mock.calls[0] as [{ name: string }];
    expect(vars.name).toBe('Midnight');
    s.c.dispose();
  });

  it('ends preview mode after saving', async () => {
    const s = setup();
    s.c.api.handleGenerateTheme(SEED);
    s.theme.previewTheme.mockClear();

    await s.c.api.handleSave();

    expect(s.theme.previewTheme).toHaveBeenCalledWith(null);
    s.c.dispose();
  });

  it('reverts saveStatus to idle and logs on error', async () => {
    const s = setup();
    s.trpc.themes.create.mutate.mockRejectedValueOnce(new Error('Network error'));
    s.c.api.handleGenerateTheme(SEED);

    await s.c.api.handleSave();

    expect(s.c.api.saveStatus.value).toBe('idle');
    expect(s.log.error).toHaveBeenCalledWith('Failed to save theme', expect.any(Error));
    // The log alone would leave the user with a button back at its resting state, unsaved edits and
    // no reason.
    expect(s.toast.error).toHaveBeenCalledWith('Failed to save theme', { detail: 'Network error' });
    s.c.dispose();
  });

  it('leaves the draft dirty when the write fails', async () => {
    const s = setup();
    s.trpc.themes.create.mutate.mockRejectedValueOnce(new Error('nope'));
    s.c.api.handleGenerateTheme(SEED);

    await s.c.api.handleSave();

    expect(s.c.api.isDirty.value).toBe(true);
    expect(s.theme.setActiveTheme).not.toHaveBeenCalled();
    s.c.dispose();
  });

  it('transitions through idle -> saving -> saved -> idle', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.c.api.handleGenerateTheme(SEED);
    expect(s.c.api.saveStatus.value).toBe('idle');

    const saving = s.c.api.handleSave();
    expect(s.c.api.saveStatus.value).toBe('saving');

    await saving;
    expect(s.c.api.saveStatus.value).toBe('saved');

    await vi.advanceTimersByTimeAsync(1999);
    expect(s.c.api.saveStatus.value).toBe('saved');
    await vi.advanceTimersByTimeAsync(1);
    expect(s.c.api.saveStatus.value).toBe('idle');

    s.c.dispose();
  });

  it('keeps edits made while the write was in flight, instead of clobbering them', async () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    const draft = s.c.api.editingTheme.value as ThemeConfig;
    const first = { ...draft, colors: { ...draft.colors, primary: '#101010' } };
    s.c.api.handleThemeChange(first);

    let release!: () => void;
    s.trpc.themes.update.mutate.mockReturnValueOnce(
      new Promise((resolve) => {
        release = () => resolve({ success: true });
      })
    );
    const saving = s.c.api.handleSave();

    // The controls stay live while saving, so another edit lands mid-flight.
    const second = { ...first, colors: { ...first.colors, primary: '#202020' } };
    s.c.api.handleThemeChange(second);
    s.theme.previewTheme.mockClear();

    release();
    await saving;

    // The newer draft survives, stays dirty, and preview mode stays ON — ending it would let
    // the provider repaint the persisted colours over the edit in progress.
    expect(s.c.api.editingTheme.value).toBe(second);
    expect(s.c.api.isDirty.value).toBe(true);
    expect(s.theme.previewTheme.mock.calls.some(([t]) => t === null)).toBe(false);
    // The save itself still landed and is the revert-on-close baseline.
    expect(s.theme.setActiveTheme).toHaveBeenCalledWith(CUSTOM_THEME.id);
    expect(s.c.api.saveStatus.value).toBe('saved');
    s.c.dispose();
  });

  it('the 2s reset timer is untracked — dispose does not cancel it', async () => {
    // The hook used a bare `setTimeout`, so closing the panel within 2s never
    // cancelled it. Keep that.
    vi.useFakeTimers();
    const s = setup();
    s.c.api.handleGenerateTheme(SEED);
    await s.c.api.handleSave();
    expect(s.c.api.saveStatus.value).toBe('saved');

    s.c.dispose();
    await vi.advanceTimersByTimeAsync(2000);

    expect(s.c.api.saveStatus.value).toBe('idle');
  });
});

describe('themeEditorPanelController — what a write refreshes', () => {
  it('refreshes the provider after every kind of write', async () => {
    const s = setup();

    s.c.api.handleGenerateTheme(SEED);
    await s.c.api.handleSave();
    expect(s.theme.refreshThemes).toHaveBeenCalledTimes(1);

    await s.c.api.handleDuplicateTheme(CUSTOM_THEME);
    expect(s.theme.refreshThemes).toHaveBeenCalledTimes(2);

    await s.c.api.handleDeleteTheme({ ...CUSTOM_THEME, id: 'custom-other' });
    expect(s.theme.refreshThemes).toHaveBeenCalledTimes(3);

    s.c.dispose();
  });

  it('does not wait for the refresh — it is fire-and-forget, as the wrappers were', async () => {
    // A write's whole refresh is `refreshThemes()` (which refetches
    // the three olas theme reads via `ThemeProvider`), and `onThemesWritten` `void`s it —
    // still in flight when `handleSave` resolves and `setActiveTheme` runs. If someone adds
    // an `await`, this test hangs and fails.
    const s = setup();
    s.theme.refreshThemes.mockReturnValue(new Promise<void>(() => {}));

    s.c.api.handleGenerateTheme(SEED);
    await s.c.api.handleSave();

    // `NOW_ID` — the generate path mints the id in the controller; see the save suite.
    expect(s.theme.setActiveTheme).toHaveBeenCalledWith(NOW_ID);
    expect(s.c.api.saveStatus.value).toBe('saved');
    s.c.dispose();
  });

  it('refreshes nothing when the write fails', async () => {
    const s = setup();
    s.trpc.themes.delete.mutate.mockRejectedValueOnce(new Error('nope'));

    await s.c.api.handleDeleteTheme(CUSTOM_THEME);

    expect(s.theme.refreshThemes).not.toHaveBeenCalled();
    s.c.dispose();
  });
});

describe('themeEditorPanelController — duplicate', () => {
  it('creates a copy with a fresh id and the (Copy) suffix, staying in the gallery', async () => {
    const s = setup();

    await s.c.api.handleDuplicateTheme(CUSTOM_THEME);

    expect(s.trpc.themes.create.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: NOW_ID, name: `${CUSTOM_THEME.name} (Copy)` }),
      expect.anything()
    );
    expect(NOW_ID).not.toBe(CUSTOM_THEME.id);
    // Duplicating is making a spare, not switching to it: no activation, no editor.
    expect(s.theme.setActiveTheme).not.toHaveBeenCalled();
    expect(s.c.api.step.value).toBe('choose');
    expect(s.c.api.editingTheme.value).toBeNull();
    expect(s.toast.success).toHaveBeenCalledWith(`Duplicated as "${CUSTOM_THEME.name} (Copy)"`);
    s.c.dispose();
  });

  it('duplicates a built-in as a custom theme', async () => {
    const s = setup();

    await s.c.api.handleDuplicateTheme(DARK_THEME);

    const [vars] = s.trpc.themes.create.mutate.mock.calls[0] as [
      { config: { isBuiltIn: boolean } }
    ];
    expect(vars.config.isBuiltIn).toBe(false);
    s.c.dispose();
  });

  it('logs and toasts when the copy fails', async () => {
    const s = setup();
    s.trpc.themes.create.mutate.mockRejectedValueOnce(new Error('nope'));

    await s.c.api.handleDuplicateTheme(CUSTOM_THEME);

    expect(s.log.error).toHaveBeenCalledWith('Failed to duplicate theme', expect.any(Error));
    expect(s.toast.error).toHaveBeenCalledWith('Failed to duplicate theme', { detail: 'nope' });
    s.c.dispose();
  });
});

describe('themeEditorPanelController — delete', () => {
  it('does nothing when there is no editing theme', async () => {
    const s = setup();
    await s.c.api.handleDelete();
    expect(s.trpc.themes.delete.mutate).not.toHaveBeenCalled();
    s.c.dispose();
  });

  it('asks before deleting from the refine step, naming the theme', async () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);

    await s.c.api.handleDelete();

    expect(s.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        message: `Delete "${CUSTOM_THEME.name}"? This cannot be undone.`,
        variant: 'danger'
      })
    );
    expect(s.trpc.themes.delete.mutate).toHaveBeenCalledWith(CUSTOM_THEME.id, expect.anything());
    expect(s.c.api.step.value).toBe('choose');
    expect(s.c.api.editingTheme.value).toBeNull();
    expect(s.c.api.isDirty.value).toBe(false);
    s.c.dispose();
  });

  it('keeps the active theme when the refine step deletes another one', async () => {
    // Customize does not apply the theme, so the draft is often not the active one. The refine
    // step paints its draft, so `deps.theme.current()` reads the draft there, and a delete that
    // compared against it fell back to Monghoul Dark every time.
    const active: ThemeConfig = {
      ...CUSTOM_THEME,
      id: 'custom-active',
      name: 'Active',
      colors: { ...CUSTOM_THEME.colors, primary: '#123456' }
    };
    const s = setup({ current: active, openDrawers: ['theme-editor'] });
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    expect(appliedPrimary()).toBe(CUSTOM_THEME.colors.primary);

    await s.c.api.handleDelete();

    expect(s.trpc.themes.delete.mutate).toHaveBeenCalledWith(CUSTOM_THEME.id, expect.anything());
    expect(s.theme.setActiveTheme).not.toHaveBeenCalled();
    // The deleted draft comes off the app, both halves, and preview mode ends.
    expect(appliedPrimary()).toBe('#123456');
    expect(s.current.value.id).toBe('custom-active');
    expect(s.theme.previewTheme).toHaveBeenLastCalledWith(null);
    expect(s.c.api.step.value).toBe('choose');

    // The close's revert puts the active theme back too, not the deleted draft.
    document.documentElement.style.cssText = '';
    await s.c.api.handleClose();
    expect(appliedPrimary()).toBe('#123456');
    s.c.dispose();
  });

  it('switches to the default when the refine step deletes the active theme', async () => {
    const s = setup({ current: CUSTOM_THEME, openDrawers: ['theme-editor'] });
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);

    await s.c.api.handleDelete();

    expect(s.theme.setActiveTheme).toHaveBeenCalledWith('monghoul-dark');
    s.c.dispose();
  });

  it('deletes nothing when the user declines', async () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    s.confirm.ask.mockResolvedValueOnce(false);

    await s.c.api.handleDelete();

    expect(s.trpc.themes.delete.mutate).not.toHaveBeenCalled();
    expect(s.c.api.step.value).toBe('refine');
    s.c.dispose();
  });

  it('asks before deleting from the gallery — the hover X used to ask nothing', async () => {
    const s = setup();

    await s.c.api.handleDeleteTheme({ ...CUSTOM_THEME, id: 'some-theme-id' });

    expect(s.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        message: `Delete "${CUSTOM_THEME.name}"? This cannot be undone.`,
        variant: 'danger'
      })
    );
    expect(s.trpc.themes.delete.mutate).toHaveBeenCalledWith('some-theme-id', expect.anything());
    // Not the active one, so the active theme is left alone.
    expect(s.theme.setActiveTheme).not.toHaveBeenCalled();
    s.c.dispose();
  });

  it('deletes nothing from the gallery when the user declines', async () => {
    const s = setup();
    s.confirm.ask.mockResolvedValueOnce(false);

    await s.c.api.handleDeleteTheme(CUSTOM_THEME);

    expect(s.trpc.themes.delete.mutate).not.toHaveBeenCalled();
    s.c.dispose();
  });

  it('switches to the default when deleting the active theme from the gallery', async () => {
    const s = setup({ current: CUSTOM_THEME });

    await s.c.api.handleDeleteTheme(CUSTOM_THEME);

    expect(s.trpc.themes.delete.mutate).toHaveBeenCalledWith(CUSTOM_THEME.id, expect.anything());
    expect(s.theme.setActiveTheme).toHaveBeenCalledWith('monghoul-dark');
    s.c.dispose();
  });

  it('takes the deleted draft off the app and ends preview mode', async () => {
    // The refine session previews its draft, and preview mode suppresses the provider's
    // re-apply. A bare `setActiveTheme` therefore left the deleted draft painted on the app.
    const s = setup({ current: CUSTOM_THEME, openDrawers: ['theme-editor'] });
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    expect(appliedPrimary()).toBe(CUSTOM_THEME.colors.primary);

    await s.c.api.handleDelete();

    expect(appliedPrimary()).toBe(FALLBACK.colors.primary);
    expect(s.theme.previewTheme).toHaveBeenLastCalledWith(null);
    // The fallback apply offers no Undo: it would put back the theme just deleted.
    expect(s.toast.success).not.toHaveBeenCalled();
    s.c.dispose();
  });

  it('does not paint the deleted theme back on close', async () => {
    // The drawer opened on CUSTOM_THEME, so that was the revert baseline. Deleting it has to
    // move the baseline to the fallback, or the close's revert repaints the deleted theme.
    const s = setup({ current: CUSTOM_THEME, openDrawers: ['theme-editor'] });

    await s.c.api.handleDeleteTheme(CUSTOM_THEME);
    document.documentElement.style.cssText = '';
    await s.c.api.handleClose();

    expect(appliedPrimary()).toBe(FALLBACK.colors.primary);
    s.c.dispose();
  });

  it('logs and leaves the step alone when the delete fails', async () => {
    const s = setup();
    s.trpc.themes.delete.mutate.mockRejectedValueOnce(new Error('nope'));
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);

    await s.c.api.handleDelete();

    expect(s.log.error).toHaveBeenCalledWith('Failed to delete theme', expect.any(Error));
    expect(s.toast.error).toHaveBeenCalledWith('Failed to delete theme', { detail: 'nope' });
    expect(s.c.api.step.value).toBe('refine');
    s.c.dispose();
  });
});

describe('themeEditorPanelController — revert', () => {
  it('restores the SESSION entry state and clears the dirty flag', () => {
    // The session began at the validated CUSTOM_THEME, so that is what comes back — not the
    // theme that happened to be active when the drawer opened.
    const s = setup();
    dirtySession(s);
    expect(s.c.api.isDirty.value).toBe(true);
    s.theme.previewTheme.mockClear();

    s.c.api.handleRevert();

    expect(s.c.api.isDirty.value).toBe(false);
    expect(s.c.api.editingTheme.value?.id).toBe(CUSTOM_THEME.id);
    expect(s.c.api.editingTheme.value?.name).toBe(CUSTOM_THEME.name);
    expect(s.c.api.themeName.value).toBe(CUSTOM_THEME.name);
    expect(s.theme.previewTheme).toHaveBeenCalledWith(s.c.api.editingTheme.value);
    s.c.dispose();
  });

  it('keeps a fork its identity: revert then save still CREATES under the fork id', async () => {
    // Revert must not hand the draft the pre-open ACTIVE theme whole: for a fork session that is a
    // built-in identity, and the next save's create would target a built-in id the sidecar rejects.
    const s = setup();
    s.c.api.handleCustomizeTheme(DARK_THEME);
    const fork = s.c.api.editingTheme.value as ThemeConfig;
    s.c.api.handleThemeChange({ ...fork, colors: { ...fork.colors, primary: '#999999' } });

    s.c.api.handleRevert();

    expect(s.c.api.editingTheme.value?.id).toBe(NOW_ID);
    expect(s.c.api.editingTheme.value?.isBuiltIn).toBe(false);
    expect(s.c.api.themeName.value).toBe(`${DARK_THEME.name} (Custom)`);
    expect(s.c.api.isNewTheme.value).toBe(true);

    s.c.api.handleThemeChange({ ...fork, colors: { ...fork.colors, primary: '#111111' } });
    await s.c.api.handleSave();
    expect(s.trpc.themes.create.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: NOW_ID }),
      expect.anything()
    );
    expect(s.trpc.themes.update.mutate).not.toHaveBeenCalled();
    s.c.dispose();
  });

  it('reverting a generated draft stays dirty — the theme does not exist yet', () => {
    const s = setup();
    s.c.api.handleGenerateTheme(SEED);
    const generated = s.c.api.editingTheme.value as ThemeConfig;
    s.c.api.handleThemeChange({
      ...generated,
      colors: { ...generated.colors, primary: '#123123' }
    });

    s.c.api.handleRevert();

    expect(s.c.api.editingTheme.value).toEqual(generated);
    expect(s.c.api.isNewTheme.value).toBe(true);
    // Born dirty, reverts to dirty: Create & apply must stay reachable.
    expect(s.c.api.isDirty.value).toBe(true);
    s.c.dispose();
  });

  it('points at the SAVED fork after a save, not at the built-in it came from', async () => {
    // The revert target is whatever the save ACTIVATED. Reverting to the draft as captured before
    // the save would hand the user back the built-in's identity, and the next Save would mint a
    // SECOND copy instead of updating the one they had just made.
    const s = setup({ openDrawers: ['theme-editor'] });
    s.c.api.handleCustomizeTheme(DARK_THEME);
    const fork = s.c.api.editingTheme.value as ThemeConfig;
    s.c.api.handleThemeChange({ ...fork, colors: { ...fork.colors, primary: '#999999' } });

    await s.c.api.handleSave();
    expect(s.c.api.editingTheme.value?.id).toBe(NOW_ID);
    expect(s.c.api.themeName.value).toBe(`${DARK_THEME.name} (Custom)`);

    // Edit again so Revert is reachable, then take it.
    const saved = s.c.api.editingTheme.value as ThemeConfig;
    s.c.api.handleThemeChange({ ...saved, colors: { ...saved.colors, primary: '#111111' } });
    s.c.api.handleRevert();

    // The fork comes back — the theme that is actually active.
    expect(s.c.api.editingTheme.value?.id).toBe(NOW_ID);
    expect(s.c.api.editingTheme.value?.isBuiltIn).toBe(false);
    expect(s.c.api.themeName.value).toBe(`${DARK_THEME.name} (Custom)`);
    expect(s.c.api.isDirty.value).toBe(false);
    s.c.dispose();
  });
});

describe('themeEditorPanelController — export', () => {
  it('offers a slugged base name that still produces <slug>.theme.json', async () => {
    const s = setup();

    await s.c.api.handleExportTheme(DARK_THEME);

    // `saveFileGrant` appends the type's `.json`, so the caller passes the rest.
    expect(s.dialog.saveFileGrant).toHaveBeenCalledWith('json', 'monghoul-dark.theme');
    s.c.dispose();
  });

  it('writes the pretty-printed theme to the chosen path and confirms with the path', async () => {
    const s = setup();

    await s.c.api.handleExportTheme(CUSTOM_THEME);

    const [vars] = s.trpc.system.writeFile.mutate.mock.calls[0] as [
      { grant: string; content: string }
    ];
    expect(vars.grant).toBe('g-write');
    expect(JSON.parse(vars.content)).toEqual(CUSTOM_THEME);
    expect(vars.content).toContain('\n  ');
    expect(s.toast.success).toHaveBeenCalledWith('Theme exported', { detail: '/out/theme.json' });
    s.c.dispose();
  });

  it('writes nothing and stays silent when the user cancels the dialog', async () => {
    const s = setup();
    s.dialog.saveFileGrant.mockResolvedValueOnce(null);

    await s.c.api.handleExportTheme(CUSTOM_THEME);

    expect(s.trpc.system.writeFile.mutate).not.toHaveBeenCalled();
    expect(s.toast.success).not.toHaveBeenCalled();
    expect(s.toast.error).not.toHaveBeenCalled();
    s.c.dispose();
  });

  it('reports a host dialog that fails, where a cancel stays silent', async () => {
    const s = setup();
    s.dialog.saveFileGrant.mockRejectedValueOnce(new Error('The sidecar refused the grant'));

    await s.c.api.handleExportTheme(CUSTOM_THEME);

    expect(s.trpc.system.writeFile.mutate).not.toHaveBeenCalled();
    expect(s.toast.error).toHaveBeenCalledWith('Failed to export theme', {
      detail: 'The sidecar refused the grant'
    });
    s.c.dispose();
  });

  it('reports a write failure — it used to be swallowed', async () => {
    const s = setup();
    s.trpc.system.writeFile.mutate.mockRejectedValueOnce(new Error('disk full'));

    await s.c.api.handleExportTheme(CUSTOM_THEME);

    expect(s.log.error).toHaveBeenCalledWith('Failed to export theme', expect.any(Error));
    expect(s.toast.error).toHaveBeenCalledWith('Failed to export theme', { detail: 'disk full' });
    s.c.dispose();
  });
});

describe('themeEditorPanelController — import', () => {
  it('opens the theme picker, not the shared json one', async () => {
    const s = setup();
    await s.c.api.handleImport();
    // `'json'` would also accept .jsonl/.ndjson/.gz — see `FileDialogType`.
    expect(s.dialog.openFileGrant).toHaveBeenCalledWith('theme');
    s.c.dispose();
  });

  it('loads a valid file into a new, dirty refine session and confirms', async () => {
    const s = setup();

    await s.c.api.handleImport();

    expect(s.trpc.system.readFile.query).toHaveBeenCalledWith({ grant: 'g-read' });
    expect(s.c.api.step.value).toBe('refine');
    expect(s.c.api.editingTheme.value?.id).toBe(NOW_ID);
    expect(s.c.api.editingTheme.value?.isBuiltIn).toBe(false);
    expect(s.c.api.editingTheme.value?.name).toBe('Imported Theme');
    expect(s.c.api.themeName.value).toBe('Imported Theme');
    expect(s.c.api.isNewTheme.value).toBe(true);
    expect(s.c.api.isDirty.value).toBe(true);
    expect(s.theme.previewTheme).toHaveBeenCalledWith(s.c.api.editingTheme.value);
    expect(s.toast.success).toHaveBeenCalledWith('Imported "Imported Theme"', {
      detail: expect.any(String)
    });
    s.c.dispose();
  });

  it('de-duplicates the name against the themes the sidecar knows', async () => {
    const s = setup({
      existingThemes: [
        { id: 'a', name: 'Imported Theme' },
        { id: 'b', name: 'Imported Theme (2)' }
      ]
    });

    await s.c.api.handleImport();

    expect(s.c.api.themeName.value).toBe('Imported Theme (3)');
    expect(s.c.api.editingTheme.value?.name).toBe('Imported Theme (3)');
    s.c.dispose();
  });

  it('imports under the file’s own name when the de-dupe lookup fails', async () => {
    // The lookup failing must not fail the import; a duplicate name is the lesser harm.
    const s = setup();
    s.trpc.themes.getAll.query.mockRejectedValueOnce(new Error('offline'));

    await s.c.api.handleImport();

    expect(s.c.api.step.value).toBe('refine');
    expect(s.c.api.themeName.value).toBe('Imported Theme');
    s.c.dispose();
  });

  it('reads nothing when the user cancels the picker', async () => {
    const s = setup();
    s.dialog.openFileGrant.mockResolvedValueOnce(null);

    await s.c.api.handleImport();

    expect(s.trpc.system.readFile.query).not.toHaveBeenCalled();
    expect(s.c.api.step.value).toBe('choose');
    s.c.dispose();
  });

  it('rejects a file with no colors or no name, in a toast', async () => {
    const s = setup({ fileContent: JSON.stringify({ name: 'No colors here' }) });

    await s.c.api.handleImport();

    expect(s.toast.error).toHaveBeenCalledWith('Could not import theme', {
      detail: 'The file is missing "name" or "colors".'
    });
    expect(s.c.api.step.value).toBe('choose');
    s.c.dispose();
  });

  it('reports a parse failure with the parser’s own message as the detail', async () => {
    const s = setup({ fileContent: 'not json at all' });

    await s.c.api.handleImport();

    expect(s.toast.error).toHaveBeenCalledWith('Could not import theme', {
      detail: expect.any(String)
    });
    expect(s.c.api.step.value).toBe('choose');
    s.c.dispose();
  });

  it('reports an import dialog that fails', async () => {
    const s = setup();
    s.dialog.openFileGrant.mockRejectedValueOnce(new Error('The sidecar is not ready'));

    await s.c.api.handleImport();

    expect(s.trpc.system.readFile.query).not.toHaveBeenCalled();
    expect(s.toast.error).toHaveBeenCalledWith('Could not import theme', {
      detail: 'The sidecar is not ready'
    });
    s.c.dispose();
  });

  it('reports a read failure — only the cancelled dialog stays silent', async () => {
    const s = setup();
    s.trpc.system.readFile.query.mockRejectedValueOnce(new Error('gone'));

    await s.c.api.handleImport();

    expect(s.toast.error).toHaveBeenCalledWith('Could not import theme', { detail: 'gone' });
    s.c.dispose();
  });
});

describe('themeEditorPanelController — deps.theme reactivity', () => {
  it('follows the active theme id after construction', () => {
    const s = setup();
    expect(s.c.api.currentThemeId.value).toBe('monghoul-dark');

    s.current.set(CUSTOM_THEME);

    expect(s.c.api.currentThemeId.value).toBe(CUSTOM_THEME.id);
    s.c.dispose();
  });

  it('reads the active theme id at call time on the gallery delete', async () => {
    const s = setup();
    s.current.set(CUSTOM_THEME);

    await s.c.api.handleDeleteTheme(CUSTOM_THEME);

    expect(s.theme.setActiveTheme).toHaveBeenCalledWith('monghoul-dark');
    s.c.dispose();
  });
});

describe('themeEditorPanelController — contrast warning', () => {
  it('is null while nothing is edited and for a compliant draft', () => {
    const s = setup();
    expect(s.c.api.contrastWarning.value).toBeNull();

    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    expect(s.c.api.contrastWarning.value).toBeNull();
    s.c.dispose();
  });

  it('reports the worst text pair when an edit pushes it under 4.5:1', () => {
    const s = setup();
    s.c.api.handleCustomizeTheme(CUSTOM_THEME);
    const draft = s.c.api.editingTheme.value as ThemeConfig;

    s.c.api.handleThemeChange({
      ...draft,
      colors: { ...draft.colors, foreground: '#555555' }
    });

    expect(s.c.api.contrastWarning.value).not.toBeNull();
    expect(s.c.api.contrastWarning.value?.ratio).toBeLessThan(4.5);
    s.c.dispose();
  });
});
