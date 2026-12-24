import { semicolonText, statementUnderCaret } from '@shared/providers/sql/statementPick';
import { describe, expect, it } from 'vitest';

/**
 * The statement Run takes with no selection (SD-A), one rule for the sidecar and the editor: the
 * statement that holds the caret, the one whose `;` is just before it, the next one, or the last
 * one. The editor reads the semicolons only (`semicolonText`), and picks what the sidecar picks
 * from the whole text.
 */

const TEXT = 'SELECT 1;\n\nSELECT 2;  \n-- note\n';
const STATEMENTS = [
  { startUtf16: 0, endUtf16: 8, semicolon: true },
  { startUtf16: 11, endUtf16: 19, semicolon: true }
];

describe('statementUnderCaret', () => {
  it('the four rules, from the text and from its semicolons alone', () => {
    const editor = semicolonText(STATEMENTS);
    const cases: [number, number][] = [
      // Inside a statement, at its start and at its end.
      [3, 0],
      [0, 0],
      [8, 0],
      // Just after the first statement's `;`.
      [9, 0],
      // In the blank line between: the next one.
      [10, 1],
      [15, 1],
      // After the last one, in its trailing comment: the last one.
      [TEXT.length, 1]
    ];
    for (const [caret, index] of cases) {
      const fromText = statementUnderCaret(TEXT, STATEMENTS, caret);
      expect({ caret, picked: fromText }).toEqual({ caret, picked: STATEMENTS[index] });
      expect(statementUnderCaret(editor, STATEMENTS, caret)).toBe(fromText);
    }
  });

  it('answers none for no statement, and the first of two that touch', () => {
    expect(statementUnderCaret(TEXT, [], 3)).toBeUndefined();
    const touching = [
      { startUtf16: 0, endUtf16: 5 },
      { startUtf16: 5, endUtf16: 9 }
    ];
    expect(statementUnderCaret('abcdefghi', touching, 5)).toBe(touching[0]);
  });
});
