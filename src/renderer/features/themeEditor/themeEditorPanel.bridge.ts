/**
 * Unwraps `themeEditorPanelController`'s signals into the plain-value controller the
 * view expects.
 *
 * **No react-query read at all**: the theme list the choose grid renders is fetched by
 * `ChooseBase` itself, and everything else the panel needs from React arrives through
 * `deps.theme`.
 *
 * It does own two DOM listeners. See below.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type { themeEditorPanelController } from '@renderer/features/themeEditor/themeEditorPanel.controller';
import type { ThemeEditorPanelController } from '@renderer/features/themeEditor/themeEditorPanel.types';
import { useEffect, useMemo } from 'react';

type Api = CtrlApi<typeof themeEditorPanelController>;

/** Whether nothing has the focus, so the key press lands on `document.body`. */
function nothingFocused(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  return target === document.body || target === document.documentElement;
}

export function useThemeEditorPanelBridge(api: Api): ThemeEditorPanelController {
  const isOpen = useValue(api.isOpen);
  const step = useValue(api.step);
  const editingTheme = useValue(api.editingTheme);
  const themeName = useField(api.themeName);
  const isDirty = useValue(api.isDirty);
  const saveStatus = useValue(api.saveStatus);
  const isNewTheme = useValue(api.isNewTheme);
  const forkedFromName = useValue(api.forkedFromName);
  const generateForm = useValue(api.generateForm);
  const adjustments = useValue(api.adjustments);
  const contrastWarning = useValue(api.contrastWarning);
  const modifiedColorFields = useValue(api.modifiedColorFields);
  const recentColors = useValue(api.recentColors);
  const canUndo = useValue(api.canUndo);
  const canRedo = useValue(api.canRedo);
  const currentThemeId = useValue(api.currentThemeId);

  /**
   * Ctrl+S or Cmd+S saves: a `window` keydown listener, so it lives in the bridge. `preventDefault`
   * fires whenever the listener is attached, even when the inner guard declines. It is
   * bubble-phase, so it runs only when no keybinding took the key: `editor.format`, on the same
   * key, steps aside in the `themeEditor` context (`data-kb-context` and `data-kb-idle` in the
   * view). `api.handleSave` is stable, so the listener attaches once per open. The guards read the
   * unwrapped values, so the dependency list is honest; `themeEditorPanel.bridge.client.test.tsx` fails
   * when one is dropped.
   */
  useEffect(() => {
    if (!isOpen || step !== 'refine' || !editingTheme) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        if (isDirty && saveStatus !== 'saving') void api.handleSave();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [api, isOpen, step, editingTheme, isDirty, saveStatus]);

  /**
   * Ctrl+Z / Ctrl+Shift+Z (and Ctrl+Y) when NOTHING has the focus, attached under the same
   * conditions as Ctrl+S. A click on the panel's background leaves the focus on `document.body`,
   * which is outside the panel's React tree, so `useUndoKeys` on the `<section>` cannot see it.
   * Every key from inside the panel, portals included, goes through that hook instead.
   *
   * The aggregation builder has a window-level Ctrl+Z too, and both would act on one key
   * press. This one listens in the capture phase, so it runs first, and it stops the key when it
   * takes it. With the focus anywhere else, it steps aside.
   */
  useEffect(() => {
    if (!isOpen || step !== 'refine' || !editingTheme) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      if (!nothingFocused(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (key === 'y' || (key === 'z' && e.shiftKey)) {
        api.handleRedo();
      } else {
        api.handleUndo();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [api, isOpen, step, editingTheme]);

  return useMemo(
    () => ({
      isOpen,
      step,
      editingTheme,
      themeName: themeName.value,
      // Setters come off `api`, wrapped: an olas `set` is `this`-dependent, so
      // handing `api.themeName.set` out as a value throws on the first keystroke.
      // `api` is the only dep because the `useField` result's identity is
      // not stable.
      setThemeName: (name: string) => api.themeName.set(name),
      isDirty,
      setIsDirty: (dirty: boolean) => api.isDirty.set(dirty),
      saveStatus,
      isNewTheme,
      forkedFromName,
      generateForm,
      handleGenerateFormChange: api.handleGenerateFormChange,
      adjustments,
      contrastWarning,
      modifiedColorFields,
      recentColors,
      handleColorUsed: api.handleColorUsed,
      canUndo,
      canRedo,
      currentThemeId,
      handleClose: api.handleClose,
      handleApplyTheme: api.handleApplyTheme,
      handleCustomizeTheme: api.handleCustomizeTheme,
      handleGenerateTheme: api.handleGenerateTheme,
      handlePreviewGenerated: api.handlePreviewGenerated,
      handleThemeChange: api.handleThemeChange,
      handleAdjustChange: api.handleAdjustChange,
      handleAdjustCommit: api.handleAdjustCommit,
      handleResetAdjustments: api.handleResetAdjustments,
      handleUndo: api.handleUndo,
      handleRedo: api.handleRedo,
      handleCompareStart: api.handleCompareStart,
      handleCompareEnd: api.handleCompareEnd,
      handleBack: api.handleBack,
      handleSave: api.handleSave,
      handleDelete: api.handleDelete,
      handleDeleteTheme: api.handleDeleteTheme,
      handleDuplicateTheme: api.handleDuplicateTheme,
      handleRevert: api.handleRevert,
      handleExportTheme: api.handleExportTheme,
      handleImport: api.handleImport
    }),
    [
      api,
      isOpen,
      step,
      editingTheme,
      themeName.value,
      isDirty,
      saveStatus,
      isNewTheme,
      forkedFromName,
      generateForm,
      adjustments,
      contrastWarning,
      modifiedColorFields,
      recentColors,
      canUndo,
      canRedo,
      currentThemeId
    ]
  );
}
