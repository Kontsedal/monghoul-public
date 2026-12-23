/**
 * Format in a SQL draft's editor: the selection, or the whole text when
 * nothing is selected, through `formatSql`, as one undo step.
 *
 * - The text must not change while the formatter runs (the first call loads the package). If the
 *   model's version moved, the result is dropped with no word: typing wins.
 * - The caret keeps its place in the code: it goes after the same count of non-space characters,
 *   which the formatter keeps (its guard allows white space changes only).
 * - A result equal to the text makes no edit and no undo step.
 * - The whole new text must hold the same code as the old (`sameSqlTokens`): a selection that
 *   starts inside a comment or a string is read out of its place, so its own check is not enough.
 * - The line breaks stay the model's: a CRLF text gets CRLF.
 *
 * The editor is a small interface, so the logic is tested with a fake over offsets; Monaco's
 * editor fits it.
 */
import {
  type FormatDialect,
  FormatSqlError,
  type FormatSqlFailure,
  formatSql,
  sameSqlTokens
} from '@shared/providers/sql/formatSql';

interface Position {
  lineNumber: number;
  column: number;
}

export interface FormatEditor {
  getModel(): {
    getValue(): string;
    getOffsetAt(position: Position): number;
    getPositionAt(offset: number): Position;
    getVersionId(): number;
  } | null;
  getSelection(): {
    getStartPosition(): Position;
    getEndPosition(): Position;
    isEmpty(): boolean;
  } | null;
  getPosition(): Position | null;
  pushUndoStop(): void;
  executeEdits(source: string, edits: Array<{ range: never; text: string }>): boolean;
  setPosition(position: Position): void;
}

export type FormatOutcome =
  | { kind: 'formatted' }
  | { kind: 'unchanged' }
  | { kind: 'empty' }
  | { kind: 'stale' }
  | { kind: 'failed'; failure: FormatSqlFailure; detail: string };

/** The offset in `after` with as many non-space characters before it as `offset` has in `before`. */
export function mapCaret(before: string, offset: number, after: string): number {
  let count = 0;
  for (let i = 0; i < offset && i < before.length; i++) {
    if (!/\s/.test(before[i] as string)) count++;
  }
  if (count === 0) return Math.min(offset, after.length - after.trimStart().length);
  let seen = 0;
  for (let j = 0; j < after.length; j++) {
    if (!/\s/.test(after[j] as string)) {
      seen++;
      if (seen === count) return j + 1;
    }
  }
  return after.length;
}

/**
 * Format the selection, or the whole text, of `editor`. `rangeOf` gives the editor's range of two
 * offsets (Monaco's `Range`).
 */
export async function formatSqlInEditor(
  editor: FormatEditor,
  dialect: FormatDialect,
  rangeOf: (start: number, end: number) => unknown
): Promise<FormatOutcome> {
  const model = editor.getModel();
  if (!model) return { kind: 'empty' };
  const value = model.getValue();
  const selection = editor.getSelection();
  const whole = !selection || selection.isEmpty();
  const start = whole ? 0 : model.getOffsetAt(selection.getStartPosition());
  const end = whole ? value.length : model.getOffsetAt(selection.getEndPosition());
  const part = value.slice(start, end);
  if (part.trim() === '') return { kind: 'empty' };
  const caretPosition = editor.getPosition();
  const caret = caretPosition ? model.getOffsetAt(caretPosition) : end;
  const version = model.getVersionId();

  let formatted: string;
  try {
    formatted = await formatSql(part, dialect);
    if (value.includes('\r\n')) formatted = formatted.replace(/\r?\n/g, '\r\n');
  } catch (error) {
    if (error instanceof FormatSqlError) {
      return { kind: 'failed', failure: error.kind, detail: error.message };
    }
    throw error;
  }
  // The user typed while it ran, or the model went.
  if (editor.getModel() !== model || model.getVersionId() !== version) return { kind: 'stale' };
  if (formatted === part) return { kind: 'unchanged' };
  if (!sameSqlTokens(value, value.slice(0, start) + formatted + value.slice(end), dialect)) {
    return {
      kind: 'failed',
      failure: 'changed',
      detail: 'The formatter would change the code, so nothing was changed.'
    };
  }

  editor.pushUndoStop();
  editor.executeEdits('format', [{ range: rangeOf(start, end) as never, text: formatted }]);
  editor.pushUndoStop();
  const inPart = Math.min(Math.max(caret, start), end) - start;
  editor.setPosition(model.getPositionAt(start + mapCaret(part, inPart, formatted)));
  return { kind: 'formatted' };
}
