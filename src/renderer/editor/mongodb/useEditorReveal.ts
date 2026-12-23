/** Lets code outside the query editor show a place in it, and put text at its cursor. */
import { type RefObject, useEffect } from 'react';
import {
  registerEditorInserter,
  registerEditorRevealer,
  unregisterEditorInserter,
  unregisterEditorRevealer
} from '../revealStore';

/**
 * Let code outside this component move the viewport to a string (the MCP review banner's
 * destructive hints; see `../revealStore.ts`). The effect reads `editorRef` at reveal
 * time, so it works when Monaco mounts later (a reveal before then answers `false`);
 * registering in `onMount` would have no cleanup. `revealRangeInCenterIfOutsideViewport`, so an
 * on-screen match does not make the file jump.
 */
export function useEditorReveal(
  tabId: string,
  editorRef: RefObject<import('monaco-editor').editor.IStandaloneCodeEditor | null>
): void {
  useEffect(() => {
    const reveal = (needle: string): boolean => {
      const editor = editorRef.current;
      const model = editor?.getModel();
      if (!editor || !model) return false;
      const match = model.findNextMatch(
        needle,
        { lineNumber: 1, column: 1 },
        // Literal, case-sensitive, no word boundary: the needle is an identifier lifted out of
        // this very buffer, and a method name is not a word in Monaco's separator sense
        // (`db.orders.deleteMany` would not match as a whole word).
        false,
        true,
        null,
        false
      );
      if (!match) return false;
      editor.setSelection(match.range);
      editor.revealRangeInCenterIfOutsideViewport(match.range);
      editor.focus();
      return true;
    };
    registerEditorRevealer(tabId, reveal);
    // "Insert into query" from the Schema modal: the text replaces the selection, or lands at
    // the cursor when nothing is selected.
    const insert = (text: string): boolean => {
      const editor = editorRef.current;
      const selection = editor?.getSelection();
      if (!editor || !selection) return false;
      editor.executeEdits('schema-insert', [{ range: selection, text, forceMoveMarkers: true }]);
      editor.focus();
      return true;
    };
    registerEditorInserter(tabId, insert);
    return () => {
      unregisterEditorRevealer(tabId, reveal);
      unregisterEditorInserter(tabId, insert);
    };
  }, [tabId, editorRef]);
}
