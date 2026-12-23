import { isBytesCell, isCutCell, type SqlCell } from '@shared/providers/sql/sqlResult';
import { describe, expect, it } from 'vitest';

/** The kinds of a SQL cell: a check for "cut" asks `isCutCell`, never "not a string". */

describe('isCutCell', () => {
  it('is true for a cut value only', () => {
    const cut: SqlCell = { kind: 'truncated', prefix: 'ab', originalBytes: 9 };
    expect(isCutCell(cut)).toBe(true);
    for (const cell of ['text', '', null, undefined] as const) {
      expect(isCutCell(cell)).toBe(false);
    }
  });

  it('is true for bytes whose hex is shorter than the value', () => {
    expect(isCutCell({ kind: 'bytes', hex: 'ff', originalBytes: 9 })).toBe(true);
    expect(isCutCell({ kind: 'bytes', hex: 'ff01', originalBytes: 2 })).toBe(false);
    expect(isBytesCell({ kind: 'bytes', hex: 'ff01', originalBytes: 2 })).toBe(true);
    expect(isBytesCell({ kind: 'truncated', prefix: 'a', originalBytes: 9 })).toBe(false);
  });
});
