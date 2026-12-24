/**
 * What a chart cannot draw exactly: a 64-bit integer beyond 2^53 and a Decimal128, in the relaxed
 * Extended JSON a result carries, and a Long the result's exact-type marks show rounded.
 */
import { describe, expect, it } from 'bun:test';
import {
  type ChartExactnessConfig,
  inexactChartFields,
  type ResultMarks,
  roundedChartNote
} from '@shared/chart/chartExactness';
import type { ExactTypeMark } from '@shared/types';

const long = (digits: string) => ({ $numberLong: digits });
const decimal = (digits: string) => ({ $numberDecimal: digits });

/** A bar chart of `y` (or of `ys`) by `x`, summed. */
const bar = (
  y: string | string[],
  more: Partial<ChartExactnessConfig> = {}
): ChartExactnessConfig => ({
  chartType: 'bar',
  xAxisField: 'x',
  ...(Array.isArray(y) ? { yAxisFields: y } : { yAxisField: y }),
  aggregation: 'sum',
  ...more
});

/** The marks of a stored result, by path from its root, as the sidecar writes them. */
const marksOf = (marks: ExactTypeMark[], truncated = false): ResultMarks => ({
  markOf: (_doc, index, path) =>
    marks.find(
      (m) => JSON.stringify(m.path.map(String)) === JSON.stringify([String(index), ...path])
    ),
  truncated
});

describe('inexactChartFields', () => {
  it('accepts plain numbers, safe Longs and an Int32 or Double envelope', () => {
    const docs = [
      { n: 1.5 },
      { n: long('9007199254740991') },
      { n: long('-9007199254740991') },
      { n: { $numberInt: '7' } },
      { n: { $numberDouble: '2.5' } }
    ];
    expect(inexactChartFields(docs, bar('n'))).toEqual([]);
  });

  it('refuses a Long beyond 2^53 on either side, and any Decimal128', () => {
    expect(inexactChartFields([{ n: long('9007199254740992') }], bar('n'))).toEqual([
      { field: 'n', kind: 'long', measured: true }
    ]);
    expect(inexactChartFields([{ n: long('-9007199254740993') }], bar('n'))).toEqual([
      { field: 'n', kind: 'long', measured: true }
    ]);
    // Even a short decimal: 0.1 has no exact double.
    expect(inexactChartFields([{ n: decimal('0.1') }], bar('n'))).toEqual([
      { field: 'n', kind: 'decimal', measured: true }
    ]);
  });

  it('reads a dotted path, reports each field once in the order given, and skips an empty name', () => {
    const docs = [
      { a: { b: 1 }, c: decimal('1') },
      { a: { b: long('99999999999999999') }, c: decimal('2') }
    ];
    expect(inexactChartFields(docs, bar(['c', '', 'a.b', 'missing']))).toEqual([
      { field: 'c', kind: 'decimal', measured: true },
      { field: 'a.b', kind: 'long', measured: true }
    ]);
  });

  it('reads every measured field and every row, so a later field or row is not missed', () => {
    const docs = [
      { safe: 1, price: 2 },
      { safe: 3, price: 4 },
      { safe: 5, price: decimal('6.5') }
    ];
    expect(inexactChartFields(docs, bar(['safe', 'price']))).toEqual([
      { field: 'price', kind: 'decimal', measured: true }
    ]);
  });

  it('measures nothing for a count', () => {
    expect(inexactChartFields([{ n: decimal('1') }], bar('n', { aggregation: 'count' }))).toEqual(
      []
    );
    expect(inexactChartFields([{ n: decimal('1') }], bar('n'))).toHaveLength(1);
  });

  it('ignores a Long whose text is not an integer', () => {
    expect(inexactChartFields([{ n: long('abc') }], bar('n'))).toEqual([]);
  });

  it('draws the X field of a scatter chart as a number, so a wide Long there is refused', () => {
    const docs = [
      { x: long('9007199254740993'), n: 1 },
      { x: long('9007199254740995'), n: 2 }
    ];
    expect(inexactChartFields(docs, bar('n', { chartType: 'scatter' }))).toEqual([
      { field: 'x', kind: 'long', measured: false }
    ]);
    expect(
      inexactChartFields([{ x: decimal('1.5'), n: 1 }], bar('n', { chartType: 'scatter' }))
    ).toEqual([{ field: 'x', kind: 'decimal', measured: false }]);
    // A bar chart shows the same X as a label, and the label keeps the digits.
    expect(inexactChartFields(docs, bar('n'))).toEqual([]);
  });

  it('refuses a plain number that a mark shows is a rounded Long, on a value or a label', () => {
    const docs = [{ x: 'a', n: 9007199254740992, g: 9007199254740992 }];
    const marks = marksOf([
      { path: [0, 'n'], type: 'long', value: '9007199254740993' },
      { path: [0, 'g'], type: 'long', value: '9007199254740993' }
    ]);
    expect(inexactChartFields(docs, bar('n', { groupByFields: ['g'] }), marks)).toEqual([
      { field: 'n', kind: 'long', measured: true },
      { field: 'g', kind: 'long', measured: false }
    ]);
    // The same numbers with no marks, or with a mark of a safe Long, are what they say.
    expect(inexactChartFields(docs, bar('n', { groupByFields: ['g'] }))).toEqual([]);
    const safe = marksOf([{ path: [0, 'n'], type: 'long', value: '7' }]);
    expect(inexactChartFields([{ x: 'a', n: 7 }], bar('n'), safe)).toEqual([]);
  });

  it('refuses a plain integer beyond 2^53 when the result dropped its marks', () => {
    const docs = [{ x: 'a', n: 2 ** 60 }];
    expect(inexactChartFields(docs, bar('n'), marksOf([], true))).toEqual([
      { field: 'n', kind: 'long', measured: true }
    ]);
    expect(inexactChartFields(docs, bar('n'), marksOf([]))).toEqual([]);
    expect(inexactChartFields([{ x: 'a', n: 2.5 }], bar('n'), marksOf([], true))).toEqual([]);
  });
});

describe('roundedChartNote', () => {
  it('names the fields and what they hold, and says the table keeps the exact values', () => {
    expect(roundedChartNote([{ field: 'total', kind: 'decimal', measured: true }])).toBe(
      'The chart rounds "total": it holds Decimal128 values, which a chart draws as approximate numbers. The table, copy and export keep the exact values.'
    );
    expect(
      roundedChartNote([
        { field: 'a', kind: 'long', measured: true },
        { field: 'b', kind: 'decimal', measured: true }
      ])
    ).toContain('"a", "b": they hold 64-bit integers beyond 2^53 and Decimal128 values');
    expect(roundedChartNote([{ field: 'id', kind: 'long', measured: true }])).toContain(
      'it holds 64-bit integers beyond 2^53,'
    );
  });

  it("names a SQL result's numeric values", () => {
    expect(roundedChartNote([{ field: 'x', kind: 'decimal', measured: false }], 'sql')).toContain(
      'it holds numeric values'
    );
  });
});

describe('numeric text the chart reads as numbers (2.3.0 chart rework)', () => {
  const text = new Set(['y']);

  it('is refused when a double cannot hold it, as a Long or a Decimal128 is', () => {
    expect(
      inexactChartFields([{ x: 'a', y: '9007199254740993' }], bar('y'), undefined, text)
    ).toEqual([{ field: 'y', kind: 'text', measured: true }]);
    expect(
      inexactChartFields([{ x: 'a', y: '0.12345678901234567' }], bar('y'), undefined, text)
    ).toEqual([{ field: 'y', kind: 'text', measured: true }]);
  });

  it('gets a note that names numbers stored as text, alone and beside the other kinds', () => {
    expect(roundedChartNote([{ field: 'code', kind: 'text', measured: true }])).toBe(
      'The chart rounds "code": it holds numbers stored as text with more than 15 digits, which a chart draws as approximate numbers. The table, copy and export keep the exact values.'
    );
    expect(
      roundedChartNote([
        { field: 'a', kind: 'long', measured: true },
        { field: 'b', kind: 'decimal', measured: true },
        { field: 'c', kind: 'text', measured: true }
      ])
    ).toContain(
      'they hold 64-bit integers beyond 2^53, Decimal128 values and numbers stored as text with more than 15 digits,'
    );
    expect(
      roundedChartNote(
        [
          { field: 'a', kind: 'decimal', measured: true },
          { field: 'b', kind: 'text', measured: true }
        ],
        'sql'
      )
    ).toContain('they hold numeric values and numbers stored as text with more than 15 digits,');
  });

  it('passes a text a double holds, whatever its zeros and exponent', () => {
    for (const y of ['9007199254740991', '284.90', '0.1', '-1.5e3', '1e20', '0.000']) {
      expect(inexactChartFields([{ x: 'a', y }], bar('y'), undefined, text)).toEqual([]);
    }
  });

  it('reads no text as a number for a field the set does not name, or as a label', () => {
    const rows = [{ x: '9007199254740993', y: '9007199254740993' }];
    expect(inexactChartFields(rows, bar('y'))).toEqual([]);
    expect(inexactChartFields(rows, bar('y'), undefined, new Set(['x']))).toEqual([]);
    expect(inexactChartFields(rows, bar('y', { aggregation: 'count' }), undefined, text)).toEqual(
      []
    );
  });
});

describe('the 2.3.0 chart kinds', () => {
  const docs = [{ x: decimal('1.5'), n: decimal('2.5'), c: decimal('3.5') }];

  it('measures the X field of a histogram, and nothing else', () => {
    expect(
      inexactChartFields(docs, bar('n', { chartType: 'histogram', aggregation: 'count' }))
    ).toEqual([{ field: 'x', kind: 'decimal', measured: true }]);
    expect(inexactChartFields(docs, bar('n', { chartType: 'histogram', xAxisField: '' }))).toEqual(
      []
    );
  });

  it('measures the value of a heatmap and shows its Y category as a label', () => {
    expect(
      inexactChartFields(docs, bar('n', { chartType: 'heatmap', yCategoryField: 'c' }))
    ).toEqual([{ field: 'n', kind: 'decimal', measured: true }]);
    const marks = marksOf([{ path: [0, 'c'], type: 'long', value: '9007199254740993' }]);
    expect(
      inexactChartFields(
        [{ x: 'a', n: 1, c: 9007199254740992 }],
        bar('n', { chartType: 'heatmap', yCategoryField: 'c' }),
        marks
      )
    ).toEqual([{ field: 'c', kind: 'long', measured: false }]);
  });

  it('measures the value of a box plot and of a single number, even with a count', () => {
    expect(
      inexactChartFields(docs, bar('n', { chartType: 'boxplot', aggregation: 'count' }))
    ).toEqual([{ field: 'n', kind: 'decimal', measured: true }]);
    expect(inexactChartFields(docs, bar('n', { chartType: 'kpi', xAxisField: '' }))).toEqual([
      { field: 'n', kind: 'decimal', measured: true }
    ]);
  });
});
