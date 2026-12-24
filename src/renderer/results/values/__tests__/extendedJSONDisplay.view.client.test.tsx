import {
  formatCellValue,
  formatDisplayValue,
  formatInlineJSON,
  getDocumentPreview,
  SyntaxHighlightedJSON,
  TypeBadge
} from '@renderer/results/values/extendedJSONDisplay';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/theme', () => ({
  getMongoTypeColorCSS: (type: string) => `color-${type}`
}));

// The inline preview reads the date as PARTS (it emits two runs — the date and its smaller
// relative suffix — so the auto-fit measurement can size each one); the cell renderer still
// reads it as a node. Both seams are mocked.
vi.mock('@renderer/utils/dateDisplayFormat', () => ({
  formatDate: () => 'formatted-date',
  formatDateNode: () => 'formatted-date-node',
  formatDateAbsolute: () => 'absolute-date',
  dateDisplayParts: () => ({ main: 'date-main', suffix: '(date-suffix)' }),
  RELATIVE_SUFFIX_SCALE: 0.85,
  RELATIVE_SUFFIX_GAP_EM: 0.4
}));

function text(node: ReactNode): string {
  return render(<div>{node}</div>).container.textContent ?? '';
}

describe('extended JSON display renderers', () => {
  it('renders inline primitives, nested values, Extended JSON leaves, and truncation', () => {
    expect(text(formatInlineJSON(null))).toBe('null');
    expect(text(formatInlineJSON(undefined))).toBe('undefined');
    expect(text(formatInlineJSON(true))).toBe('true');
    expect(text(formatInlineJSON(42))).toBe('42');
    expect(text(formatInlineJSON('hello'))).toBe('"hello"');
    expect(text(formatInlineJSON(Symbol('marker')))).toBe('Symbol(marker)');
    expect(text(formatInlineJSON('abcdef', 5))).toContain('abc…');
    expect(text(formatInlineJSON('abcdef', 1))).toBe('');
    expect(text(formatInlineJSON('ignored', 0))).toBe('');

    expect(text(formatInlineJSON([{ $oid: '507f1f77bcf86cd799439011' }]))).toContain(
      '507f1f77bcf86cd799439011'
    );
    expect(text(formatInlineJSON([{ $date: '2024-01-01' }]))).toContain('date-main(date-suffix)');
    for (const value of [
      { $numberLong: '99' },
      { $numberDecimal: '1.5' },
      { $numberInt: '7' },
      { $numberDouble: '3.5' }
    ]) {
      expect(text(formatInlineJSON([value]))).toMatch(/99|1\.5|7|3\.5/);
    }
    expect(text(formatInlineJSON([{ $symbol: 'status' }]))).toContain('status');

    expect(text(formatInlineJSON({ nested: { city: 'Kyiv' }, values: [1, false] }, 200))).toBe(
      '{ nested : { city : "Kyiv" }, values : [ 1, false ] }'
    );
    expect(text(formatInlineJSON([1, 2, 3, 4], 8))).toContain('(4)');
    expect(text(formatInlineJSON({ first: 1, second: 2 }, 8))).toContain('(2)');
    // A key with no room left for its value shows `…`, once, and the count.
    expect(text(formatInlineJSON({ first: 'abcdefghij', second: 2 }, 12))).toBe(
      '{ first : … } (2)'
    );
    // The last key too, where no next key adds the `…`.
    expect(text(formatInlineJSON({ first: 1, second: 'abcdefghij' }, 20))).toBe(
      '{ first : 1, second : … } (2)'
    );
  });

  it('renders multiline JSON leaves, recursion, empty containers, and line limits', () => {
    const value = {
      nullValue: null,
      undefinedValue: undefined,
      booleanValue: true,
      numberValue: 42,
      stringValue: 'hello',
      oid: { $oid: '507f1f77bcf86cd799439011' },
      date: { $date: '2024-01-01' },
      long: { $numberLong: '99' },
      decimal: { $numberDecimal: '1.5' },
      int: { $numberInt: '7' },
      double: { $numberDouble: '3.5' },
      regex: { $regex: '^abc' },
      regexV2: { $regularExpression: { pattern: '^xyz', options: 'im' } },
      binary: { $binary: { base64: 'AA==', subType: '00' } },
      timestamp: { $timestamp: { t: 10, i: 2 } },
      min: { $minKey: 1 },
      max: { $maxKey: 1 },
      code: { $code: 'return 1' },
      nested: [{ child: 'value' }, []],
      empty: {}
    };
    const output = text(<SyntaxHighlightedJSON value={value} maxLines={100} />);

    for (const expected of [
      'null',
      'undefined',
      'true',
      '42',
      '"hello"',
      'ObjectId("507f1f77bcf86cd799439011")',
      'ISODate("formatted-date-node")',
      'NumberLong("99")',
      'NumberDecimal("1.5")',
      '/^abc/',
      '/^xyz/im',
      'Binary(…)',
      'Timestamp(10, 2)',
      'MinKey',
      'MaxKey',
      'return 1',
      'child',
      '[]',
      '{}'
    ]) {
      expect(output).toContain(expected);
    }

    expect(text(<SyntaxHighlightedJSON value={[]} />)).toBe('[]');
    expect(text(<SyntaxHighlightedJSON value={{}} />)).toBe('{}');
    expect(text(<SyntaxHighlightedJSON value={5} />)).toBe('5');
    expect(text(<SyntaxHighlightedJSON value={[1, 2, 3, 4]} maxLines={2} />)).toContain('…');
    expect(
      text(<SyntaxHighlightedJSON value={{ a: 1, b: 2, c: 3, d: 4 }} maxLines={2} />)
    ).toContain('…');
  });

  it('formats every tree-display value category', () => {
    const cases: Array<[unknown, string]> = [
      [null, 'null'],
      [undefined, 'undefined'],
      [{ $oid: 'abc' }, '"abc"'],
      [{ $date: '2024-01-01' }, 'formatted-date-node'],
      [{ $numberLong: '99' }, '99'],
      [{ $numberDecimal: '1.5' }, '1.5'],
      [{ $numberInt: '7' }, '7'],
      [{ $numberDouble: '3.5' }, '3.5'],
      [{ $regex: '^abc' }, '/^abc/'],
      [{ $regularExpression: { pattern: '^xyz', options: 'i' } }, '/^xyz/i'],
      [{ $binary: { base64: 'AA==' } }, 'Binary data'],
      [{ $timestamp: { t: 10, i: 2 } }, 'Timestamp(10, 2)'],
      [{ $minKey: 1 }, 'MinKey'],
      [{ $maxKey: 1 }, 'MaxKey'],
      [{ $symbol: 'status' }, 'Symbol(status)'],
      [{ $code: 'return 1' }, 'Code'],
      [{ $ref: 'users' }, 'DBRef'],
      [{ $undefined: true }, 'undefined'],
      [[1, 2], '[ 1, 2 ]'],
      [{ nested: true }, '{ nested : true }'],
      ['hello', '"hello"'],
      [42, '42'],
      [false, 'false'],
      [10n, '10']
    ];

    for (const [value, expected] of cases) {
      expect(text(formatDisplayValue(value))).toContain(expected);
    }
  });

  it('formats every table-cell value category', () => {
    const cases: Array<[unknown, string]> = [
      [null, 'null'],
      [undefined, '—'],
      [{ $oid: 'abc' }, '"abc"'],
      [{ $date: '2024-01-01' }, 'formatted-date-node'],
      [{ $numberLong: '99' }, '99'],
      [{ $numberDecimal: '1.5' }, '1.5'],
      [{ $numberInt: '7' }, '7'],
      [{ $numberDouble: '3.5' }, '3.5'],
      [{ $regex: '^abc' }, '/^abc/'],
      [{ $regularExpression: { pattern: '^xyz', options: 'i' } }, '/^xyz/i'],
      [{ $binary: { base64: 'AA==' } }, 'Binary'],
      [{ $timestamp: { t: 10, i: 2 } }, 'Timestamp'],
      [{ $minKey: 1 }, 'MinKey'],
      [{ $maxKey: 1 }, 'MaxKey'],
      [{ $symbol: 'status' }, 'status'],
      [[1, 2], '[ 1, 2 ]'],
      [{ nested: true }, '{ nested : true }'],
      ['hello', '"hello"'],
      [42, '42'],
      [false, 'false'],
      [10n, '10']
    ];

    for (const [value, expected] of cases) {
      expect(text(formatCellValue(value))).toContain(expected);
    }
  });

  it('renders regular and compact type badges with their MongoDB color', () => {
    const { rerender } = render(<TypeBadge type="objectId" />);
    const badge = screen.getByText('objectId');
    expect(badge).toHaveClass('tree-type-badge');
    expect(badge).not.toHaveClass('tree-type-badge--compact');
    expect(badge.style.getPropertyValue('--badge-color')).toBe('color-objectId');

    rerender(<TypeBadge type="date" compact />);
    expect(screen.getByText('date')).toHaveClass('tree-type-badge--compact');
  });

  it('uses an object placeholder in document previews instead of object coercion text', () => {
    expect(getDocumentPreview({ name: 'Project', settings: { darkMode: true } })).toBe(
      'name: Project · settings: {...}'
    );
    expect(
      getDocumentPreview({ nullable: null, count: { $numberLong: '7' }, custom: { $custom: 5 } })
    ).toBe('nullable: null · count: 7 · custom: 5');
  });
});
