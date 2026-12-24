import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import {
  analyzeSample,
  compareDecimalText,
  SQL_SCHEMA_MAX_COLUMNS
} from '@shared/providers/sql/sqlSchemaStats';
import { sampleStatement, tablesamplePercent } from '@shared/providers/sql/sqlTableStatements';
import { describe, expect, it } from 'vitest';

/**
 * The Schema Analysis of a SQL sample: one pass gives each column its counts, its NULLs, its
 * distinct values, an exact min and max where its type has an order, and up to 50 values; and the
 * sample read of each plan.
 */

const column = (
  name: string,
  category: SqlColumn['category'],
  typeName: string = category
): SqlColumn => ({
  id: name,
  ordinal: 0,
  name,
  typeName,
  format: 'postgres-text',
  category
});

describe('analyzeSample', () => {
  it('counts NULLs apart from the text "NULL", and gives exact integer and decimal bounds', () => {
    const [big, price, note] = analyzeSample(
      [
        column('big', 'integer', 'int8'),
        column('price', 'decimal', 'numeric'),
        column('note', 'text')
      ],
      [
        ['9223372036854775807', '12.50', 'NULL'],
        ['-9223372036854775808', '12.5000000000000000001', null],
        ['9223372036854775806', '-0.5', 'NULL'],
        [null, null, 'b']
      ]
    );
    expect(big).toMatchObject({
      name: 'big',
      types: ['int8'],
      count: 3,
      present: 3,
      eligible: 4,
      nulls: 1,
      distinct: 3,
      min: '-9223372036854775808',
      max: '9223372036854775807'
    });
    expect(price).toMatchObject({ min: '-0.5', max: '12.5000000000000000001', nulls: 1 });
    // Text has no order here: no min, no max. The string "NULL" is a value, not SQL NULL.
    expect(note).toMatchObject({ nulls: 1, distinct: 2 });
    expect(note).not.toHaveProperty('min');
    expect(note?.values).toEqual([
      { value: 'NULL', type: 'text', count: 2 },
      { value: 'b', type: 'text', count: 1 }
    ]);
  });

  it('an empty sample and an all-NULL column have counts and no bounds', () => {
    expect(analyzeSample([column('a', 'integer')], [])).toEqual([
      expect.objectContaining({ count: 0, eligible: 0, nulls: 0, distinct: 0, values: [] })
    ]);
    const [allNull] = analyzeSample([column('a', 'integer')], [[null], [null]]);
    expect(allNull).toMatchObject({ count: 0, nulls: 2 });
    expect(allNull).not.toHaveProperty('min');
  });

  it('keeps 50 values and marks the rest, and a long text tracks no values', () => {
    const rows = Array.from({ length: 60 }, (_, i) => [String(i), i === 0 ? 'x'.repeat(201) : 'y']);
    const [many, long] = analyzeSample([column('n', 'integer'), column('t', 'text')], rows);
    expect(many?.values).toHaveLength(50);
    expect(many?.valuesOverflow).toBe(true);
    expect(many?.distinct).toBe(60);
    expect(many).toMatchObject({ min: '0', max: '59' });
    expect(long).not.toHaveProperty('values');
    expect(long?.distinct).toBe(2);
  });

  it('leaves NaN, infinity and a time text out of the order, and describes the first 512 columns', () => {
    const [ratio, at] = analyzeSample(
      [column('ratio', 'float'), column('at', 'timestamp')],
      [
        ['NaN', 'infinity'],
        ['1.5', '2026-10-24 10:00:00+00'],
        ['-2', '2026-10-23 10:00:00+00']
      ]
    );
    expect(ratio).toMatchObject({ min: '-2', max: '1.5' });
    expect(at).toMatchObject({ min: '2026-10-23 10:00:00+00', max: '2026-10-24 10:00:00+00' });
    const wide = Array.from({ length: 600 }, (_, i) => column(`c${i}`, 'integer'));
    expect(analyzeSample(wide, [])).toHaveLength(SQL_SCHEMA_MAX_COLUMNS);
  });

  it('compares decimal texts exactly', () => {
    expect(compareDecimalText('0.1', '0.10')).toBe(0);
    expect(compareDecimalText('-1.5', '-1.25')).toBe(-1);
    expect(compareDecimalText('100', '99.999')).toBe(1);
    expect(compareDecimalText('-0', '0.5')).toBe(-1);
  });
});

describe('sampleStatement', () => {
  const pg = {
    version: 1,
    providerId: 'postgresql',
    kind: 'table',
    database: 'd',
    schema: 'my "s"',
    name: 't'
  } as const;
  const ch = {
    version: 1,
    providerId: 'clickhouse',
    kind: 'table',
    database: 'd',
    name: 'a`b'
  } as const;

  it('TABLESAMPLE reads twice the share of pages, from 0.001 to 100 percent', () => {
    expect(tablesamplePercent(500, 1_000_000)).toBe(0.1);
    expect(tablesamplePercent(500, 1_000_000_000_000)).toBe(0.001);
    expect(tablesamplePercent(500, 600)).toBe(100);
    expect(sampleStatement(pg, { method: 'tablesample', percent: 0.1 }, 500)).toBe(
      'SELECT * FROM "my ""s"""."t" TABLESAMPLE SYSTEM (0.100000) LIMIT 500'
    );
  });

  it('SAMPLE n on a sampling key, and the first rows else', () => {
    expect(sampleStatement(ch, { method: 'sample' }, 100)).toBe(
      'SELECT * FROM `d`.`a\\`b` SAMPLE 100 LIMIT 100'
    );
    expect(sampleStatement(pg, { method: 'first-rows' }, 100)).toBe(
      'SELECT * FROM "my ""s"""."t" LIMIT 100'
    );
    expect(() => sampleStatement(pg, { method: 'first-rows' }, 0)).toThrow(RangeError);
  });

  it("SQLite's random order over the whole table, in the main file", () => {
    const sqlite = { version: 1, providerId: 'sqlite', kind: 'table', name: 'a"b' } as const;
    expect(sampleStatement(sqlite, { method: 'random' }, 100)).toBe(
      'SELECT * FROM main."a""b" ORDER BY random() LIMIT 100'
    );
  });
});
