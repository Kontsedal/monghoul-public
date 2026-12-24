/**
 * Unwraps the tree select's editor (`treeFilter.editor.ts`) into plain values
 * for the view. Each engine's form hands its editor down; the actions are the editor's own.
 */
import { useValue } from '@kontsedal/olas-react';
import type { TreeFilterEditor } from '@renderer/features/modals/system/connectionModal/treeFilter/treeFilter.editor';
import { useMemo } from 'react';

export function useTreeFilter(editor: TreeFilterEditor) {
  const rows = useValue(editor.rows);
  const search = useValue(editor.search);
  const limitError = useValue(editor.limitError);
  const addingAt = useValue(editor.addingAt);
  const rootMode = useValue(editor.rootMode);
  const hiddenDatabases = useValue(editor.hiddenDatabases);
  const rootSuggestions = useValue(editor.rootSuggestions);
  return useMemo(
    () => ({
      rows,
      search,
      limitError,
      addingAt,
      rootMode,
      hiddenDatabases,
      rootSuggestions,
      editor
    }),
    [rows, search, limitError, addingAt, rootMode, hiddenDatabases, rootSuggestions, editor]
  );
}

export type TreeFilterModel = ReturnType<typeof useTreeFilter>;
