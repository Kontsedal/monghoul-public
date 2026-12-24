/**
 * The statement Run takes when nothing is selected. One rule for
 * the sidecar, which runs it, and the editor, which marks it: the run parses the text again, so the
 * mark is advice and the server decides. Pure, with no import, so both sides can load it.
 */

/** A statement's half-open range in the text, in UTF-16 units. */
interface Ranged {
  startUtf16: number;
  endUtf16: number;
}

/**
 * The text as the pick reads it: one character at an offset. The sidecar passes the string; the
 * editor passes the semicolons after its statements, so it needs no copy of a large text.
 */
export type PickText = { readonly [offset: number]: string | undefined };

/**
 * The statement under the caret: the one that holds it, the one whose terminal semicolon
 * is just before it, the next one, or the last one. `undefined` when there is none.
 */
export function statementUnderCaret<T extends Ranged>(
  text: PickText,
  statements: readonly T[],
  caret: number
): T | undefined {
  const inside = statements.find((s) => caret >= s.startUtf16 && caret <= s.endUtf16);
  if (inside) return inside;
  // Just after a statement's terminal semicolon.
  const after = statements.find((s) => text[s.endUtf16] === ';' && caret === s.endUtf16 + 1);
  if (after) return after;
  return statements.find((s) => s.startUtf16 > caret) ?? statements[statements.length - 1];
}

/**
 * Above this many statements the editor draws no band. Run's words still name the
 * statement at the caret, which the sidecar runs at any count.
 */
export const STATEMENT_MARK_LIMIT = 2000;

/** The `;` after each statement that has one, as the pick reads the text (`PickText`). */
export function semicolonText(
  statements: readonly { endUtf16: number; semicolon: boolean }[]
): PickText {
  const text: string[] = [];
  for (const statement of statements) if (statement.semicolon) text[statement.endUtf16] = ';';
  return text;
}
