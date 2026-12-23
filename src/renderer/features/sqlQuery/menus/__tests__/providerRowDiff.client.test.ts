import { diffKeys, sqlRowDiffEntries } from '@renderer/features/sqlQuery/menus/providerRowDiff';
import type { SqlCell, SqlColumn } from '@shared/providers/sql/sqlResult';
import { describe, expect, it } from 'vitest';

/**
 * SQL rows as the entries of MongoDB's Document Diff window: exact numbers with every digit, NULL,
 * booleans, a repeated column name, a cut value and JSON text, and JSON that parses.
 */

const column = (ordinal: number, name: string, category: SqlColumn['category']): SqlColumn =>
  ({
    id: `c${ordinal}`,
    ordinal,
    name,
    typeName: category,
    format: 'postgresql-text',
    category
  }) as SqlColumn;

const COLUMNS = [
  column(0, 'id', 'integer'),
  column(1, 'total', 'decimal'),
  column(2, 'ratio', 'float'),
  column(3, 'paid', 'boolean'),
  column(4, 'note', 'text'),
  column(5, 'doc', 'json'),
  column(6, 'id', 'integer')
];

const ROWS: SqlCell[][] = [
  [
    '9223372036854775807',
    '12345678901234567890.123456789',
    'NaN',
    't',
    'a "quote"\nline',
    '{"a": 1}',
    '1'
  ],
  ['-1', '0.5', '1.5e-3', 'f', null, null, '2'],
  [
    '3',
    'x',
    'inf',
    'maybe',
    { kind: 'truncated', prefix: 'long tex', originalBytes: 2048 } as SqlCell,
    '[]',
    '3'
  ]
];

describe('sqlRowDiffEntries', () => {
  it('keeps every digit of an int8 and a numeric, and writes NaN as a string', () => {
    const { entries } = sqlRowDiffEntries(COLUMNS, ROWS, [0]);
    const json = entries[0]!.json;
    expect(json).toContain('"id #1": 9223372036854775807');
    expect(json).toContain('"total": 12345678901234567890.123456789');
    expect(json).toContain('"ratio": "NaN"');
    expect(json).toContain('"paid": true');
    expect(json).toContain('"note": "a \\"quote\\"\\nline"');
    expect(json).toContain('"doc": "{\\"a\\": 1}"');
    expect(json).toContain('"id #7": 1');
  });

  it('NULL is null, false is false, a float in e notation is a number; every entry parses', () => {
    const { entries } = sqlRowDiffEntries(COLUMNS, ROWS, [1, 2]);
    expect(JSON.parse(entries[0]!.json)).toMatchObject({
      'id #1': -1,
      ratio: 0.0015,
      paid: false,
      note: null,
      doc: null
    });
    const third = JSON.parse(entries[1]!.json);
    expect(third).toMatchObject({ total: 'x', ratio: 'inf', paid: 'maybe', doc: '[]' });
    // A cut value says it is cut; its row is marked `cut`, because two can still look equal.
    expect(third.note).toBe('long tex [cut: the full value is 2048 bytes]');
  });

  it('names a repeated column by its ordinal, as the grid header does, and keeps the order asked', () => {
    expect(diffKeys(COLUMNS)).toEqual(['id #1', 'total', 'ratio', 'paid', 'note', 'doc', 'id #7']);
    const { entries, labelFields } = sqlRowDiffEntries(COLUMNS, ROWS, [2, 0]);
    expect(entries.map((entry) => entry.labels['id #1'])).toEqual(['3', '9223372036854775807']);
    expect(labelFields[0]).toEqual({ value: 'id #1', label: 'id #1' });
    expect(entries[1]!.labels['note']).toBe('a "quote"\nline');
  });

  it('keeps every key unique and every label its own column, __proto__ too', () => {
    const columns = [
      column(0, 'id', 'text'),
      column(1, 'id', 'text'),
      column(2, 'id #1', 'text'),
      column(3, '__proto__', 'text')
    ];
    const keys = diffKeys(columns);
    expect(new Set(keys).size).toBe(4);
    const { entries } = sqlRowDiffEntries(columns, [['a', 'b', 'c', 'd']], [0]);
    const entry = entries[0]!;
    expect(keys.map((key) => entry.labels[key])).toEqual(['a', 'b', 'c', 'd']);
    // The column named __proto__ keeps its own string label.
    expect(keys[3]).toBe('__proto__');
    expect(typeof entry.labels[keys[3] as string]).toBe('string');
    // The JSON has one member per column.
    expect(Object.keys(JSON.parse(entry.json))).toHaveLength(4);
  });

  it('marks a row that holds a cut value', () => {
    const { entries } = sqlRowDiffEntries(COLUMNS, ROWS, [0, 2]);
    expect(entries.map((entry) => entry.cut)).toEqual([false, true]);
  });
});

describe('a bytes cell in the diff', () => {
  it('is its own value apart from the text \\xff, and a whole one is not cut', () => {
    const columns = [column(0, 's', 'text')];
    const rows: SqlCell[][] = [[{ kind: 'bytes', hex: 'ff', originalBytes: 1 }], ['\\xff']];
    const { entries } = sqlRowDiffEntries(columns, rows, [0, 1]);
    expect(entries[0]?.json).not.toBe(entries[1]?.json);
    expect(JSON.parse(entries[0]?.json ?? '{}')).toEqual({
      s: { kind: 'bytes', hex: 'ff', originalBytes: 1 }
    });
    expect(entries.map((entry) => entry.cut)).toEqual([false, false]);
    const cut: SqlCell[][] = [[{ kind: 'bytes', hex: 'ff', originalBytes: 9 }]];
    expect(sqlRowDiffEntries(columns, cut, [0]).entries[0]?.cut).toBe(true);
  });
});
