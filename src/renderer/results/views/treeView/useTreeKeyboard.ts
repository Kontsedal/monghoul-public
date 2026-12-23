import type { useToast } from '@renderer/components/toast';
import { chordsEqual, eventToChord, parseChord } from '@renderer/keybindings/chord';
import type { CommandId } from '@renderer/keybindings/types';
import { useKeybindings } from '@renderer/keybindings/useKeybindings';
import type { DocumentSelection } from '@renderer/results/hooks/useDocumentSelection';
import type { ResultActions } from '@renderer/results/resultViewer.actions';
import type React from 'react';
import { useCallback } from 'react';
import { RESULT_COMMAND_IDS, type ResultCommandId, useResultCommands } from '../resultCommands';
import { treeMenuTarget } from './treeContextMenu';
import type { FlatRow, TreeViewController } from './treeView.types';

/**
 * The tree's keyboard interface: arrows to move and expand, Enter to edit, Space to select, and
 * the rebindable result-viewer commands.
 *
 * The shortcuts are matched against the keymap but handled here, for the reason
 * `useTableKeyboard.ts` gives: the dispatcher holds one handler per command id, and split view
 * puts two trees on screen. The current tab's tree also registers them for the palette
 * (`resultCommands.tsx`).
 */
export interface TreeKeyboardArgs {
  focusedIndex: number;
  setFocusedIndex: React.Dispatch<React.SetStateAction<number>>;
  flatRows: FlatRow[];
  virtualizer: { scrollToIndex: (index: number, opts?: { align?: 'auto' }) => void };
  selection: DocumentSelection;
  selectionMode: boolean;
  toast: ReturnType<typeof useToast>;
  showSearch: TreeViewController['showSearch'];
  onToggleSearch: TreeViewController['onToggleSearch'];
  onEditDocument: TreeViewController['onEditDocument'];
  onTogglePreview: TreeViewController['onTogglePreview'];
  onToggle: TreeViewController['onToggle'];
  /** `result.copyValue` runs through its menu. */
  resultActions: ResultActions | undefined;
}

export function useTreeKeyboard(args: TreeKeyboardArgs) {
  const {
    focusedIndex,
    setFocusedIndex,
    flatRows,
    virtualizer,
    selection,
    selectionMode,
    toast,
    showSearch,
    onToggleSearch,
    onEditDocument,
    onTogglePreview,
    onToggle,
    resultActions
  } = args;

  // The five result-viewer shortcuts are matched against the (rebindable) keymap
  // rather than against `e.key`, so the chords the Hotkeys modal lists for them
  // are the chords that actually fire here. Matched locally rather than
  // registered in the global dispatcher for the reason `tableView.view.tsx`
  // gives: that is one handler per command id, and split view has two trees.
  const { getKeys } = useKeybindings();
  const chordMatches = useCallback(
    (id: CommandId, e: React.KeyboardEvent) =>
      getKeys(id).some((k) => chordsEqual(parseChord(k), eventToChord(e.nativeEvent))),
    [getKeys]
  );

  /**
   * The five result commands, for a chord and for the palette. `false` means there was
   * nothing to act on, and the palette says the command is not available.
   */
  const runResultCommand = useCallback(
    (id: ResultCommandId): boolean => {
      if (flatRows.length === 0) return false;
      const row = flatRows[focusedIndex];
      switch (id) {
        case 'result.selectAll':
          selection.selectAllOnPage(true);
          return true;
        case 'result.copy':
          if (selectionMode) {
            selection.copySelected();
            return true;
          }
          // Copy Value, as the field's menu runs it.
          if (row?.kind !== 'field' || !resultActions) return false;
          resultActions.menu.dispatch(
            'result.copyValue',
            treeMenuTarget(resultActions, {
              type: 'field',
              keyName: row.keyName,
              value: row.value,
              path: row.path,
              documentIndex: row.documentIndex,
              document: row.document
            })
          );
          return true;
        case 'result.search':
          if (!showSearch) onToggleSearch();
          return true;
        case 'result.editDocument':
          if (!onEditDocument) return false;
          if (!row) {
            toast.info('Focus a row first');
            return true;
          }
          // The handler checks the `_id` and the write target, and says why it refuses.
          onEditDocument(row.documentIndex, row.document);
          return true;
        case 'result.togglePreview':
          if (!onTogglePreview) return false;
          onTogglePreview();
          return true;
      }
    },
    [
      flatRows,
      focusedIndex,
      selection,
      selectionMode,
      resultActions,
      showSearch,
      onToggleSearch,
      onEditDocument,
      toast,
      onTogglePreview
    ]
  );
  useResultCommands(runResultCommand);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const rowCount = flatRows.length;
      if (rowCount === 0) return;

      // Before the navigation keys, because a rebound chord may use any key —
      // an unmodified letter included — and the switch below would swallow it.
      for (const id of RESULT_COMMAND_IDS) {
        if (!chordMatches(id, e)) continue;
        e.preventDefault();
        runResultCommand(id);
        return;
      }

      switch (e.key) {
        case 'Escape': {
          // Only consume Escape when there's a selection to drop — otherwise it
          // must keep bubbling so the result view can leave fullscreen.
          if (selectionMode) {
            e.preventDefault();
            e.stopPropagation();
            selection.clear();
          }
          break;
        }
        case 'ArrowDown': {
          e.preventDefault();
          const next = Math.min(focusedIndex + 1, rowCount - 1);
          setFocusedIndex(next);
          virtualizer.scrollToIndex(next, { align: 'auto' });
          // Shift+arrow extends the selection through the rows it walks over.
          if (e.shiftKey && selectionMode) {
            const row = flatRows[next];
            if (row) selection.add(row.documentIndex);
          }
          break;
        }
        case 'ArrowUp': {
          e.preventDefault();
          const prev = Math.max(focusedIndex - 1, 0);
          setFocusedIndex(prev);
          virtualizer.scrollToIndex(prev, { align: 'auto' });
          if (e.shiftKey && selectionMode) {
            const row = flatRows[prev];
            if (row) selection.add(row.documentIndex);
          }
          break;
        }
        case 'ArrowRight': {
          e.preventDefault();
          const row = flatRows[focusedIndex];
          if (row?.expandable && !row.expanded) {
            onToggle(row.path);
          }
          break;
        }
        case 'ArrowLeft': {
          e.preventDefault();
          const row = flatRows[focusedIndex];
          if (row?.expandable && row.expanded) {
            onToggle(row.path);
          }
          break;
        }
        case 'Enter': {
          e.preventDefault();
          const row = flatRows[focusedIndex];
          if (row?.expandable) {
            onToggle(row.path);
          }
          break;
        }
      }
    },
    [
      chordMatches,
      runResultCommand,
      flatRows,
      focusedIndex,
      onToggle,
      virtualizer,
      selection,
      selectionMode,
      setFocusedIndex
    ]
  );

  return { handleKeyDown };
}
