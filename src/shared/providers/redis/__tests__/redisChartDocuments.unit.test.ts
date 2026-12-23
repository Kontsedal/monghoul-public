import { describe, expect, it } from 'bun:test';
import { redisChartDocuments } from '@shared/providers/redis/redisChart';
import type { SqlCell, SqlColumn, TabularPayload } from '@shared/providers/tabular';

/**
 * A console reply's table as chart documents: a text column whose every value is a canonical
 * number reads as numbers, an integer past 2^53 keeps every digit, one other value keeps the
 * column text, and `entry` stays as the reply gave it.
 */

const column = (ordinal: number, name: string, category: SqlColumn['category']): SqlColumn => ({
  id: `c${ordinal}`,
  ordinal,
  name,
  typeName: '',
  format: 'redis-text',
  category
});

const table = (
  values: SqlCell[],
  valueCategory: SqlColumn['category'] = 'text',
  entryCategory: SqlColumn['category'] = 'text'
): TabularPayload => ({
  kind: 'tabular',
  columns: [column(0, 'entry', entryCategory), column(1, 'value', valueCategory)],
  rows: values.map((value, index) => [String(index + 1), value]),
  completeness: {
    rowsComplete: true,
    valuesComplete: true,
    reason: 'complete',
    continuation: null,
    rerunRequired: false
  }
});

const values = (docs: Record<string, unknown>[]) => docs.map((doc) => doc['value']);

describe('redisChartDocuments', () => {
  it('reads a text column of integers as numbers, an unsafe one as its exact wrapper', () => {
    expect(values(redisChartDocuments(table(['42', '-7', '0', '9007199254740993'])))).toEqual([
      42,
      -7,
      0,
      { $numberLong: '9007199254740993' }
    ]);
  });

  it('reads a column with a fraction or an exponent as floats, and skips NULL', () => {
    expect(values(redisChartDocuments(table(['1.5', '2', null, '3e2'])))).toEqual([
      1.5,
      2,
      null,
      300
    ]);
    // `other` is a reply of mixed kinds; its numeric text reads the same.
    expect(values(redisChartDocuments(table(['1', '2.5'], 'other')))).toEqual([1, 2.5]);
  });

  it('keeps the column text for one other value, a leading zero, a plus, inf, a cut value or bytes', () => {
    for (const odd of [
      'abc',
      '007',
      '+1',
      'inf',
      '1.',
      '',
      { kind: 'truncated', prefix: '1', originalBytes: 2_000_000 },
      { kind: 'bytes', hex: 'ff', originalBytes: 1 }
    ] as SqlCell[]) {
      const docs = redisChartDocuments(table(['1', odd]));
      expect(docs[0]?.['value']).toBe('1');
    }
    // A column of NULLs only has nothing to read: it stays text.
    expect(values(redisChartDocuments(table([null, null])))).toEqual([null, null]);
  });

  it('keeps entry as the reply gave it, and a typed column as its type', () => {
    const map = redisChartDocuments(table(['5'], 'text', 'text'));
    expect(map[0]?.['entry']).toBe('1');
    const list = redisChartDocuments(table(['5'], 'text', 'integer'));
    expect(list[0]?.['entry']).toBe(1);
    expect(values(redisChartDocuments(table(['1.25'], 'decimal')))).toEqual([
      { $numberDecimal: '1.25' }
    ]);
  });
});
