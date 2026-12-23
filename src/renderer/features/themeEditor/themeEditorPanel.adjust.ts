/**
 * The Adjust sliders and the gesture they share with a colour-picker drag. The draft
 * (`themeEditorPanel.draft.ts`) keeps every other decision, passes in the signals and undo
 * helpers, and sets `gesture.base` and `gesture.preDrag` where a
 * session starts, ends or jumps. The sliders are absolute over the `gesture.base` snapshot, never
 * their own output, so they cannot compound. Plain fields, not signals: nothing renders them, and
 * the controller's effects must not see them move.
 */

import type { Signal } from '@kontsedal/olas-core';
import {
  applyThemeAdjustments,
  hasAdjustments,
  type ThemeAdjustments,
  ZERO_ADJUSTMENTS
} from '@renderer/theme/adjustments';
import type { ThemeConfig } from '@renderer/theme/types';
import type { UndoHistory } from './themeEditorPanel.history';
import type { ThemePainter } from './themeEditorPanel.paint';

/** The two plain fields the sliders share with the rest of the draft. */
export interface AdjustGesture<E> {
  /** The snapshot the sliders transform. */
  base: ThemeConfig | null;
  /**
   * The state before the gesture in progress, a slider drag or a colour-picker drag. It is pushed
   * as ONE undo step on commit.
   */
  preDrag: E | null;
}

export interface AdjustDeps<E extends { theme: ThemeConfig }> {
  gesture: AdjustGesture<E>;
  editingTheme: Signal<ThemeConfig | null>;
  adjustments: Signal<ThemeAdjustments>;
  isDirty: Signal<boolean>;
  painter: ThemePainter;
  history: UndoHistory<E>;
  /** The state as it is NOW, or `null` when no draft is open. */
  currentEntry(): E | null;
  /** Push the state as it is NOW, before the caller changes it. */
  pushUndo(): void;
}

export interface AdjustSliders {
  /** Every slider move: recompute from the base, paint, remember the pre-gesture state once. */
  handleAdjustChange(adj: ThemeAdjustments): void;
  /**
   * The end of a gesture, a slider drag or a colour-picker drag: one undo step for the whole
   * drag, and only if it moved anything.
   */
  handleAdjustCommit(): void;
  /** Put the base back and zero the sliders, as one undoable step. */
  handleResetAdjustments(): void;
}

export function createAdjustSliders<E extends { theme: ThemeConfig }>(
  deps: AdjustDeps<E>
): AdjustSliders {
  const { gesture, editingTheme, adjustments, isDirty, painter, history } = deps;

  return {
    handleAdjustChange(adj) {
      const editing = editingTheme.value;
      if (!editing) return;
      if (!gesture.preDrag) gesture.preDrag = deps.currentEntry();
      const base = gesture.base ?? editing;
      gesture.base = base;
      const adjusted = applyThemeAdjustments(base, adj);
      adjustments.set(adj);
      editingTheme.set(adjusted);
      isDirty.set(true);
      painter.paint(adjusted);
    },

    handleAdjustCommit() {
      if (!gesture.preDrag) return;
      if (gesture.preDrag.theme !== editingTheme.value) {
        history.push(gesture.preDrag);
      }
      gesture.preDrag = null;
    },

    handleResetAdjustments() {
      const base = gesture.base;
      if (!base || !hasAdjustments(adjustments.value)) {
        adjustments.set(ZERO_ADJUSTMENTS);
        return;
      }
      deps.pushUndo();
      adjustments.set(ZERO_ADJUSTMENTS);
      gesture.preDrag = null;
      editingTheme.set(base);
      // Reset CHANGES the draft, so it dirties like any other edit. Without this, a reset in a
      // clean session repaints the theme while Save stays disabled and Close asks nothing.
      isDirty.set(true);
      painter.paint(base);
    }
  };
}
