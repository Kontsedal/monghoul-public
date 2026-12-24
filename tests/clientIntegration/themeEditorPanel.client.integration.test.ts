/**
 * The Theme Editor drawer: custom themes, their save, duplicate, update and delete, and the footer
 * dropdown's custom swatch strip.
 *
 * The mechanisms: **P** for the drawer stack and the published theme (the panel's whole
 * lifecycle hangs off `deps.drawer.isOpen`, and `deps.theme.current()` is what it snapshots),
 * **S** for the three real CRUD writes read back over the wire, **C** for the file dialogs, and
 * **E** for a real refusal the sidecar makes on its own: a read of a file that is not there.
 *
 * The fork is EAGER: `handleCustomizeTheme` on a built-in mints the fresh id and the `(Custom)`
 * name at entry, and `handleSave` has no built-in branch. Duplicate and delete are gallery actions
 * (`handleDuplicateTheme`/`handleDeleteTheme`), every delete asks `deps.confirm`, and import and
 * export failures toast instead of showing a banner.
 *
 * **One environment stand-in:** `applyThemeToDocument` writes CSS variables onto
 * **`document.documentElement`**, reached for directly from a controller. Its own try/catch
 * swallows the failure, so without a stand-in the revert-on-close is not wrong, just invisible,
 * which is worse. The stand-in records the variables, so this file can assert that closing
 * really restores the theme the panel opened on.
 *
 * Needs `bun run test:client:integration`. No Mongo: this feature
 * talks to the sidecar's own SQLite only.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getBuiltInThemes } from '@renderer/theme/defaults';
import { themeToCSSVariables } from '@renderer/theme/resolver';
import type { ThemeConfig } from '@renderer/theme/types';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import {
  installPublishedServices,
  type PublishedServices
} from '@tests/helpers/client/publishedServices';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

/** How long the Save button stays green (`themeEditorPanel.controller.ts`). */
const SAVED_STATUS_MS = 2000;

let harness: IntegrationHarness;
let published: PublishedServices;
let tempDir: string;
let removeDomStandIns: () => void;

/** Every CSS variable `applyThemeToDocument` has written, latest wins. */
const cssVars = new Map<string, string>();
/** How many times the panel has asked, through `deps.confirm`. */
const asked = () => harness.fakes.confirm.asked.length;

function panel() {
  return harness.root.api.ensureThemeEditorPanel();
}

function builtIn(index: number): ThemeConfig {
  const themes = getBuiltInThemes();
  return themes[index] ?? themes[0]!;
}

function wireCalls(path: string): number {
  return harness.faults.observed.filter((op) => op.path === path).length;
}

/** An edit a user would make in the refine step: one colour, the rest of the draft intact. */
function recolour(theme: ThemeConfig, primary: string): ThemeConfig {
  return { ...theme, colors: { ...theme.colors, primary } };
}

/** The custom rows the sidecar holds, straight off the wire. */
async function customThemes(): Promise<{ id: string; name: string; config: unknown }[]> {
  const all = await harness.trpc.themes.getAll.query();
  return all.filter((row) => !row.isBuiltIn);
}

async function customThemeById(id: string) {
  return (await customThemes()).find((row) => row.id === id);
}

/**
 * Open the drawer onto a known base. The panel snapshots `deps.theme.current()` on open, so
 * every revert assertion in the file is against whatever this published.
 */
function openPanelOn(theme: ThemeConfig): void {
  published.theme.setCurrent(theme);
  published.drawer.setOpen([]);
  published.drawer.setOpen(['theme-editor']);
}

/**
 * The browser's colour parser in miniature — `theme/colors.ts` converts by assigning to a
 * detached element's `style.color` and reading `getComputedStyle` back, so every derived
 * colour in a theme goes through the DOM. Hex is all the built-in palettes use.
 */
function computedColor(value: string): string {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value.trim());
  if (!match) return value.startsWith('rgb') ? value : 'rgb(0, 0, 0)';
  const digits =
    match[1]!.length === 3
      ? match[1]!
          .split('')
          .map((c) => c + c)
          .join('')
      : match[1]!;
  const channel = (at: number): number => Number.parseInt(digits.slice(at, at + 2), 16);
  const alpha = digits.length === 8 ? channel(6) / 255 : 1;
  return alpha < 1
    ? `rgba(${channel(0)}, ${channel(2)}, ${channel(4)}, ${alpha})`
    : `rgb(${channel(0)}, ${channel(2)}, ${channel(4)})`;
}

/**
 * The globals the controllers reach for through the theme layer. Installed after the root exists,
 * and only the members that are actually called, plus no-op listener registration, so nothing
 * that probes for a browser finds a half-built one.
 *
 * It has to be this complete: `applyThemeToDocument` derives a palette, which asks
 * `isDarkColor` for a luminance, which needs `document.createElement` +
 * `window.getComputedStyle`. Without them it throws, and its fallback re-enters itself with
 * the default theme, which throws for the same reason, over and over, until the stack gives
 * out and the whole write is silently lost.
 */
function installDomStandIns(): () => void {
  const globals = globalThis as { document?: unknown; window?: unknown };
  const hadDocument = 'document' in globals;
  const hadWindow = 'window' in globals;
  if (!hadDocument) {
    globals.document = {
      documentElement: {
        style: {
          setProperty: (name: string, value: string) => cssVars.set(name, value)
        }
      },
      body: { appendChild: () => {} },
      createElement: () => ({ style: {} as Record<string, string> }),
      addEventListener: () => {},
      removeEventListener: () => {}
    };
  }
  if (!hadWindow) {
    globals.window = {
      getComputedStyle: (el: { style?: { color?: string } }) => ({
        color: computedColor(el.style?.color ?? '')
      }),
      addEventListener: () => {},
      removeEventListener: () => {}
    };
  }
  return () => {
    cssVars.clear();
    if (!hadDocument) globals.document = undefined;
    if (!hadWindow) globals.window = undefined;
  };
}

beforeAll(async () => {
  published = installPublishedServices();
  tempDir = mkdtempSync(join(tmpdir(), 'monghoul-theme-'));
  harness = await createIntegrationHarness();
  removeDomStandIns = installDomStandIns();
}, 120_000);

afterEach(() => {
  published.drawer.setOpen([]);
  published.theme.previews.length = 0;
  published.theme.activated.length = 0;
  cssVars.clear();
  harness.fakes.reset();
});

afterAll(async () => {
  removeDomStandIns?.();
  published?.dispose();
  await harness?.dispose();
  await stopSharedSidecar();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe('the panel’s lifecycle (P)', () => {
  it('resets onto the chooser when it opens, and a preview never wipes the draft', () => {
    const editor = panel();
    const base = builtIn(0);

    openPanelOn(base);
    expect(editor.isOpen.peek()).toBe(true);
    expect(editor.step.peek()).toBe('choose');
    expect(editor.editingTheme.peek()).toBeNull();
    expect(editor.isDirty.peek()).toBe(false);
    expect(editor.saveStatus.peek()).toBe('idle');
    expect(editor.isNewTheme.peek()).toBe(false);
    expect(editor.forkedFromName.peek()).toBeNull();
    expect(editor.currentThemeId.peek()).toBe(base.id);

    // Customizing a built-in FORKS at entry — fresh id, the (Custom) name, and the notice —
    // and previews the fork, which republishes `currentTheme`: the second thing the reset
    // effect reads. Without the explicit previous-value guard this re-entry would reset the
    // panel back onto the chooser, mid-edit.
    editor.handleCustomizeTheme(builtIn(1));
    expect(editor.step.peek()).toBe('refine');
    expect(editor.editingTheme.peek()?.id).toMatch(/^custom-/);
    expect(editor.editingTheme.peek()?.isBuiltIn).toBe(false);
    expect(editor.themeName.peek()).toBe(`${builtIn(1).name} (Custom)`);
    expect(editor.isNewTheme.peek()).toBe(true);
    expect(editor.forkedFromName.peek()).toBe(builtIn(1).name);
    expect(editor.isDirty.peek()).toBe(false);
    expect(published.theme.previews.at(-1)?.id).toBe(editor.editingTheme.peek()?.id);

    // …and again with a dirty draft, which is the data-loss shape the guard exists for.
    const draft = { ...editor.editingTheme.peek()!, name: 'Draft' };
    editor.handleThemeChange(draft);
    expect(editor.isDirty.peek()).toBe(true);
    expect(editor.step.peek()).toBe('refine');
    expect(editor.editingTheme.peek()?.name).toBe('Draft');
  });

  it('reverts the live preview when the drawer deactivates by any path', () => {
    const editor = panel();
    const base = builtIn(0);
    openPanelOn(base);
    cssVars.clear();

    editor.handleCustomizeTheme(builtIn(1));
    editor.handleThemeChange(recolour(editor.editingTheme.peek()!, '#ff0000'));

    // A programmatic close — the drawer stack moving under the panel, not its own button.
    published.drawer.setOpen([]);
    expect(editor.isOpen.peek()).toBe(false);
    // `previewTheme(null)` only clears the flag; the explicit re-apply is what puts the
    // opening theme's variables back, and this is the only place it is observable.
    expect(cssVars.get('--color-primary')).toBe(themeToCSSVariables(base)['--color-primary']);
    expect(cssVars.get('--color-primary')).not.toBe('#ff0000');
    expect(published.theme.previews.at(-1)).toBeNull();
  });

  it('applies a theme from the gallery: painted, persisted, and kept through the close', async () => {
    const editor = panel();
    const base = builtIn(0);
    openPanelOn(base);
    cssVars.clear();

    await editor.handleApplyTheme(builtIn(1));

    // Stayed in the gallery; the write went through; preview mode ended after it.
    expect(editor.step.peek()).toBe('choose');
    expect(editor.editingTheme.peek()).toBeNull();
    expect(published.theme.activated.at(-1)).toBe(builtIn(1).id);
    expect(published.theme.previews.at(-1)).toBeNull();
    expect(cssVars.get('--color-primary')).toBe(themeToCSSVariables(builtIn(1))['--color-primary']);

    // The applied theme is the new revert baseline: closing must NOT put `base` back.
    cssVars.clear();
    published.drawer.setOpen([]);
    expect(cssVars.get('--color-primary')).toBe(themeToCSSVariables(builtIn(1))['--color-primary']);
  }, 30_000);
});

describe('saving (S · E)', () => {
  it('saves a customized built-in as the fork it already is, suffix and revert included', async () => {
    const editor = panel();
    const base = builtIn(0);
    openPanelOn(base);

    editor.handleCustomizeTheme(base);
    // The fork's identity exists BEFORE the save — that is the rework's whole point.
    const copyId = editor.editingTheme.peek()!.id;
    expect(copyId).toMatch(/^custom-/);
    expect(editor.themeName.peek()).toBe(`${base.name} (Custom)`);

    editor.handleThemeChange(recolour(editor.editingTheme.peek()!, '#00ff00'));
    await editor.handleSave();

    expect(editor.editingTheme.peek()!.id).toBe(copyId);
    expect(editor.editingTheme.peek()!.isBuiltIn).toBe(false);
    expect(editor.isDirty.peek()).toBe(false);
    expect(editor.saveStatus.peek()).toBe('saved');
    // Saved: no longer a fork-in-progress.
    expect(editor.forkedFromName.peek()).toBeNull();
    // Persisted, activated, and out of preview mode — in that order.
    const row = await customThemeById(copyId);
    expect(row?.name).toBe(`${base.name} (Custom)`);
    expect((row!.config as ThemeConfig).colors.primary).toBe('#00ff00');
    expect(published.theme.activated.at(-1)).toBe(copyId);
    expect(published.theme.previews.at(-1)).toBeNull();

    // The green Save button falls back on its own, and it is untracked: closing the panel
    // inside the two seconds must not cancel it.
    await waitFor(() => editor.saveStatus.peek() === 'idle', {
      timeoutMs: SAVED_STATUS_MS + 4000,
      label: 'the saved status resets'
    });

    // **Revert after that save goes back to the COPY, not to the built-in it came from.**
    // `handleRevert` re-seeds the editor from "the theme that was active when the panel
    // opened", and a save moves that target — the copy is what is active now.
    const before = (await customThemes()).length;
    editor.handleThemeChange(recolour(editor.editingTheme.peek()!, '#123456'));
    expect(editor.isDirty.peek()).toBe(true);
    editor.handleRevert();
    expect(editor.editingTheme.peek()!.id).toBe(copyId);
    expect(editor.editingTheme.peek()!.isBuiltIn).toBe(false);
    expect(editor.themeName.peek()).toBe(`${base.name} (Custom)`);
    expect(editor.isDirty.peek()).toBe(false);

    // …and saving from there updates that copy rather than minting another one.
    editor.handleThemeChange(recolour(editor.editingTheme.peek()!, '#00ffff'));
    await editor.handleSave();
    expect(editor.editingTheme.peek()!.id).toBe(copyId);
    expect(await customThemes()).toHaveLength(before);
    expect(((await customThemeById(copyId))!.config as ThemeConfig).colors.primary).toBe('#00ffff');

    // A renamed fork keeps the user's name verbatim — the other arm of the suffix rule.
    openPanelOn(base);
    editor.handleCustomizeTheme(builtIn(1));
    editor.themeName.set('Midnight Fixture');
    editor.handleThemeChange(recolour(editor.editingTheme.peek()!, '#0000ff'));
    await editor.handleSave();
    const renamedId = editor.editingTheme.peek()!.id;
    expect(editor.themeName.peek()).toBe('Midnight Fixture');
    expect((await customThemeById(renamedId))?.name).toBe('Midnight Fixture');
  }, 30_000);

  it('updates a custom theme in place rather than copying it again', async () => {
    const editor = panel();
    openPanelOn(builtIn(0));

    // Arrange a custom theme the way the app does — through the panel itself.
    editor.handleCustomizeTheme(builtIn(2));
    await editor.handleSave();
    const customId = editor.editingTheme.peek()!.id;
    const before = (await customThemes()).length;

    // Re-open on it, exactly as the chooser hands its stored config over.
    openPanelOn(builtIn(0));
    const stored = (await customThemeById(customId))!.config as ThemeConfig;
    editor.handleCustomizeTheme(stored);
    // A custom theme is edited in place: no fork, no notice.
    expect(editor.editingTheme.peek()!.id).toBe(customId);
    expect(editor.isNewTheme.peek()).toBe(false);
    expect(editor.forkedFromName.peek()).toBeNull();
    editor.themeName.set('Renamed In Place');
    editor.handleThemeChange(recolour(editor.editingTheme.peek()!, '#123456'));
    const creates = wireCalls('themes.create');
    await editor.handleSave();

    expect(wireCalls('themes.create')).toBe(creates);
    expect((await customThemes()).length).toBe(before);
    const row = await customThemeById(customId);
    expect(row?.name).toBe('Renamed In Place');
    expect((row!.config as ThemeConfig).colors.primary).toBe('#123456');
    expect(published.theme.activated.at(-1)).toBe(customId);
  }, 30_000);

  it('creates a generated theme under an id the CONTROLLER minted, and stops calling itself new', async () => {
    const editor = panel();
    openPanelOn(builtIn(0));

    // A SEED, which carries no id and no name. `makeNewThemeId` is the only place the persisted key
    // format lives, so the id to assert on is the one the panel put on its own draft.
    editor.handleGenerateTheme({
      brand: '#2cba7a',
      base: 'dark',
      style: 'balanced',
      harmony: 'auto',
      temperature: 'brand',
      highContrast: false,
      background: '',
      foreground: '',
      accent: ''
    });
    expect(editor.isNewTheme.peek()).toBe(true);
    expect(editor.isDirty.peek()).toBe(true);
    expect(editor.step.peek()).toBe('refine');

    const mintedId = editor.editingTheme.peek()!.id;
    expect(mintedId).toMatch(/^custom-/);
    expect(mintedId).not.toBe(builtIn(1).id);

    await editor.handleSave();
    expect(editor.isNewTheme.peek()).toBe(false);
    expect(await customThemeById(mintedId)).toBeDefined();
    expect(published.theme.activated.at(-1)).toBe(mintedId);
  }, 30_000);

  it('does nothing with no draft', async () => {
    const editor = panel();
    openPanelOn(builtIn(0));

    const creates = wireCalls('themes.create');
    await editor.handleSave();

    expect(wireCalls('themes.create')).toBe(creates);
    expect(editor.saveStatus.peek()).toBe('idle');
  }, 30_000);

  /**
   * The controller mints the id, so `handleGenerateTheme`, `handleImport` and the eager fork all
   * create under a fresh `custom-…` key and **no input the panel accepts can collide with a
   * built-in theme**. Nothing the sidecar refuses is reachable from here, so the refusal is
   * injected.
   *
   * What is under test is still worth a case: the panel's own catch is all that stands between a
   * rejected write and an unhandled rejection, and it has to leave the draft alone so the user is
   * still looking at what they tried to save.
   */
  it('stays idle and keeps the draft when the create is refused', async () => {
    const editor = panel();
    openPanelOn(builtIn(0));

    const creates = wireCalls('themes.create');
    editor.handleGenerateTheme({
      brand: '#ff00ff',
      base: 'light',
      style: 'vibrant',
      harmony: 'auto',
      temperature: 'brand',
      highContrast: false,
      background: '',
      foreground: '',
      accent: ''
    });
    harness.faults.failNext('themes.create', new Error('Cannot overwrite a built-in theme'));

    await editor.handleSave();

    expect(wireCalls('themes.create')).toBe(creates + 1);
    expect(editor.saveStatus.peek()).toBe('idle');
    // The draft is untouched — nothing was activated and preview mode did not end, so the
    // user is still looking at what they tried to save.
    expect(editor.isDirty.peek()).toBe(true);
    // The generated name, because a seed carries none: what matters is that the draft is still
    // the one the refused save was made from.
    expect(editor.editingTheme.peek()?.name).toBe('My Theme');
    expect(editor.editingTheme.peek()?.palette?.brand).toBe('#ff00ff');
    expect(published.theme.activated).toEqual([]);
  }, 30_000);
});

describe('the other writes (S)', () => {
  it('duplicates from the gallery: a (Copy) row, no activation, no editor', async () => {
    const editor = panel();
    openPanelOn(builtIn(0));

    await editor.handleDuplicateTheme(builtIn(1));

    const rows = await customThemes();
    const copy = rows.find((row) => row.name === `${builtIn(1).name} (Copy)`);
    expect(copy).toBeDefined();
    expect(copy!.id).toMatch(/^custom-/);
    expect((copy!.config as ThemeConfig).isBuiltIn).toBe(false);
    // Duplicating is making a spare, not switching to it.
    expect(published.theme.activated).toEqual([]);
    expect(editor.step.peek()).toBe('choose');
    expect(editor.editingTheme.peek()).toBeNull();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: `Duplicated as "${builtIn(1).name} (Copy)"`
    });
  }, 30_000);

  it('deletes a custom draft back to the chooser, asking first', async () => {
    const editor = panel();
    openPanelOn(builtIn(0));

    // No draft: returns before the wire and before the confirm.
    const deletes = wireCalls('themes.delete');
    await editor.handleDelete();
    expect(wireCalls('themes.delete')).toBe(deletes);
    expect(asked()).toBe(0);

    // A custom one, made through the panel, goes — behind a named confirm.
    editor.handleCustomizeTheme(builtIn(1));
    await editor.handleSave();
    const copyId = editor.editingTheme.peek()!.id;
    await editor.handleDelete();
    expect(harness.fakes.confirm.asked.at(-1)).toMatchObject({
      title: 'Delete theme',
      variant: 'danger'
    });
    expect(wireCalls('themes.delete')).toBe(deletes + 1);
    expect(await customThemeById(copyId)).toBeUndefined();
    expect(published.theme.activated.at(-1)).toBe('monghoul-dark');
    expect(editor.step.peek()).toBe('choose');
    expect(editor.editingTheme.peek()).toBeNull();
    expect(editor.isDirty.peek()).toBe(false);

    // Declined: nothing reaches the wire.
    editor.handleCustomizeTheme(builtIn(1));
    await editor.handleSave();
    const keptId = editor.editingTheme.peek()!.id;
    harness.fakes.confirm.answer = false;
    await editor.handleDelete();
    expect(await customThemeById(keptId)).toBeDefined();
    expect(editor.step.peek()).toBe('refine');
    harness.fakes.confirm.answer = true;
    await editor.handleDelete();
  }, 30_000);

  it('re-activates the fallback from the gallery only when the deleted theme was active', async () => {
    const editor = panel();
    openPanelOn(builtIn(0));

    // Two customs, made through the gallery's Duplicate.
    await editor.handleDuplicateTheme(builtIn(1));
    await editor.handleDuplicateTheme(builtIn(2));
    const rows = await customThemes();
    const first = rows.find((row) => row.name === `${builtIn(1).name} (Copy)`)!;
    const second = rows.find((row) => row.name === `${builtIn(2).name} (Copy)`)!;

    // The active theme is the first one; deleting the OTHER must not switch anything.
    published.theme.setCurrent({ ...builtIn(1), id: first.id, isBuiltIn: false });
    published.theme.activated.length = 0;
    await editor.handleDeleteTheme({ ...builtIn(2), id: second.id, isBuiltIn: false });
    expect(await customThemeById(second.id)).toBeUndefined();
    expect(published.theme.activated).toEqual([]);

    // Deleting the active one does.
    await editor.handleDeleteTheme({ ...builtIn(1), id: first.id, isBuiltIn: false });
    expect(await customThemeById(first.id)).toBeUndefined();
    expect(published.theme.activated).toEqual(['monghoul-dark']);
  }, 30_000);

  it('backs out of a draft by reverting the preview, asking only when dirty', async () => {
    const editor = panel();
    const base = builtIn(0);
    openPanelOn(base);

    // Clean: no confirm, and the preview still goes back — entering refine previewed the fork.
    editor.handleCustomizeTheme(builtIn(1));
    published.theme.previews.length = 0;
    await editor.handleBack();
    expect(asked()).toBe(0);
    expect(published.theme.previews.at(-1)?.id).toBe(base.id);
    expect(editor.step.peek()).toBe('choose');
    expect(editor.editingTheme.peek()).toBeNull();

    // Dirty: Back asks the same question Close does, rather than discarding silently.
    editor.handleCustomizeTheme(builtIn(1));
    editor.handleThemeChange(recolour(editor.editingTheme.peek()!, '#abcdef'));
    published.theme.previews.length = 0;
    harness.fakes.confirm.answer = false;
    await editor.handleBack();
    expect(asked()).toBe(1);
    expect(editor.step.peek()).toBe('refine');
    expect(editor.editingTheme.peek()?.colors.primary).toBe('#abcdef');

    harness.fakes.confirm.answer = true;
    await editor.handleBack();
    expect(published.theme.previews.at(-1)?.id).toBe(base.id);
    expect(editor.isDirty.peek()).toBe(false);
    expect(editor.step.peek()).toBe('choose');
  });

  it('reverts the draft to how the SESSION started, keeping a fork its identity', () => {
    // Reverting to the pre-open active theme handed a fork a built-in identity, and the next
    // save's create then targeted a built-in id the sidecar rejects.
    const editor = panel();
    openPanelOn(builtIn(0));

    editor.handleCustomizeTheme(builtIn(1));
    const forkId = editor.editingTheme.peek()!.id;
    editor.handleThemeChange(recolour(editor.editingTheme.peek()!, '#abcdef'));
    editor.handleRevert();

    expect(editor.editingTheme.peek()?.id).toBe(forkId);
    expect(editor.editingTheme.peek()?.isBuiltIn).toBe(false);
    expect(editor.themeName.peek()).toBe(`${builtIn(1).name} (Custom)`);
    expect(editor.isNewTheme.peek()).toBe(true);
    expect(editor.isDirty.peek()).toBe(false);
    expect(published.theme.previews.at(-1)?.id).toBe(forkId);
  });
});

describe('closing (P · the unsaved-changes confirm)', () => {
  it('closes a clean panel without asking', async () => {
    const editor = panel();
    const base = builtIn(0);
    openPanelOn(base);
    editor.handleCustomizeTheme(builtIn(1));
    cssVars.clear();

    await editor.handleClose();
    expect(asked()).toBe(0);
    expect(published.drawer.closed.at(-1)).toBe('theme-editor');
    expect(editor.isOpen.peek()).toBe(false);
    // `painter.revert` previews the opening theme, then ends preview mode, because
    // `previewTheme(null)` alone restores nothing. The deactivate effect runs the same revert
    // again once the published stack says closed, so the tail is the baseline, then null.
    expect(published.theme.previews.slice(-2).map((theme) => theme?.id ?? null)).toEqual([
      base.id,
      null
    ]);
    expect(cssVars.get('--color-primary')).toBe(themeToCSSVariables(base)['--color-primary']);
  });

  it('asks before dropping unsaved changes, and honours both answers', async () => {
    const editor = panel();
    const base = builtIn(0);
    openPanelOn(base);
    editor.handleCustomizeTheme(builtIn(1));
    editor.handleThemeChange(recolour(editor.editingTheme.peek()!, '#ff00ff'));

    // Declined: the drawer stays open AND the preview stays applied, which is the pair that
    // makes "Cancel" mean cancel.
    harness.fakes.confirm.answer = false;
    cssVars.clear();
    await editor.handleClose();
    expect(asked()).toBe(1);
    expect(harness.fakes.confirm.asked.at(-1)).toMatchObject({
      title: 'Unsaved changes',
      confirmLabel: 'Close without saving',
      variant: 'danger'
    });
    expect(editor.isOpen.peek()).toBe(true);
    expect(editor.editingTheme.peek()?.colors.primary).toBe('#ff00ff');
    expect(cssVars.size).toBe(0);

    // Accepted: the opening theme's variables go back on the document, then the drawer closes.
    harness.fakes.confirm.answer = true;
    await editor.handleClose();
    expect(asked()).toBe(2);
    expect(cssVars.get('--color-primary')).toBe(themeToCSSVariables(base)['--color-primary']);
    expect(cssVars.get('--color-primary')).not.toBe('#ff00ff');
    expect(editor.isOpen.peek()).toBe(false);
  });
});

describe('import and export (C · S · E)', () => {
  it('writes the theme to the file the picker chose, and reports what used to be silent', async () => {
    const editor = panel();
    openPanelOn(builtIn(0));

    editor.handleCustomizeTheme(builtIn(1));
    editor.handleThemeChange({ ...editor.editingTheme.peek()!, name: 'Exported Fixture' });
    const draft = editor.editingTheme.peek()!;

    // Cancelled: the picker opened, nothing was written, nothing was said.
    harness.fakes.dialog.nextSaveFile = null;
    const writes = wireCalls('system.writeFile');
    await editor.handleExportTheme(draft);
    expect(harness.fakes.dialog.savedFile.at(-1)).toEqual({
      fileType: 'json',
      // `saveFile` appends the extension, so the base name carries the `.theme` half.
      defaultName: 'exported-fixture.theme'
    });
    expect(wireCalls('system.writeFile')).toBe(writes);
    expect(harness.fakes.toasts).toHaveLength(0);

    // A real file, written by the sidecar and read back off disk — confirmed with the path.
    const target = join(tempDir, 'exported.theme.json');
    harness.fakes.dialog.nextSaveFile = target;
    await editor.handleExportTheme(draft);
    expect(existsSync(target)).toBe(true);
    const written = JSON.parse(readFileSync(target, 'utf8')) as ThemeConfig;
    expect(written.name).toBe('Exported Fixture');
    expect(written.colors.primary).toBe(builtIn(1).colors.primary);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: 'Theme exported',
      detail: target
    });

    // A path the sidecar cannot write REPORTS now — the silence was the old defect.
    harness.fakes.dialog.nextSaveFile = join(tempDir, 'no', 'such', 'dir', 'x.json');
    await editor.handleExportTheme(draft);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Failed to export theme'
    });
  }, 30_000);

  it('imports a theme file, de-duplicates its name, and reports the ways one can be wrong', async () => {
    const editor = panel();
    openPanelOn(builtIn(0));

    // Cancelled: nothing read, nothing changed.
    harness.fakes.dialog.nextOpenFile = null;
    const reads = wireCalls('system.readFile');
    await editor.handleImport();
    expect(harness.fakes.dialog.openedFile.at(-1)).toBe('theme');
    expect(wireCalls('system.readFile')).toBe(reads);
    expect(editor.step.peek()).toBe('choose');

    // A JSON file that is not a theme — the missing-fields guard, in a toast now.
    const notATheme = join(tempDir, 'not-a-theme.json');
    writeFileSync(notATheme, JSON.stringify({ hello: 'world' }));
    harness.fakes.dialog.nextOpenFile = notATheme;
    await editor.handleImport();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Could not import theme',
      detail: 'The file is missing "name" or "colors".'
    });
    expect(editor.step.peek()).toBe('choose');

    // A file that is not JSON at all — the parser's own message as the detail.
    const notJson = join(tempDir, 'not-json.json');
    writeFileSync(notJson, 'this is not json');
    harness.fakes.dialog.nextOpenFile = notJson;
    await editor.handleImport();
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Could not import theme'
    });

    // A real one: validated, given a fresh id, previewed, and marked new so Save creates it.
    const good = join(tempDir, 'good.theme.json');
    writeFileSync(good, JSON.stringify({ ...builtIn(2), name: 'Imported Fixture' }));
    harness.fakes.dialog.nextOpenFile = good;
    await editor.handleImport();
    expect(editor.step.peek()).toBe('refine');
    expect(editor.isNewTheme.peek()).toBe(true);
    expect(editor.isDirty.peek()).toBe(true);
    expect(editor.themeName.peek()).toBe('Imported Fixture');
    expect(editor.editingTheme.peek()!.id).toMatch(/^custom-/);
    expect(editor.editingTheme.peek()!.isBuiltIn).toBe(false);
    expect(published.theme.previews.at(-1)?.name).toBe('Imported Fixture');
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: 'Imported "Imported Fixture"'
    });

    // The de-dupe runs against the real `themes.getAll`: save the first, import again.
    await editor.handleSave();
    harness.fakes.dialog.nextOpenFile = good;
    await editor.handleImport();
    expect(editor.themeName.peek()).toBe('Imported Fixture (2)');

    // And a file the sidecar cannot read reports too, keeping the draft.
    harness.fakes.dialog.nextOpenFile = join(tempDir, 'missing.json');
    await editor.handleImport();
    expect(editor.step.peek()).toBe('refine');
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'error',
      message: 'Could not import theme'
    });
  }, 30_000);
});

describe('the footer’s dropdown, once a custom theme exists (P · S)', () => {
  it('draws a custom theme’s swatches from its stored config, defaults included', async () => {
    const editor = panel();
    const selector = harness.root.api.ensureFooter().ensureThemeSelector();
    openPanelOn(builtIn(0));

    // One custom theme through the panel, and one written straight over the wire whose colours
    // are NOT strings — the config column is JSON, so nothing between `themes.create` and the
    // swatch walk narrows it.
    editor.handleCustomizeTheme(builtIn(1));
    await editor.handleSave();
    const realId = editor.editingTheme.peek()!.id;
    const oddId = `custom-odd-${Date.now()}`;
    await harness.trpc.themes.create.mutate({
      id: oddId,
      name: 'Odd Config',
      config: { id: oddId, name: 'Odd Config', colors: { background: 42, primary: null } }
    });

    await harness.root.api.theme.all.refetch();
    const rows = harness.root.api.theme.all.data.peek()!;
    // What `themeSelector.bridge.ts` pushes, from the same subscription.
    selector.themeConfigs.set(rows);

    const map = selector.previewMap.peek();
    // Read off the STORED config rather than off the built-in it was copied from: the copy
    // went through `validateTheme`, which is free to normalise what it wrote.
    const storedConfig = (await customThemeById(realId))!.config as ThemeConfig;
    expect(map.get(realId)?.[2]).toBe(storedConfig.colors.primary);
    // Every non-string colour falls back to the hard-coded swatch rather than rendering
    // `42` as a CSS colour. The fallbacks are `extractPreviewColors`' own (`theme/preview.ts`).
    expect(map.get(oddId)).toEqual([
      '#18181c',
      '#1f1f25',
      '#2cba7a',
      '#259d67',
      '#e1e4e8',
      '#e45858'
    ]);
    expect(selector.getPreviewColors(oddId)).toHaveLength(6);
  }, 30_000);
});
