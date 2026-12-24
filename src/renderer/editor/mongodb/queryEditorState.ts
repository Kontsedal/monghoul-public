/**
 * The selection of each MongoDB query editor in this window. The editor
 * reports it on each move; the toolbar's words and the Run action read it. The SQL editor keeps
 * its own store (`sqlEditorState.ts`).
 *
 * Each report names the editor that made it, so the late unmount of a moved tab's old editor
 * does not clear what the new editor reported.
 */
import type { EditorSelection } from '@shared/query/querySelection';

type Listener = (selection: EditorSelection | undefined) => void;

const byTab = new Map<string, { selection: EditorSelection; owner: object }>();
const listenersByTab = new Map<string, Set<Listener>>();

function tell(tabId: string): void {
  const selection = byTab.get(tabId)?.selection;
  for (const listener of listenersByTab.get(tabId) ?? []) listener(selection);
}

export function reportQuerySelection(
  tabId: string,
  selection: EditorSelection,
  owner: object
): void {
  byTab.set(tabId, { selection, owner });
  tell(tabId);
}

/** A Monaco selection, as `editorSelectionOf` reads it. */
interface EditorRange<P> {
  isEmpty(): boolean;
  getStartPosition(): P;
  getEndPosition(): P;
}

/**
 * What the editor reports for its ranges: the primary one, or of a multi-cursor the one range that
 * holds text. Several ranges with text (a multi-cursor or a column selection) report `several`,
 * and Run takes none of them.
 */
export function editorSelectionOf<P, R extends EditorRange<P>>(
  model: { getOffsetAt(position: P): number; getValueInRange(range: NoInfer<R>): string },
  primary: R,
  secondary: readonly R[]
): EditorSelection {
  const withText = [primary, ...secondary].filter((range) => !range.isEmpty());
  const range = withText.length === 1 ? withText[0]! : primary;
  return {
    startUtf16: model.getOffsetAt(range.getStartPosition()),
    endUtf16: model.getOffsetAt(range.getEndPosition()),
    // The text the user sees: the run checks it against the saved code.
    text: model.getValueInRange(range),
    ...(withText.length > 1 ? { several: true } : {})
  };
}

/** The tab's selection in this window, or `undefined` when no editor of it reported one. */
export function querySelection(tabId: string): EditorSelection | undefined {
  return byTab.get(tabId)?.selection;
}

/** Listen to the tab's selection; answers the function that stops it. */
export function onQuerySelection(tabId: string, listener: Listener): () => void {
  let set = listenersByTab.get(tabId);
  if (!set) {
    set = new Set();
    listenersByTab.set(tabId, set);
  }
  set.add(listener);
  return () => {
    const current = listenersByTab.get(tabId);
    current?.delete(listener);
    if (current?.size === 0) listenersByTab.delete(tabId);
  };
}

/**
 * Forget the tab's selection: an editor that unmounts names itself, and forgets only its own
 * report; a closed tab names no editor.
 */
export function clearQuerySelection(tabId: string, owner?: object): void {
  const entry = byTab.get(tabId);
  if (!entry || (owner && entry.owner !== owner)) return;
  byTab.delete(tabId);
  tell(tabId);
}
