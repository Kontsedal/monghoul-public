import {
  runLabelOf,
  runTargetOf,
  selectionRange,
  statementsOf,
  writesIn
} from '@renderer/features/sqlQuery/providerQuery.runTarget';
import type { SqlAnalysis } from '@shared/providers/sql/sqlAnalysis';
import { STATEMENT_MARK_LIMIT } from '@shared/providers/sql/statementPick';
import { describe, expect, it } from 'vitest';

/**
 * What Run takes on a SQL draft and the words its button says: a selection, the statement at the
 * caret when there are two or more, else the whole text; and the statements of an analysis as the
 * editor keeps them.
 */

const TEXT = 'SELECT 1;\nSELECT 2';
const TWO = [
  { startUtf16: 0, endUtf16: 8, allowed: true, semicolon: true },
  { startUtf16: 10, endUtf16: 18, allowed: false, semicolon: false }
];
const at = (caret: number, selectionEnd = caret) => ({
  selectionStart: caret,
  selectionEnd,
  cursorOffset: selectionEnd
});

describe('runTargetOf and runLabelOf', () => {
  it('a selection runs the selection, also with one statement or none', () => {
    for (const list of [TWO, TWO.slice(0, 1), null]) {
      const target = runTargetOf(at(2, 5), list);
      expect(target).toEqual({ kind: 'selection' });
      expect(runLabelOf(target)).toBe('Run selection');
    }
  });

  it('two statements and no selection: the statement at the caret', () => {
    const target = runTargetOf(at(12), TWO);
    expect(target).toEqual({ kind: 'statement', startUtf16: 10, endUtf16: 18 });
    expect(runLabelOf(target)).toBe('Run statement');
    // No offsets yet: the caret is at the start.
    expect(runTargetOf(undefined, TWO)).toEqual({ kind: 'statement', startUtf16: 0, endUtf16: 8 });
  });

  it('one statement, none or no analysis: Run, the common word', () => {
    for (const list of [TWO.slice(0, 1), [], null]) {
      const target = runTargetOf(at(1), list);
      expect(target).toEqual({ kind: 'whole' });
      expect(runLabelOf(target)).toBe('Run');
    }
  });

  it('above the band limit Run still names the statement at the caret', () => {
    const many = Array.from({ length: STATEMENT_MARK_LIMIT + 1 }, (_, i) => ({
      startUtf16: i * 10,
      endUtf16: i * 10 + 8,
      allowed: true,
      semicolon: true
    }));
    const target = runTargetOf(at(20_003), many);
    expect(target).toEqual({ kind: 'statement', startUtf16: 20_000, endUtf16: 20_008 });
    expect(runLabelOf(target)).toBe('Run statement');
  });
});

describe('statementsOf', () => {
  it('keeps the range, whether it runs, and a semicolon after it', () => {
    const analysis = {
      statements: [
        { startUtf16: 0, endUtf16: 8, allowed: true, statementClass: 'read' },
        { startUtf16: 10, endUtf16: 18, allowed: false, statementClass: 'dml' }
      ]
    } as unknown as SqlAnalysis;
    // The marks say which statement writes.
    expect(statementsOf(analysis, TEXT)).toEqual([
      { ...TWO[0], write: false },
      { ...TWO[1], write: true }
    ]);
  });

  it('writesIn: a write of the range, or of the whole text with none; selectionRange', () => {
    const marks = [
      { startUtf16: 0, endUtf16: 8, allowed: true, semicolon: true, write: false },
      { startUtf16: 10, endUtf16: 18, allowed: true, semicolon: false, write: true }
    ];
    expect(writesIn(marks, { startUtf16: 0, endUtf16: 8 })).toBe(false);
    expect(writesIn(marks, { startUtf16: 12, endUtf16: 14 })).toBe(true);
    expect(writesIn(marks, undefined)).toBe(true);
    expect(writesIn(null, undefined)).toBe(false);
    expect(selectionRange({ selectionStart: 9, selectionEnd: 3, cursorOffset: 3 })).toEqual({
      startUtf16: 3,
      endUtf16: 9
    });
    expect(selectionRange({ selectionStart: 3, selectionEnd: 3, cursorOffset: 3 })).toBeUndefined();
  });
});
