import {
  BYTES_FILTER_TEXT,
  CUT_FILTER_TEXT,
  clickhouseBaseType,
  FILTER_VALUE_MAX,
  filterCondition,
  filterParameter,
  LONG_FILTER_TEXT,
  NAN_FILTER_TEXT,
  RAW_BYTES_FILTER_TEXT,
  TYPE_FILTER_TEXT
} from '@shared/providers/sql/sqlFilterLiteral';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import { describe, expect, it } from 'vitest';

/** The condition click-to-filter writes for a cell. */

const pg = (category: SqlColumn['category'], typeName: string) => ({ category, typeName });
const ch = (typeName: string, timeZone?: string) => ({
  category: 'other' as const,
  typeName,
  ...(timeZone ? { timeZone } : {})
});

const written = (
  cell: Parameters<typeof filterCondition>[0],
  column: Parameters<typeof filterCondition>[1],
  dialect: 'postgresql' | 'clickhouse' | 'sqlite',
  operator: 'filter' | 'exclude' = 'filter'
) => {
  const condition = filterCondition(cell, column, operator, dialect);
  return condition.ok ? condition.condition('c') : condition.reason;
};

describe('filterCondition: PostgreSQL', () => {
  it('numbers bare with every digit, a float quoted, a boolean as a word', () => {
    expect(written('123456789012345678901234567890', pg('integer', 'numeric'), 'postgresql')).toBe(
      'c = 123456789012345678901234567890'
    );
    expect(written('12.50', pg('decimal', 'numeric'), 'postgresql')).toBe('c = 12.50');
    expect(written('NaN', pg('decimal', 'numeric'), 'postgresql')).toBe("c = 'NaN'");
    expect(written('0.1', pg('float', 'float4'), 'postgresql')).toBe("c = '0.1'");
    expect(written('t', pg('boolean', 'bool'), 'postgresql')).toBe('c = true');
    expect(written('f', pg('boolean', 'bool'), 'postgresql', 'exclude')).toBe('c <> false');
  });

  it("text quoted with ' doubled; a backslash makes an E'' string; json compares as text", () => {
    expect(written("it's", pg('text', 'text'), 'postgresql')).toBe("c = 'it''s'");
    expect(written('a\\b', pg('text', 'text'), 'postgresql')).toBe("c = E'a\\\\b'");
    expect(written('2026-10-25 10:00:00+00', pg('timestamp', 'timestamptz'), 'postgresql')).toBe(
      "c = '2026-10-25 10:00:00+00'"
    );
    expect(written('{"a": 1}', pg('json', 'json'), 'postgresql')).toBe(`c::text = '{"a": 1}'`);
    expect(written('{"a": 1}', pg('json', 'jsonb'), 'postgresql')).toBe(`c = '{"a": 1}'`);
    // An array of json has no equality either.
    expect(written('{}', pg('array', '_json'), 'postgresql')).toBe(TYPE_FILTER_TEXT);
  });

  it('NULL, a cut value, a long value and a lone surrogate', () => {
    expect(written(null, pg('text', 'text'), 'postgresql')).toBe('c IS NULL');
    expect(written(null, pg('text', 'text'), 'postgresql', 'exclude')).toBe('c IS NOT NULL');
    expect(
      written(
        { kind: 'truncated', prefix: 'ab', originalBytes: 9 } as never,
        pg('text', 'text'),
        'postgresql'
      )
    ).toBe(CUT_FILTER_TEXT);
    expect(written('x'.repeat(FILTER_VALUE_MAX + 1), pg('text', 'text'), 'postgresql')).toBe(
      LONG_FILTER_TEXT
    );
    expect(written('a\uD800b', pg('text', 'text'), 'postgresql')).toBe(TYPE_FILTER_TEXT);
  });
});

describe('filterCondition: ClickHouse', () => {
  it('integers bare up to 64 bits; wider ones, Float32 and Decimal cast', () => {
    expect(written('18446744073709551615', ch('UInt64'), 'clickhouse')).toBe(
      'c = 18446744073709551615'
    );
    expect(written('170141183460469231731687303715884105727', ch('Int128'), 'clickhouse')).toBe(
      "c = CAST('170141183460469231731687303715884105727' AS Int128)"
    );
    expect(written('0.1', ch('Nullable(Float32)'), 'clickhouse')).toBe(
      "c = CAST('0.1' AS Float32)"
    );
    expect(written('0.1', ch('Float64'), 'clickhouse')).toBe('c = 0.1');
    expect(written('1.50', ch('Decimal(18, 4)'), 'clickhouse')).toBe(
      "c = CAST('1.50' AS Decimal(18, 4))"
    );
    expect(written('nan', ch('Float64'), 'clickhouse')).toBe(NAN_FILTER_TEXT);
  });

  it('strings with ClickHouse escapes; dates and times with the zone; complex types refused', () => {
    expect(written("a'b\\c\n", ch('LowCardinality(String)'), 'clickhouse')).toBe(
      "c = 'a\\'b\\\\c\\n'"
    );
    expect(written('2026-10-25', ch('Date'), 'clickhouse')).toBe("c = toDate('2026-10-25')");
    // A time compares as its text: in an hour the clock repeats, one text is two instants.
    expect(written('2026-10-25 10:00:00', ch("DateTime('UTC')", 'UTC'), 'clickhouse')).toBe(
      "toString(c) = '2026-10-25 10:00:00'"
    );
    expect(
      written(
        '2026-10-25 10:00:00.123',
        ch("DateTime64(3, 'Europe/Kyiv')", 'Europe/Kyiv'),
        'clickhouse',
        'exclude'
      )
    ).toBe("toString(c) <> '2026-10-25 10:00:00.123'");
    expect(written('b', ch("Enum8('a' = 1, 'b' = 2)"), 'clickhouse')).toBe(
      "c = CAST('b' AS Enum8('a' = 1, 'b' = 2))"
    );
    expect(written('true', ch('Bool'), 'clickhouse', 'exclude')).toBe('c <> true');
    expect(written('[1,2]', ch('Array(UInt8)'), 'clickhouse')).toBe(TYPE_FILTER_TEXT);
    // Bytes that are not UTF-8 show as hex text, which a string may also be.
    expect(written('\\xff00c328', ch('String'), 'clickhouse')).toBe(BYTES_FILTER_TEXT);
    expect(written('\\xff00', ch('FixedString(2)'), 'clickhouse')).toBe(BYTES_FILTER_TEXT);
    expect(written(null, ch('Nullable(Array(UInt8))'), 'clickhouse')).toBe('c IS NULL');
  });

  it('clickhouseBaseType takes off Nullable and LowCardinality', () => {
    expect(clickhouseBaseType('LowCardinality(Nullable(String))')).toBe('String');
    expect(clickhouseBaseType('Nullable(DateTime64(3))')).toBe('DateTime64(3)');
  });
});

describe('filterCondition and filterParameter: SQLite', () => {
  const sq = (category: SqlColumn['category'], typeName: string) =>
    ({ category, typeName, timeZone: null }) as never;

  it('a plain number bare unless the column is TEXT; other text quoted with no E string', () => {
    expect(written('42', sq('integer', 'INTEGER'), 'sqlite')).toBe('c = 42');
    expect(written('-2.5', sq('float', 'REAL'), 'sqlite')).toBe('c = -2.5');
    expect(written('1', sq('other', 'BOOLEAN'), 'sqlite', 'exclude')).toBe('c <> 1');
    expect(written('9223372036854775807', sq('integer', 'INTEGER'), 'sqlite')).toBe(
      'c = 9223372036854775807'
    );
    expect(written('42', sq('text', 'TEXT'), 'sqlite')).toBe("c = '42'");
    expect(written('007', sq('integer', 'INTEGER'), 'sqlite')).toBe("c = '007'");
    // A backslash stays as it is, and a JSON column compares as it is: SQLite has no E'' or ::.
    expect(written('a\\b', sq('text', 'TEXT'), 'sqlite')).toBe("c = 'a\\b'");
    expect(written(`{"a": "it's"}`, sq('other', 'JSON'), 'sqlite')).toBe(`c = '{"a": "it''s"}'`);
    expect(written('a\u0000b', sq('text', 'TEXT'), 'sqlite')).toBe(TYPE_FILTER_TEXT);
    expect(written(null, sq('text', 'TEXT'), 'sqlite')).toBe('c IS NULL');
  });

  it('a parameter compares the column as it is, with the cell text as the value', () => {
    const at = (p: ReturnType<typeof filterParameter>) => p?.condition('c', 'P');
    const json = filterParameter('{"a":1}', sq('other', 'JSON'), 'exclude', 'sqlite');
    expect([at(json), json?.value, json?.type]).toEqual(['c <> P', '{"a":1}', '']);
    expect(filterParameter('1', sq('other', 'BOOLEAN'), 'filter', 'sqlite')?.value).toBe('1');
    expect(filterParameter('a\u0000b', sq('text', 'TEXT'), 'filter', 'sqlite')).toBeNull();
  });
});

describe('filterParameter', () => {
  const pg = (category: SqlColumn['category'], typeName: string) =>
    ({ category, typeName, timeZone: null }) as never;
  const at = (p: ReturnType<typeof filterParameter>) => p?.condition('c', 'P');

  it('PostgreSQL: the left side of the literal rules, the cell text, no type', () => {
    const int = filterParameter('42', pg('integer', 'int4'), 'filter', 'postgresql');
    expect([at(int), int?.value]).toEqual(['c = P', '42']);
    const json = filterParameter('{"a":1}', pg('json', 'json'), 'exclude', 'postgresql');
    expect(at(json)).toBe('c::text <> P');
    expect(filterParameter('t', pg('boolean', 'bool'), 'filter', 'postgresql')?.value).toBe('true');
    // An array of a type with no equality is refused, as its literal is.
    expect(filterParameter('{}', pg('json', '_json'), 'filter', 'postgresql')).toBeNull();
  });

  it('ClickHouse: the base type, a time as its text, the refusals of the literal rules', () => {
    const ch = (typeName: string) => ({ category: 'text', typeName, timeZone: null }) as never;
    expect(
      filterParameter('x', ch('LowCardinality(Nullable(String))'), 'filter', 'clickhouse')?.type
    ).toBe('String');
    const time = filterParameter('2026-10-26 10:00:00', ch('DateTime'), 'filter', 'clickhouse');
    expect([at(time), time?.type]).toEqual(['toString(c) = P', 'String']);
    expect(filterParameter('1', ch('Int128'), 'filter', 'clickhouse')?.type).toBe('Int128');
    expect(filterParameter('nan', ch('Float64'), 'filter', 'clickhouse')).toBeNull();
    expect(filterParameter('\\x00ff', ch('String'), 'filter', 'clickhouse')).toBeNull();
  });

  it('none for NULL, a cut value and a line break: the filter writes the literal', () => {
    const col = pg('text', 'text');
    expect(filterParameter(null, col, 'filter', 'postgresql')).toBeNull();
    expect(filterParameter('a\nb', col, 'filter', 'postgresql')).toBeNull();
    expect(
      filterParameter(
        { kind: 'truncated', prefix: 'a', originalBytes: 9 } as never,
        col,
        'filter',
        'postgresql'
      )
    ).toBeNull();
  });
});

describe('a cell of bytes that are not UTF-8', () => {
  it('cannot filter, and says it is bytes; the text \\xff still says it may be its text', () => {
    const bytes = { kind: 'bytes', hex: 'ff', originalBytes: 1 } as const;
    expect(written(bytes as never, ch('String'), 'clickhouse')).toBe(RAW_BYTES_FILTER_TEXT);
    expect(written('\\xff00', ch('String'), 'clickhouse')).toBe(BYTES_FILTER_TEXT);
    expect(
      filterParameter(bytes as never, ch('String') as never, 'filter', 'clickhouse')
    ).toBeNull();
  });
});
