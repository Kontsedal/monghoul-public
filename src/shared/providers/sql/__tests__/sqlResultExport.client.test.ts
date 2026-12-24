import type { SqlCell, SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import {
  delimitedField,
  excelCell,
  significantDigits,
  sqlResultDelimited,
  sqlResultHasCut,
  sqlResultJson
} from '@shared/providers/sql/sqlResultExport';
import { describe, expect, it } from 'vitest';

/**
 * The export texts of a SQL result: exact text, ordinal headers with duplicates, NULL as an empty
 * field, and an Excel number only when a double holds the text.
 */

const col = (ordinal: number, name: string, category: SqlColumn['category']) =>
  ({
    id: `c${ordinal}`,
    ordinal,
    name,
    typeOid: 0,
    typeName: 't',
    category,
    format: 'postgres-text'
  }) as SqlColumn;

const result = (rows: SqlCell[][]) =>
  ({
    payload: {
      kind: 'tabular',
      columns: [col(0, 'a', 'text'), col(1, 'a', 'integer')],
      rows,
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  }) as unknown as SqlResult;

describe('the SQL export texts', () => {
  it('quotes a field with the delimiter, a line break or a quote, and leaves NULL empty', () => {
    expect(delimitedField('plain', ',')).toBe('plain');
    expect(delimitedField('a,b', ',')).toBe('"a,b"');
    expect(delimitedField('a,b', '\t')).toBe('a,b');
    expect(delimitedField('a\tb', '\t')).toBe('"a\tb"');
    expect(delimitedField('x"y', ',')).toBe('"x""y"');
    expect(delimitedField('r\rn', ',')).toBe('"r\rn"');
    expect(delimitedField(null, ',')).toBe('');
    // A cut value's start carries its label.
    expect(delimitedField({ kind: 'truncated', prefix: 'st', originalBytes: 9 }, ',')).toBe(
      'st [cut: the full value is 9 bytes]'
    );
  });

  it('writes the ordinal headers with duplicates, and every row in order', () => {
    const r = result([
      ['x', '9007199254740993'],
      [null, '1']
    ]);
    expect(sqlResultDelimited(r, ',')).toBe('a,a\nx,9007199254740993\n,1\n');
    expect(sqlResultDelimited(r, '\t')).toBe('a\ta\nx\t9007199254740993\n\t1\n');
    expect(JSON.parse(sqlResultJson(r))).toMatchObject({
      rows: [
        ['x', '9007199254740993'],
        [null, '1']
      ]
    });
    expect(sqlResultHasCut(r)).toBe(false);
    expect(
      sqlResultHasCut(result([[{ kind: 'truncated', prefix: 'p', originalBytes: 5 }, '1']]))
    ).toBe(true);
  });

  it('writes an Excel number only when Excel keeps every digit', () => {
    const int = col(0, 'n', 'integer');
    const dec = col(0, 'd', 'decimal');
    const flt = col(0, 'f', 'float');
    const bool = col(0, 'b', 'boolean');
    expect(excelCell('42', int)).toEqual({ value: 42 });
    expect(excelCell('123456789012345', int)).toEqual({ value: 123456789012345 });
    expect(excelCell('-123456789012345', int)).toEqual({ value: -123456789012345 });
    // 16 digits: a safe integer, but Excel would show its last digit as 0.
    expect(excelCell('1234567890123456', int)).toEqual({ value: '1234567890123456' });
    expect(excelCell('9007199254740991', int)).toEqual({ value: '9007199254740991' });
    expect(excelCell('9007199254740993', int)).toEqual({ value: '9007199254740993' });
    // A decimal keeps its scale as the number format.
    expect(excelCell('0.5', dec)).toEqual({ value: 0.5, numFmt: '0.0' });
    expect(excelCell('12.50', dec)).toEqual({ value: 12.5, numFmt: '0.00' });
    expect(excelCell('-0.001', dec)).toEqual({ value: -0.001, numFmt: '0.000' });
    expect(excelCell('100', dec)).toEqual({ value: 100 });
    expect(excelCell('12345678901234.5', dec)).toEqual({ value: 12345678901234.5, numFmt: '0.0' });
    expect(excelCell('1234567890.123456', dec)).toEqual({ value: '1234567890.123456' });
    expect(excelCell('0.1234567890123456', dec)).toEqual({ value: '0.1234567890123456' });
    expect(excelCell('NaN', dec)).toEqual({ value: 'NaN' });
    // A long scale is text: a double would make it 0, and the format would pass Excel's limit.
    expect(excelCell(`0.${'0'.repeat(399)}1`, dec)).toEqual({ value: `0.${'0'.repeat(399)}1` });
    expect(excelCell('0.0000000000000001', dec)).toEqual({ value: '0.0000000000000001' });
    expect(excelCell('0.000000000000001', dec)).toEqual({
      value: 0.000000000000001,
      numFmt: '0.000000000000000'
    });
    expect(excelCell('1.5', flt)).toEqual({ value: 1.5 });
    expect(excelCell('NaN', flt)).toEqual({ value: 'NaN' });
    expect(excelCell('Infinity', flt)).toEqual({ value: 'Infinity' });
    expect(excelCell('t', bool)).toEqual({ value: true });
    expect(excelCell('f', bool)).toEqual({ value: false });
    // ClickHouse's Bool.
    expect(excelCell('true', bool)).toEqual({ value: true });
    expect(excelCell('false', bool)).toEqual({ value: false });
    expect(excelCell('2026-10-22', col(0, 'd', 'date'))).toEqual({ value: '2026-10-22' });
    expect(excelCell(null, int)).toEqual({ value: null });
    expect(excelCell({ kind: 'truncated', prefix: '12', originalBytes: 9 }, int)).toEqual({
      value: '12 [cut: the full value is 9 bytes]'
    });
  });

  it('counts the significant digits with no sign, point or leading zeros', () => {
    expect(significantDigits('0')).toBe(1);
    expect(significantDigits('-000123')).toBe(3);
    expect(significantDigits('0.0012')).toBe(2);
    expect(significantDigits('12.50')).toBe(4);
  });
});
