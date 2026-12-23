/**
 * The statement marks of a SQL editor, with two statements or more:
 * - The band under the statement Run takes when nothing is selected (the sidecar's
 *   `statementUnderCaret`); an edit hides it until the next analysis.
 * - A Run button in the left margin at each runnable statement's first line, running a range Monaco
 *   tracks across edits; one per line, from a 240 px width, at most 500.
 * An empty list (a parse error while typing) keeps the buttons in place to avoid flicker; `null` or
 * one statement clears them.
 */
import {
  STATEMENT_MARK_LIMIT,
  semicolonText,
  statementUnderCaret
} from '@shared/providers/sql/statementPick';
import type * as Monaco from 'monaco-editor';
import type { SqlStatementMark } from './sqlEditorState';

export interface StatementMarks {
  /** The statements of the last analysis, or null: none until the next one. */
  setStatements(statements: readonly SqlStatementMark[] | null): void;
  /** The text changed: the band hides until the next analysis; the buttons follow their text. */
  edited(): void;
  /** The caret or the selection moved. */
  refresh(): void;
  /** The margin button's hover text (it names the user's key). */
  setHint(hint: string): void;
  dispose(): void;
}

/** The band's class, in `assets/base.css`. */
const RUN_BAND_CLASS = 'sql-run-band';
/** The margin button's class, in `assets/base.css`. */
const RUN_GLYPH_CLASS = 'sql-run-glyph';
/** Below this editor width the margin buttons go: an 18 px column in a narrow editor costs text. */
const GLYPH_MIN_WIDTH = 240;
/** Above this many runnable statements there are no buttons. */
export const GLYPH_LIMIT = 500;

export function createStatementMarks(
  editor: Monaco.editor.IStandaloneCodeEditor,
  monaco: typeof Monaco,
  onRun: (startUtf16: number, endUtf16: number) => void
): StatementMarks {
  const band = editor.createDecorationsCollection();
  const glyphs = editor.createDecorationsCollection();
  /** The whole range of each button's statement, in the buttons' order: Monaco tracks both. */
  const spans = editor.createDecorationsCollection();
  let statements: readonly SqlStatementMark[] | null = null;
  let bandList: readonly SqlStatementMark[] | null = null;
  let text = semicolonText([]);
  let hint = 'Run this statement';
  // The width at creation: an editor that mounts narrow shows no buttons.
  let wide = editor.getLayoutInfo().width >= GLYPH_MIN_WIDTH;
  let marginOn = false;

  function refresh(): void {
    const model = editor.getModel();
    const selection = editor.getSelection();
    const caret = editor.getPosition();
    const list = bandList;
    if (
      !model ||
      !selection ||
      !caret ||
      !list ||
      list.length < 2 ||
      list.length > STATEMENT_MARK_LIMIT ||
      !selection.isEmpty()
    ) {
      band.clear();
      return;
    }
    const picked = statementUnderCaret(text, list, model.getOffsetAt(caret));
    if (!picked || picked.endUtf16 > model.getValueLength()) {
      band.clear();
      return;
    }
    const start = model.getPositionAt(picked.startUtf16);
    const end = model.getPositionAt(picked.endUtf16);
    band.set([
      {
        range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
        options: { className: RUN_BAND_CLASS }
      }
    ]);
  }

  /**
   * The margin on or off, only when that changes. With the margin on, the line numbers keep room
   * for 3 digits, not Monaco's 5, so the button sits next to its number and the text moves only a
   * little. Monaco widens the numbers past 999 lines.
   */
  function margin(on: boolean): void {
    if (on === marginOn) return;
    marginOn = on;
    editor.updateOptions({ glyphMargin: on, lineNumbersMinChars: on ? 3 : 5 });
  }

  function paintGlyphs(): void {
    const model = editor.getModel();
    const runnable = (statements ?? []).filter((statement) => statement.allowed);
    const show =
      !!model &&
      wide &&
      statements !== null &&
      statements.length >= 2 &&
      runnable.length > 0 &&
      runnable.length <= GLYPH_LIMIT;
    if (!show || !model) {
      glyphs.clear();
      spans.clear();
      margin(false);
      return;
    }
    const length = model.getValueLength();
    const lines = new Set<number>();
    const glyphList: Monaco.editor.IModelDeltaDecoration[] = [];
    const spanList: Monaco.editor.IModelDeltaDecoration[] = [];
    for (const statement of runnable) {
      if (statement.endUtf16 > length) continue;
      const start = model.getPositionAt(statement.startUtf16);
      if (lines.has(start.lineNumber)) continue;
      lines.add(start.lineNumber);
      const end = model.getPositionAt(statement.endUtf16);
      glyphList.push({
        range: new monaco.Range(start.lineNumber, 1, start.lineNumber, 1),
        options: { glyphMarginClassName: RUN_GLYPH_CLASS, glyphMarginHoverMessage: { value: hint } }
      });
      spanList.push({
        range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
        options: { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges }
      });
    }
    margin(true);
    glyphs.set(glyphList);
    spans.set(spanList);
  }

  const subscriptions = [
    editor.onDidLayoutChange((layout) => {
      const next = layout.width >= GLYPH_MIN_WIDTH;
      if (next === wide) return;
      wide = next;
      paintGlyphs();
    }),
    editor.onMouseDown((event) => {
      if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
      const line = event.target.position?.lineNumber;
      const model = editor.getModel();
      if (line === undefined || !model) return;
      const index = glyphs.getRanges().findIndex((range) => range.startLineNumber === line);
      const span = index < 0 ? null : spans.getRange(index);
      if (!span) return;
      // The click is the button's, not the start of a line selection.
      event.event.preventDefault();
      onRun(
        model.getOffsetAt({ lineNumber: span.startLineNumber, column: span.startColumn }),
        model.getOffsetAt({ lineNumber: span.endLineNumber, column: span.endColumn })
      );
    })
  ];

  return {
    setStatements(next) {
      bandList = next;
      text = semicolonText(next ?? []);
      refresh();
      // A parse error while typing keeps the buttons where they are.
      if (next !== null && next.length === 0) return;
      statements = next;
      paintGlyphs();
    },
    edited() {
      bandList = null;
      band.clear();
    },
    refresh,
    setHint(next) {
      if (next === hint) return;
      hint = next;
      paintGlyphs();
    },
    dispose() {
      for (const subscription of subscriptions) subscription.dispose();
      band.clear();
      glyphs.clear();
      spans.clear();
    }
  };
}
