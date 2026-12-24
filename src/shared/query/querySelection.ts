/**
 * The selection a MongoDB query tab's Run takes. Pure, for the renderer and the sidecar.
 *
 * With a selection, Run sends its place and its text; the sidecar runs the text only when the
 * saved code holds that text at that place. A selection of only blanks and comments has
 * no code, so Run is off for it.
 */

/** A span of the tab's code, as UTF-16 offsets. */
export interface QuerySelection {
  startUtf16: number;
  endUtf16: number;
}

/**
 * The editor's selection: the span and the text the editor shows there. The editor's model can hold other line ends than the saved code, so its offsets can
 * point elsewhere in the saved code; the text tells.
 */
export interface EditorSelection extends QuerySelection {
  text: string;
  /**
   * More than one range of the editor holds text: a multi-cursor or a column selection. Run
   * takes none of them, because a Run takes one span.
   */
  several?: boolean;
}

/** A selection whose text the saved code does not hold at its place. */
export const SELECTION_MISMATCH_TEXT =
  'The selection does not match the saved query, because their line ends differ. Edit the query once, then run the selection again.';

export const SEVERAL_SELECTIONS_TEXT =
  'Run takes one selection, and the editor has several. Select one range to run it.';

/**
 * What a Run takes of an editor selection: `null` for no selection, the selected code,
 * `'mismatch'` when the saved code does not hold the selected text at its place, or `'several'`
 * for a multi-cursor or column selection. A mismatch and several run nothing: a Run never takes
 * the whole code for a selection that exists.
 */
export function editorSelectedCode(
  code: string,
  selection: EditorSelection | undefined
): SelectedCode | null | 'mismatch' | 'several' {
  if (selection?.several) return 'several';
  if (!selection || selection.startUtf16 === selection.endUtf16) return null;
  const selected = selectedCode(code, selection);
  return selected !== null && selected.text === selection.text ? selected : 'mismatch';
}

/** What a selection Run sends: the place and the text the user saw there. */
export interface SelectedCode extends QuerySelection {
  text: string;
}

/** The code a selection holds, or `null` when the selection is empty or outside the code. */
export function selectedCode(
  code: string,
  selection: QuerySelection | undefined
): SelectedCode | null {
  if (!selection) return null;
  const start = Math.min(selection.startUtf16, selection.endUtf16);
  const end = Math.max(selection.startUtf16, selection.endUtf16);
  if (start === end || start < 0 || end > code.length) return null;
  return { startUtf16: start, endUtf16: end, text: code.slice(start, end) };
}

/**
 * Whether a text holds code: something other than blanks, `//` lines and `/* … *\/` blocks. A
 * `//` inside a string can remove the rest of its line, but the string's opening quote stays, so
 * the text still counts as code.
 */
export function holdsCode(text: string): boolean {
  return (
    text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
      .trim().length > 0
  );
}
