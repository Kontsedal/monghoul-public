/**
 * The Theme Editor drawer: a library, with an editor behind Customize; a built-in forks at once,
 * so Save has no silent fork. Mounted always, so every session signal resets on open. Paint rules
 * are in `themeEditorPanel.paint.ts`, and the open draft is `themeEditorPanel.draft.ts`.
 */
import { computed, createMutation, defineController, signal } from '@kontsedal/olas-core';
import type { DrawerId } from '@renderer/platform/viewTypes';
import { textContrastWarning } from '@renderer/theme/adjustments';
import { getDefaultTheme } from '@renderer/theme/defaults';
import { buildThemeFromSeed, type ThemeSeed } from '@renderer/theme/generate';
import { validateTheme } from '@renderer/theme/resolver';
import type { ThemeConfig } from '@renderer/theme/types';
import { createThemeDraft } from './themeEditorPanel.draft';
import { exportTheme, importTheme, message } from './themeEditorPanel.io';
import { createThemeLibrary, FALLBACK_THEME_ID } from './themeEditorPanel.library';
import { createThemePainter, deepClone } from './themeEditorPanel.paint';
import { createRecentColors } from './themeEditorPanel.recent';
import {
  GENERATE_FORM_DEFAULTS,
  type GenerateFormState,
  type SaveStatus,
  type Step
} from './themeEditorPanel.types';

/** This panel's id in `DrawerContext`'s stack. */
const DRAWER_ID: DrawerId = 'theme-editor';

/** How long the Save button says Saved before falling back to its label. */
const SAVED_STATUS_MS = 2000;

export const themeEditorPanelController = defineController((ctx) => {
  const step = signal<Step>('choose');
  const saveStatus = signal<SaveStatus>('idle');
  const isNewTheme = signal(false);
  /** The built-in a draft was forked from — feeds the "Based on X" notice. */
  const forkedFromName = signal<string | null>(null);
  /** Kept here, since refine unmounts the gallery and Back must find the form as left. */
  const generateForm = signal<GenerateFormState>(GENERATE_FORM_DEFAULTS);

  /** Persisted as the theme id, so the format stays; `deps.now()` lets a test pin it. */
  const makeNewThemeId = (): string => `custom-${ctx.deps.now().toString(36)}`;

  /**
   * What is painted and what to restore, outside the reactive graph (`themeEditorPanel.paint.ts`).
   */
  const painter = createThemePainter(ctx.deps.theme, ctx.deps.theme.current());

  /** The open draft: its name, sliders, undo steps and session. See `themeEditorPanel.draft.ts`. */
  const themeDraft = createThemeDraft(ctx, painter);
  const { editingTheme, themeName, isDirty } = themeDraft;

  const { recentColors, handleColorUsed } = createRecentColors();

  /** A refine session starts here: a fresh base and baseline, zeroed sliders, empty history. */
  function startEditSession(theme: ThemeConfig, dirtyAtEntry: boolean): void {
    // The session takes the paint over from the New theme form's preview, if one was up.
    painter.releaseSeed();
    // The last apply's Undo ends here, before it could paint over the draft.
    endUndo();
    themeDraft.startSession(theme, dirtyAtEntry);
  }

  /** A `computed` for the bridge; the effects' previous-value guards protect them. */
  const isOpen = computed(() => ctx.deps.drawer.isOpen(DRAWER_ID));

  const currentThemeId = computed(() => ctx.deps.theme.current().id);

  /** The Adjust section's live floor warning. Pure math over the draft. */
  const contrastWarning = computed(() => {
    const editing = editingTheme.value;
    return editing ? textContrastWarning(editing) : null;
  });

  /** Previous `isOpen`; `null` until the effect has run once (React's mount pass). */
  let resetSeenOpen: boolean | null = null;

  // When the panel opens, snapshot the current theme and clear the last session. This effect
  // only writes the session signals: reading one would add it to the effect's deps and re-trigger
  // the reset mid-edit, wiping the draft.
  ctx.effect(() => {
    const open = isOpen.value;
    // The guard a React dependency array gives for free, and it is load-bearing: without it the
    // `deps.theme.current()` read below re-triggers this effect on every preview and the draft is
    // wiped mid-edit.
    if (open === resetSeenOpen) return;
    resetSeenOpen = open;
    if (!open) return;

    painter.setBaseline(ctx.deps.theme.current());
    painter.releaseSeed();
    step.set('choose');
    editingTheme.set(null);
    isDirty.set(false);
    saveStatus.set('idle');
    isNewTheme.set(false);
    forkedFromName.set(null);
    generateForm.set(GENERATE_FORM_DEFAULTS);
    themeDraft.endSession();
  });

  /** Previous `isOpen`, starting `false`. */
  let wasOpen = false;

  // When the panel deactivates by any path (close button or programmatic), revert
  // the live preview to the theme that was active when it opened, then end preview mode.
  ctx.effect(() => {
    const open = isOpen.value;
    // The revert is BOTH halves of the paint. The CSS variables alone leave the chrome correct
    // and the editor still painted in the theme the user backed out of.
    if (wasOpen && !open) {
      painter.revert();
    }
    wasOpen = open;
  });

  /** After every theme write: refetch the three theme reads, not awaited. */
  function onThemesWritten(): void {
    void ctx.deps.theme.refreshThemes();
  }

  const createTheme = createMutation(ctx, {
    id: 'themes.create',
    mutate: (
      vars: { id: string; name: string; config: Record<string, unknown> },
      { signal }
    ): Promise<unknown> => ctx.deps.trpc.themes.create.mutate(vars, { signal }),
    onSuccess: onThemesWritten
  });

  const updateTheme = createMutation(ctx, {
    id: 'themes.update',
    mutate: (
      vars: { id: string; name: string; config: Record<string, unknown> },
      { signal }
    ): Promise<unknown> => ctx.deps.trpc.themes.update.mutate(vars, { signal }),
    onSuccess: onThemesWritten
  });

  const deleteTheme = createMutation(ctx, {
    id: 'themes.delete',
    mutate: (themeId: string, { signal }): Promise<unknown> =>
      ctx.deps.trpc.themes.delete.mutate(themeId, { signal }),
    onSuccess: onThemesWritten
  });

  // Apply, duplicate and the card menu's delete. See `themeEditorPanel.library.ts`.
  const { handleApplyTheme, handleDuplicateTheme, handleDeleteTheme, endUndo } = createThemeLibrary(
    ctx,
    {
      painter,
      generateForm,
      editingTheme,
      createTheme,
      deleteTheme,
      makeNewThemeId
    }
  );

  // Handle close — warn about unsaved changes, revert, end preview mode.
  async function handleClose(): Promise<void> {
    if (isDirty.value && editingTheme.value) {
      // `deps.confirm`, not `window.confirm`: the native dialog is the only place in the app that
      // raises an OS-chrome box, it ignores the theme the user is in the middle of editing, and
      // it blocks the whole webview while it is up.
      const confirmed = await ctx.deps.confirm.ask({
        title: 'Unsaved changes',
        message: 'You have unsaved changes. Close without saving?',
        confirmLabel: 'Close without saving',
        variant: 'danger'
      });
      // The guard precedes the close: a declined confirm must leave the drawer open *and* the
      // preview applied.
      if (!confirmed) return;
    }
    // Both paths revert, and the not-dirty one has to as well: opening a draft previews it
    // without setting `isDirty`, so a close after only opening one would leave that theme
    // applied until the deactivate effect caught it.
    painter.revert();
    ctx.deps.drawer.close(DRAWER_ID);
  }

  /** A custom theme is edited in place; a built-in forks here, before any edit. */
  function handleCustomizeTheme(theme: ThemeConfig): void {
    const validated = validateTheme(deepClone(theme));
    let draft = validated;
    if (theme.isBuiltIn) {
      draft = {
        ...validated,
        id: makeNewThemeId(),
        name: `${validated.name} (Custom)`,
        isBuiltIn: false
      };
      forkedFromName.set(validated.name);
      isNewTheme.set(true);
    } else {
      forkedFromName.set(null);
      isNewTheme.set(false);
    }
    editingTheme.set(draft);
    themeName.set(draft.name);
    // An untouched fork closes without a prompt; the fork alone is not an edit.
    isDirty.set(false);
    startEditSession(draft, false);
    painter.paint(draft);
    step.set('refine');
  }

  /**
   * Built here, since only `makeNewThemeId` mints ids and the fonts come from the painter's
   * baseline.
   */
  function handleGenerateTheme(seed: ThemeSeed): void {
    const theme = buildThemeFromSeed(seed, painter.baseline());
    const validated = validateTheme(deepClone({ ...theme, id: makeNewThemeId() }));
    editingTheme.set(validated);
    themeName.set(validated.name);
    isNewTheme.set(true);
    isDirty.set(true);
    forkedFromName.set(null);
    startEditSession(validated, true);
    painter.paint(validated);
    step.set('refine');
  }

  /** Every edit to the New theme form, whole. The signal is the form's memory across steps. */
  function handleGenerateFormChange(state: GenerateFormState): void {
    generateForm.set(state);
  }

  /** A no-op while a refine session owns the paint. */
  function handlePreviewGenerated(seed: ThemeSeed | null): void {
    if (editingTheme.value) return;
    if (seed) painter.paintSeed(seed);
    else painter.takeDownSeed();
  }

  /** While held: paint the pre-edit theme. No signal moves, so nothing re-renders the panel. */
  function handleCompareStart(): void {
    if (!editingTheme.value) return;
    painter.paint(painter.baseline());
  }

  function handleCompareEnd(): void {
    const editing = editingTheme.value;
    if (!editing) return;
    painter.paint(editing);
  }

  // Back to choose step. The same discard confirm Close has: without it, Back would be the one exit
  // that throws dirty edits away silently.
  async function handleBack(): Promise<void> {
    if (isDirty.value && editingTheme.value) {
      const confirmed = await ctx.deps.confirm.ask({
        title: 'Unsaved changes',
        message: 'You have unsaved changes. Go back without saving?',
        confirmLabel: 'Discard changes',
        variant: 'danger'
      });
      if (!confirmed) return;
    }
    // Restore the pre-edit paint unconditionally: the refine step previews its draft on entry,
    // so a not-dirty Back still has a preview to take down.
    ctx.deps.theme.previewTheme(painter.baseline());
    step.set('choose');
    editingTheme.set(null);
    isDirty.set(false);
    isNewTheme.set(false);
    forkedFromName.set(null);
    themeDraft.endSession();
  }

  async function handleSave(): Promise<void> {
    const editing = editingTheme.value;
    if (!editing) return;
    saveStatus.set('saving');
    try {
      const updated: ThemeConfig = { ...editing, name: themeName.value };

      if (isNewTheme.value) {
        await createTheme.run({
          id: updated.id,
          name: updated.name,
          config: updated as unknown as Record<string, unknown>
        });
        isNewTheme.set(false);
      } else {
        await updateTheme.run({
          id: updated.id,
          name: updated.name,
          config: updated as unknown as Record<string, unknown>
        });
      }
      await ctx.deps.theme.setActiveTheme(updated.id);

      // What was ACTIVATED is settled whatever the draft did meanwhile.
      painter.setBaseline(updated);
      forkedFromName.set(null);
      saveStatus.set('saved');
      // Untracked on purpose: closing the panel within 2s must not cancel it. Pinned by a
      // dispose-does-not-cancel test.
      setTimeout(() => saveStatus.set('idle'), SAVED_STATUS_MS);

      /* Finalise only if the draft did not move during the write, or newer edits would be lost. */
      if (editingTheme.value === editing) {
        ctx.deps.theme.previewTheme(null);
        themeDraft.settleSession(updated);
      }
    } catch (error) {
      // The toast matters: without it the Save button drops back to its resting state and the
      // user is left with unsaved edits and no reason.
      ctx.deps.log.error('Failed to save theme', error);
      ctx.deps.toast.error('Failed to save theme', { detail: message(error) });
      saveStatus.set('idle');
    }
  }

  /** Confirmed. The active theme is the painter's baseline: `current()` is the draft here. */
  async function handleDelete(): Promise<void> {
    const editing = editingTheme.value;
    if (!editing || editing.isBuiltIn) return;
    const confirmed = await ctx.deps.confirm.ask({
      title: 'Delete theme',
      message: `Delete "${editing.name}"? This cannot be undone.`,
      confirmLabel: 'Delete',
      variant: 'danger'
    });
    if (!confirmed) return;
    const activeThemeId = painter.baseline().id;
    try {
      await deleteTheme.run(editing.id);
      step.set('choose');
      editingTheme.set(null);
      isDirty.set(false);
      // The deleted draft is still painted. Put the active theme back when it was another one.
      if (activeThemeId !== editing.id) {
        painter.revert();
        return;
      }
      // After the draft is cleared, because the apply's completion guard reads it.
      await handleApplyTheme(getDefaultTheme(FALLBACK_THEME_ID), { offerUndo: false });
    } catch (error) {
      ctx.deps.log.error('Failed to delete theme', error);
      ctx.deps.toast.error('Failed to delete theme', { detail: message(error) });
    }
  }

  // The file half lives in `themeEditorPanel.io.ts` — dialogs, bytes and their toasts. The two
  // handlers here keep only the state decisions.
  async function handleExportTheme(theme: ThemeConfig): Promise<void> {
    await exportTheme(ctx.deps, theme);
  }

  async function handleImport(): Promise<void> {
    const validated = await importTheme(ctx.deps, makeNewThemeId);
    if (!validated) return;
    editingTheme.set(validated);
    themeName.set(validated.name);
    isNewTheme.set(true);
    isDirty.set(true);
    forkedFromName.set(null);
    startEditSession(validated, true);
    painter.paint(validated);
    step.set('refine');
  }

  return {
    isOpen,
    step,
    editingTheme,
    themeName,
    isDirty,
    saveStatus,
    isNewTheme,
    forkedFromName,
    generateForm,
    adjustments: themeDraft.adjustments,
    contrastWarning,
    modifiedColorFields: themeDraft.modifiedColorFields,
    recentColors,
    handleColorUsed,
    canUndo: themeDraft.canUndo,
    canRedo: themeDraft.canRedo,
    currentThemeId,
    handleClose,
    handleApplyTheme,
    handleCustomizeTheme,
    handleGenerateTheme,
    handleGenerateFormChange,
    handlePreviewGenerated,
    handleThemeChange: themeDraft.handleThemeChange,
    handleAdjustChange: themeDraft.handleAdjustChange,
    handleAdjustCommit: themeDraft.handleAdjustCommit,
    handleResetAdjustments: themeDraft.handleResetAdjustments,
    handleUndo: themeDraft.handleUndo,
    handleRedo: themeDraft.handleRedo,
    handleCompareStart,
    handleCompareEnd,
    handleBack,
    handleSave,
    handleDelete,
    handleDeleteTheme,
    handleDuplicateTheme,
    handleRevert: themeDraft.handleRevert,
    handleExportTheme,
    handleImport
  };
});
