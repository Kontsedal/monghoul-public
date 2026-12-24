/**
 * The draft of the theme editor's refine step: the edited theme and its name, the sliders over it,
 * the undo steps, and the session that Revert goes back to. The controller decides when a session
 * starts, ends or is saved.
 */
import { type Ctx, computed, createField, signal } from '@kontsedal/olas-core';
import { type ThemeAdjustments, ZERO_ADJUSTMENTS } from '@renderer/theme/adjustments';
import type { ThemeConfig } from '@renderer/theme/types';
import { type AdjustGesture, createAdjustSliders } from './themeEditorPanel.adjust';
import { modifiedColors } from './themeEditorPanel.colorFilter';
import { createUndoHistory } from './themeEditorPanel.history';
import { deepClone, type ThemePainter } from './themeEditorPanel.paint';

/** Undo depth. Entries are references to immutable snapshots, so 50 is cheap. */
const UNDO_LIMIT = 50;

/**
 * One undo step, with the slider `base` and the name, so an undo neither compounds nor loses the
 * name.
 */
interface UndoEntry {
  theme: ThemeConfig;
  adjustments: ThemeAdjustments;
  base: ThemeConfig | null;
  name: string;
}

export function createThemeDraft(ctx: Ctx, painter: ThemePainter) {
  const editingTheme = signal<ThemeConfig | null>(null);
  const themeName = createField<string>(ctx, '');
  const isDirty = signal(false);
  /** Absolute over `gesture.base`, so they never compound; a manual edit commits them. */
  const adjustments = signal<ThemeAdjustments>(ZERO_ADJUSTMENTS);
  const canUndo = signal(false);
  const canRedo = signal(false);

  /** The sliders' snapshot and the gesture in progress. See `themeEditorPanel.adjust.ts`. */
  const gesture: AdjustGesture<UndoEntry> = { base: null, preDrag: null };

  /** The draft at session start, for Revert: a fork reverts to the fork, never to a built-in id. */
  const sessionBase = signal<ThemeConfig | null>(null);

  /** The colour fields the draft changed since the session's start, for Modified only. */
  const modifiedColorFields = computed(() => modifiedColors(sessionBase.value, editingTheme.value));

  /** A generated or imported draft starts dirty, so Revert keeps Create & apply on. */
  let sessionDirtyAtEntry = false;

  const history = createUndoHistory<UndoEntry>(UNDO_LIMIT, (undoable, redoable) => {
    canUndo.set(undoable);
    canRedo.set(redoable);
  });

  function currentEntry(): UndoEntry | null {
    const theme = editingTheme.value;
    if (!theme) return null;
    return { theme, adjustments: adjustments.value, base: gesture.base, name: themeName.value };
  }

  /** Capture the state as it is NOW, before the caller changes it. */
  function pushUndo(): void {
    const entry = currentEntry();
    if (entry) history.push(entry);
  }

  /** A fresh base and baseline, zeroed sliders, empty history. */
  function startSession(theme: ThemeConfig, dirtyAtEntry: boolean): void {
    sessionBase.set(theme);
    sessionDirtyAtEntry = dirtyAtEntry;
    gesture.base = theme;
    adjustments.set(ZERO_ADJUSTMENTS);
    gesture.preDrag = null;
    history.clear();
  }

  /** No session: nothing to revert to, undo or adjust. The caller clears the draft itself. */
  function endSession(): void {
    adjustments.set(ZERO_ADJUSTMENTS);
    gesture.base = null;
    sessionBase.set(null);
    sessionDirtyAtEntry = false;
    gesture.preDrag = null;
    history.clear();
  }

  /** The saved draft is the new base of the same session, and it is clean. */
  function settleSession(updated: ThemeConfig): void {
    editingTheme.set(updated);
    sessionBase.set(updated);
    sessionDirtyAtEntry = false;
    gesture.base = updated;
    adjustments.set(ZERO_ADJUSTMENTS);
    gesture.preDrag = null;
    isDirty.set(false);
  }

  /**
   * A manual edit commits the sliders. `live` is a picker drag: it saves the pre-gesture state
   * once,
   * and `handleAdjustCommit` pushes one undo step when it ends.
   */
  function handleThemeChange(theme: ThemeConfig, live = false): void {
    if (live) {
      if (!gesture.preDrag) gesture.preDrag = currentEntry();
    } else {
      // A gesture still open is a step of its own, so it is pushed before this one.
      handleAdjustCommit();
      pushUndo();
    }
    editingTheme.set(theme);
    isDirty.set(true);
    gesture.base = theme;
    adjustments.set(ZERO_ADJUSTMENTS);
    // Keep context's currentTheme in sync for Monaco and other consumers
    ctx.deps.theme.previewTheme(theme);
  }

  const { handleAdjustChange, handleAdjustCommit, handleResetAdjustments } = createAdjustSliders({
    gesture,
    editingTheme,
    adjustments,
    isDirty,
    painter,
    history,
    currentEntry,
    pushUndo
  });

  function applyEntry(entry: UndoEntry): void {
    editingTheme.set(entry.theme);
    themeName.set(entry.name);
    adjustments.set(entry.adjustments);
    gesture.base = entry.base;
    gesture.preDrag = null;
    isDirty.set(true);
    painter.paint(entry.theme);
  }

  function handleUndo(): void {
    const entry = history.undo(currentEntry());
    if (entry) applyEntry(entry);
  }

  function handleRedo(): void {
    const entry = history.redo(currentEntry());
    if (entry) applyEntry(entry);
  }

  /**
   * Revert to the session's start, never to the pre-open theme, which for a fork is a built-in.
   * Undoable.
   */
  function handleRevert(): void {
    const base = sessionBase.peek();
    if (!base || !editingTheme.value) return;
    pushUndo();
    const restored = deepClone(base);
    editingTheme.set(restored);
    themeName.set(restored.name);
    isDirty.set(sessionDirtyAtEntry);
    gesture.base = restored;
    adjustments.set(ZERO_ADJUSTMENTS);
    gesture.preDrag = null;
    painter.paint(restored);
  }

  return {
    editingTheme,
    themeName,
    isDirty,
    adjustments,
    canUndo,
    canRedo,
    modifiedColorFields,
    startSession,
    endSession,
    settleSession,
    handleThemeChange,
    handleAdjustChange,
    handleAdjustCommit,
    handleResetAdjustments,
    handleUndo,
    handleRedo,
    handleRevert
  };
}
