import { focusInTextField } from '@renderer/utils/focusInTextField';
import { type KeyboardEvent, useCallback } from 'react';

/**
 * Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y for the editor's undo stack, as the panel `<section>`'s
 * `onKeyDown`. A React handler, not a `window` listener, because React events follow the React
 * tree: keys pressed in the colour picker's or a `Select`'s portal still arrive, which a DOM
 * `closest()` test would miss (Ctrl+Z after a picker drag would undo the query tab behind). It
 * steps aside for a focused text field and stops the event when it acts, so the aggregation
 * builder's listener does not also act. `themeEditorPanel.bridge.ts` covers keys landing on
 * `document.body`.
 */
export function useUndoKeys(
  enabled: boolean,
  onUndo: () => void,
  onRedo: () => void
): (e: KeyboardEvent) => void {
  return useCallback(
    (e: KeyboardEvent) => {
      if (!enabled || !(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      if (focusInTextField(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (key === 'y' || e.shiftKey) onRedo();
      else onUndo();
    },
    [enabled, onUndo, onRedo]
  );
}
