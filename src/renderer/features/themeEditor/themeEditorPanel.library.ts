/**
 * The theme library's operations: apply, duplicate and the card menu's delete.
 *
 * These act on the library and on the active theme. The controller keeps the draft's lifecycle and
 * Save, and `themeEditorPanel.draft.ts` the session base, the undo history and Revert. The
 * controller hands in the painter, the two writes and the two signals the apply reads.
 */
import type { Ctx, Mutation, Signal } from '@kontsedal/olas-core';
import { getDefaultTheme } from '@renderer/theme/defaults';
import { validateTheme } from '@renderer/theme/resolver';
import type { ThemeConfig } from '@renderer/theme/types';
import { message } from './themeEditorPanel.io';
import type { ThemePainter } from './themeEditorPanel.paint';
import { deepClone } from './themeEditorPanel.paint';
import type { GenerateFormState } from './themeEditorPanel.types';

/**
 * Where both delete paths land, applied through `handleApplyTheme` so the painter's baseline and
 * preview mode follow. A bare `setActiveTheme` would leave the deleted theme painted on the app.
 */
export const FALLBACK_THEME_ID = 'monghoul-dark';

type ThemeWrite = Mutation<{ id: string; name: string; config: Record<string, unknown> }, unknown>;

/** What the library reads and writes of the controller. The list is the coupling. */
export interface ThemeLibraryCollaborators {
  painter: ThemePainter;
  generateForm: Signal<GenerateFormState>;
  editingTheme: Signal<ThemeConfig | null>;
  createTheme: ThemeWrite;
  deleteTheme: Mutation<string, unknown>;
  makeNewThemeId: () => string;
}

export function createThemeLibrary(
  ctx: Ctx,
  {
    painter,
    generateForm,
    editingTheme,
    createTheme,
    deleteTheme,
    makeNewThemeId
  }: ThemeLibraryCollaborators
) {
  /** Which Apply is current. A stale completion must not end a newer session's preview. */
  let applyToken = 0;
  /**
   * Which apply toast's Undo is live. A newer apply and the start of a refine session move it,
   * so an older toast's Undo does nothing.
   */
  let undoGeneration = 0;

  /** The key of the "Theme applied" toast: the next apply replaces it. */
  const APPLY_TOAST_KEY = 'theme-apply';

  /** A refine session starts: the last apply's Undo ends, even after Back, and its toast goes. */
  function endUndo(): void {
    undoGeneration++;
    ctx.deps.toast.dismiss?.(APPLY_TOAST_KEY);
  }

  /**
   * The gallery click: apply the theme and STAY in the gallery. The paint is immediate; the
   * persisted write follows; `previewTheme(null)` comes AFTER the awaited write, because while
   * preview mode is on the write's own refetch-driven re-apply is suppressed and ending preview
   * first would let a stale refetch land over the instant paint.
   *
   * A gallery click that changes the theme toasts "Theme applied" with an Undo, which applies the
   * theme before it. The delete fallback and the Undo itself pass `offerUndo: false`.
   */
  async function handleApplyTheme(
    theme: ThemeConfig,
    { offerUndo = true }: { offerUndo?: boolean } = {}
  ): Promise<void> {
    const previous = painter.baseline();
    const validated = validateTheme(deepClone(theme));
    // An applied theme and a live preview are two claims on the same colours, so the apply wins
    // and the checkbox goes off. The form keeps its seed; only the painting stops.
    const form = generateForm.value;
    if (form.open && form.livePreview) generateForm.set({ ...form, livePreview: false });
    painter.releaseSeed();
    // A completion is only allowed to touch shared state while it is still the LATEST apply and
    // no refine session has started under it: a slow write resolving after "Customize" would
    // otherwise end the newer session's preview mode, and the provider would repaint the
    // persisted theme over the draft being edited.
    const token = ++applyToken;
    const stillMine = () => token === applyToken && editingTheme.value === null;
    painter.paint(validated);
    try {
      await ctx.deps.theme.setActiveTheme(theme.id);
      if (!stillMine()) return;
      ctx.deps.theme.previewTheme(null);
      // An explicit apply is the new revert baseline. Without this, closing the drawer would
      // put the theme from open time back over the one just applied.
      painter.setBaseline(validated);
      if (offerUndo && previous.id !== theme.id) {
        const generation = ++undoGeneration;
        ctx.deps.toast.success(`Theme "${theme.name}" applied`, {
          key: APPLY_TOAST_KEY,
          action: { label: 'Undo', onClick: () => undoApply(validated, previous.id, generation) }
        });
      }
    } catch (error) {
      ctx.deps.log.error('Failed to apply theme', error);
      ctx.deps.toast.error('Failed to apply theme', { detail: message(error) });
      if (!stillMine()) return;
      painter.setBaseline(previous);
      painter.revert();
    }
  }

  /**
   * The Undo of an apply: activate `previousId` again, but only while `applied` is still the
   * active theme. The theme is read again at the click. The snapshot from the apply could be a
   * theme deleted since, and A to B to C would leave B's Undo able to put A over C.
   *
   * The sidecar makes the check and the write in one step (`themes.setActiveIf`), so a theme
   * another window applied since also stops it. A stopped Undo changes nothing.
   *
   * Every local check runs before any paint or write: a refine session that started after the
   * apply ends its Undo, so the Undo cannot paint over a draft and keep the old baseline.
   */
  async function undoApply(
    applied: ThemeConfig,
    previousId: string,
    generation: number
  ): Promise<void> {
    if (generation !== undoGeneration || editingTheme.value !== null) return;
    if (painter.baseline().id !== applied.id) return;
    const token = ++applyToken;
    const stillMine = () => token === applyToken && editingTheme.value === null;
    let result: Awaited<ReturnType<typeof ctx.deps.trpc.themes.setActiveIf.mutate>>;
    try {
      result = await ctx.deps.trpc.themes.setActiveIf.mutate({
        themeId: previousId,
        expectedActiveId: applied.id
      });
    } catch (error) {
      ctx.deps.log.error('Failed to undo the theme change', error);
      ctx.deps.toast.error('Failed to undo the theme change', { detail: message(error) });
      return;
    }
    if (!result.applied || !stillMine()) return;
    const restored = validateTheme(deepClone(result.theme.config as unknown as ThemeConfig));
    painter.paint(restored);
    painter.setBaseline(restored);
    // The provider reads the active theme again, so its own state follows the write.
    await ctx.deps.theme.refreshThemes();
    if (stillMine()) ctx.deps.theme.previewTheme(null);
  }

  /**
   * The card menu's Duplicate: create "X (Copy)" and stay in the gallery. It does NOT activate
   * the copy or open the editor — duplicating is making a spare, not switching to it.
   */
  async function handleDuplicateTheme(theme: ThemeConfig): Promise<void> {
    const newId = makeNewThemeId();
    const copy: ThemeConfig = {
      ...validateTheme(deepClone(theme)),
      id: newId,
      name: `${theme.name} (Copy)`,
      isBuiltIn: false
    };
    try {
      await createTheme.run({
        id: newId,
        name: copy.name,
        config: copy as unknown as Record<string, unknown>
      });
      ctx.deps.toast.success(`Duplicated as "${copy.name}"`);
    } catch (error) {
      ctx.deps.log.error('Failed to duplicate theme', error);
      ctx.deps.toast.error('Failed to duplicate theme', { detail: message(error) });
    }
  }

  /**
   * The card menu's Delete. It asks for confirmation first, like every other delete.
   */
  async function handleDeleteTheme(theme: ThemeConfig): Promise<void> {
    const confirmed = await ctx.deps.confirm.ask({
      title: 'Delete theme',
      message: `Delete "${theme.name}"? This cannot be undone.`,
      confirmLabel: 'Delete',
      variant: 'danger'
    });
    if (!confirmed) return;
    // Read *before* the round trip. A snapshot read outside a `computed` is normally a hazard;
    // here it is the semantics being preserved.
    const activeThemeId = ctx.deps.theme.current().id;
    try {
      await deleteTheme.run(theme.id);
      // If we deleted the currently active theme, switch to default
      if (activeThemeId === theme.id) {
        await handleApplyTheme(getDefaultTheme(FALLBACK_THEME_ID), { offerUndo: false });
      }
    } catch (error) {
      ctx.deps.log.error('Failed to delete theme', error);
      ctx.deps.toast.error('Failed to delete theme', { detail: message(error) });
    }
  }

  return { handleApplyTheme, handleDuplicateTheme, handleDeleteTheme, endUndo };
}
