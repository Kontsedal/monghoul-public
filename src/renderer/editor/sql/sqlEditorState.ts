/**
 * The selection, caret and markers of each SQL editor of this window, by tab ID. The sibling of
 * `revealStore.ts`: Monaco is uncontrolled and lives in one component, so
 * the logic layer reads the offsets and sets the markers through `deps.editorBuffer`, and the
 * editor applies them.
 *
 * Every offset is a UTF-16 offset into the editor's text, as the sidecar's analysis and run take
 * them. A tab keeps its last offsets and markers while its editor is not mounted (a suspended or
 * moved tab), and a new editor of the tab takes the markers when it mounts. `clearSqlEditorState`
 * drops both when the tab closes.
 *
 * The store also holds each tab's statements, from its last analysis: the
 * editor marks the one Run takes, and the toolbar names what a click runs.
 *
 * The store also holds each tab's completion source: the controller
 * puts it here when its context changes, and the editor's provider reads it per completion, so a
 * keystroke never reads the server.
 */
import { KEYWORD_ENTRIES, type SqlCompletionSource } from './sqlCompletion';

/** The editor's selection and caret. */
export interface SqlOffsets {
  selectionStart: number;
  selectionEnd: number;
  cursorOffset: number;
  /** Several ranges hold text (a multi-cursor or a column selection): Run takes none of them. */
  several?: true;
}

/** A Monaco range, as `editorOffsetsOf` reads it. */
interface OffsetRange<P> {
  isEmpty(): boolean;
  getStartPosition(): P;
  getEndPosition(): P;
}

/**
 * The offsets an editor reports: the primary range, or of a multi-cursor the one range that holds
 * text. Several ranges with text report `several`, as the MongoDB editor does (`editorSelectionOf`).
 */
export function editorOffsetsOf<P, R extends OffsetRange<P>>(
  model: { getOffsetAt(position: P): number },
  selections: readonly R[],
  caret: P
): SqlOffsets | undefined {
  const primary = selections[0];
  if (primary === undefined) return undefined;
  const withText = selections.filter((range) => !range.isEmpty());
  const range = withText.length === 1 ? withText[0]! : primary;
  return {
    selectionStart: model.getOffsetAt(range.getStartPosition()),
    selectionEnd: model.getOffsetAt(range.getEndPosition()),
    cursorOffset: model.getOffsetAt(caret),
    ...(withText.length > 1 ? { several: true as const } : {})
  };
}

/** A mark on a span of the text: a parse error, or a statement that does not run. */
export interface SqlMarker {
  startUtf16: number;
  endUtf16: number;
  message: string;
  severity: 'error' | 'warning';
}

/** One statement of the tab's last analysis. */
export interface SqlStatementMark {
  startUtf16: number;
  endUtf16: number;
  /** The statement can run on this profile; one that cannot gets no Run button (SD-O). */
  allowed: boolean;
  /** A `;` follows it: the caret just after it still picks it. */
  semicolon: boolean;
  /** The statement writes: a data change or DDL. */
  write?: boolean;
}

/** What a mounted editor gives the store. */
export interface SqlEditorHandle {
  setMarkers(markers: readonly SqlMarker[]): void;
  /** The statements of the last analysis, or null for none (a parse error, no analysis yet). */
  setStatements(statements: readonly SqlStatementMark[] | null): void;
  /** Select the span and scroll it into view; `false` when it is not inside the text. */
  reveal(startUtf16: number, endUtf16: number): boolean;
  /**
   * Replace spans of the text as one undo step; `false` and no change when
   * the text at `expected.start` is not `expected.text` any more.
   */
  applyEdits(edits: readonly SqlTextReplace[], expected: { start: number; text: string }): boolean;
}

/** One replacement in a SQL editor's text, as UTF-16 offsets of the whole text. */
export interface SqlTextReplace {
  start: number;
  end: number;
  text: string;
}

type OffsetsListener = (offsets: SqlOffsets) => void;
type StatementsListener = (statements: readonly SqlStatementMark[] | null) => void;

const handleByTab = new Map<string, SqlEditorHandle>();
const offsetsByTab = new Map<string, SqlOffsets>();
const markersByTab = new Map<string, readonly SqlMarker[]>();
const listenersByTab = new Map<string, Set<OffsetsListener>>();
const completionByTab = new Map<string, SqlCompletionSource>();
const statementsByTab = new Map<string, readonly SqlStatementMark[] | null>();
const statementListeners = new Map<string, Set<StatementsListener>>();

/** The keywords alone: what a tab offers before its controller gives a source. */
const KEYWORDS_ONLY: SqlCompletionSource = { entries: KEYWORD_ENTRIES, incomplete: false };

export function setSqlCompletion(tabId: string, source: SqlCompletionSource): void {
  completionByTab.set(tabId, source);
}

/** The tab's completion source, or the keywords alone. */
export function sqlCompletion(tabId: string): SqlCompletionSource {
  return completionByTab.get(tabId) ?? KEYWORDS_ONLY;
}

/** An editor mounted: it takes the tab's markers now. */
export function registerSqlEditor(tabId: string, handle: SqlEditorHandle): void {
  handleByTab.set(tabId, handle);
  const markers = markersByTab.get(tabId);
  if (markers) handle.setMarkers(markers);
  const statements = statementsByTab.get(tabId);
  if (statements) handle.setStatements(statements);
}

/** Drops the entry only when it is still this handle: a moved tab can mount before it unmounts. */
export function unregisterSqlEditor(tabId: string, handle: SqlEditorHandle): void {
  if (handleByTab.get(tabId) === handle) handleByTab.delete(tabId);
}

/** The editor's selection or caret moved. */
export function reportSqlOffsets(tabId: string, offsets: SqlOffsets): void {
  offsetsByTab.set(tabId, offsets);
  for (const listener of listenersByTab.get(tabId) ?? []) listener(offsets);
}

/** The tab's last offsets in this window, or `undefined` when no editor of it reported any. */
export function sqlOffsets(tabId: string): SqlOffsets | undefined {
  return offsetsByTab.get(tabId);
}

/** Listen to the tab's offsets; answers the function that stops it. */
export function onSqlOffsets(tabId: string, listener: OffsetsListener): () => void {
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

/** Replace the tab's markers, now in a mounted editor and later in one that mounts. */
export function setSqlMarkers(tabId: string, markers: readonly SqlMarker[]): void {
  markersByTab.set(tabId, markers);
  handleByTab.get(tabId)?.setMarkers(markers);
}

/** Replace the tab's statements, now in a mounted editor and later in one that mounts. */
export function setSqlStatements(
  tabId: string,
  statements: readonly SqlStatementMark[] | null
): void {
  statementsByTab.set(tabId, statements);
  handleByTab.get(tabId)?.setStatements(statements);
  for (const listener of statementListeners.get(tabId) ?? []) listener(statements);
}

/** The tab's statements of its last analysis, or null. */
export function sqlStatements(tabId: string): readonly SqlStatementMark[] | null {
  return statementsByTab.get(tabId) ?? null;
}

/** Listen to the tab's statements; answers the function that stops it. */
export function onSqlStatements(tabId: string, listener: StatementsListener): () => void {
  let set = statementListeners.get(tabId);
  if (!set) {
    set = new Set();
    statementListeners.set(tabId, set);
  }
  set.add(listener);
  return () => {
    const current = statementListeners.get(tabId);
    current?.delete(listener);
    if (current?.size === 0) statementListeners.delete(tabId);
  };
}

/** Select a span in the tab's editor; `false` when this window has no editor of the tab. */
export function revealSqlRange(tabId: string, startUtf16: number, endUtf16: number): boolean {
  const handle = handleByTab.get(tabId);
  return handle ? handle.reveal(startUtf16, endUtf16) : false;
}

/**
 * Replace spans of a tab's SQL editor text as one undo step; `false` when this window
 * has no editor of the tab, or its text moved.
 */
export function replaceSqlText(
  tabId: string,
  edits: readonly SqlTextReplace[],
  expected: { start: number; text: string }
): boolean {
  const handle = handleByTab.get(tabId);
  return handle ? handle.applyEdits(edits, expected) : false;
}

/** The tab closed: forget its offsets and markers. */
export function clearSqlEditorState(tabId: string): void {
  offsetsByTab.delete(tabId);
  markersByTab.delete(tabId);
  completionByTab.delete(tabId);
  statementsByTab.delete(tabId);
}

/** Test-only: the suites share a module registry. */
export function clearSqlEditorStateForTests(): void {
  handleByTab.clear();
  offsetsByTab.clear();
  markersByTab.clear();
  listenersByTab.clear();
  completionByTab.clear();
  statementsByTab.clear();
  statementListeners.clear();
}
