import { SQL_DATE_TEXT, SQL_TIMESTAMPTZ_TEXT } from '@renderer/features/sqlQuery/edit/sqlDateText';
import {
  invalidValueText,
  notLabelText,
  notNumberText,
  notWholeNumberText,
  outOfRangeText,
  parameterInputOf
} from '@renderer/features/sqlQuery/parameters/parameterInputs';
import type { ParameterField } from '@renderer/features/sqlQuery/parameters/providerQuery.parameters';
import { describe, expect, it } from 'vitest';

/** The input of a query parameter's field: its type, kind and checks. */

const pg = (patch: Partial<ParameterField> = {}): ParameterField => ({
  name: '1',
  label: '$1',
  dialect: 'postgresql',
  type: null,
  otherTypes: [],
  value: undefined,
  nullable: true,
  ...patch
});
const ch = (type: string): ParameterField => ({
  ...pg({ name: 'v', label: 'v', dialect: 'clickhouse', type, nullable: false })
});

describe('parameterInputOf', () => {
  it("PostgreSQL: the server's type before the cast, and the kind of its base", () => {
    const described = parameterInputOf(
      pg({ type: 'text', described: { type: 'bigint', base: 'bigint', category: 'N' } })
    );
    expect(described).toMatchObject({ kind: 'integer', typeLabel: 'bigint' });
    expect(described.range).toEqual({ min: -(2n ** 63n), max: 2n ** 63n - 1n });
    // A domain over a date takes the calendar of its base.
    expect(
      parameterInputOf(pg({ described: { type: 'birthday', base: 'date', category: 'D' } }))
    ).toEqual({ kind: 'date', codec: SQL_DATE_TEXT, typeLabel: 'birthday' });
    expect(
      parameterInputOf(
        pg({
          described: {
            type: 'timestamp with time zone',
            base: 'timestamp with time zone',
            category: 'D'
          }
        })
      ).codec
    ).toBe(SQL_TIMESTAMPTZ_TEXT);
    expect(
      parameterInputOf(
        pg({ described: { type: 'mood', base: 'mood', category: 'E', labels: ['sad', 'ok'] } })
      )
    ).toEqual({ kind: 'enum', labels: ['sad', 'ok'], typeLabel: 'mood' });
    for (const [type, kind] of [
      ['boolean', 'boolean'],
      ['numeric', 'decimal'],
      ['double precision', 'decimal'],
      ['integer[]', 'text'],
      ['interval', 'text'],
      ['money', 'text']
    ] as const) {
      expect(
        parameterInputOf(pg({ described: { type, base: type, category: 'N' } })).kind,
        type
      ).toBe(kind);
    }
  });

  it('PostgreSQL with no describe: the cast; an unknown type keeps its reason', () => {
    expect(parameterInputOf(pg({ type: 'pg_catalog.int4' }))).toMatchObject({
      kind: 'integer',
      typeLabel: 'pg_catalog.int4'
    });
    expect(parameterInputOf(pg({ type: 'numeric(10, 2)' })).kind).toBe('decimal');
    expect(parameterInputOf(pg({ type: 'timestamptz' })).codec).toBe(SQL_TIMESTAMPTZ_TEXT);
    expect(parameterInputOf(pg({ unknownType: 'could not determine' }))).toEqual({
      kind: 'text',
      typeLabel: null,
      unknown: 'could not determine'
    });
  });

  it('ClickHouse: the type in the text, through Nullable and LowCardinality', () => {
    expect(parameterInputOf(ch('Nullable(Bool)')).kind).toBe('boolean');
    expect(parameterInputOf(ch("DateTime64(3, 'UTC')")).codec?.placeholder).toBe(
      'YYYY-MM-DD HH:MM:SS.fff'
    );
    expect(parameterInputOf(ch("Enum8('a' = 1, 'b' = 2)"))).toMatchObject({
      kind: 'enum',
      labels: ['a', 'b'],
      numbered: true
    });
    expect(parameterInputOf(ch('UInt8')).range).toEqual({ min: 0n, max: 255n });
    expect(parameterInputOf(ch('Int256')).range?.min).toBe(-(2n ** 255n));
    expect(parameterInputOf(ch('BIGINT')).range?.max).toBe(2n ** 63n - 1n);
    expect(parameterInputOf(ch('Decimal(10, 2)')).kind).toBe('decimal');
    expect(parameterInputOf(ch('Float64')).kind).toBe('decimal');
    expect(parameterInputOf(ch('Array(UInt8)')).kind).toBe('text');
  });
});

describe('invalidValueText', () => {
  const integer = parameterInputOf(pg({ type: 'smallint' }));
  it('a whole number: its form and its range; NULL, nothing and an empty text pass', () => {
    expect(invalidValueText(integer, '42')).toBeUndefined();
    expect(invalidValueText(integer, ' -7 ')).toBeUndefined();
    expect(invalidValueText(integer, '1_000')).toBeUndefined();
    expect(invalidValueText(integer, '4.5')).toBe(notWholeNumberText);
    expect(invalidValueText(integer, 'abc')).toBe(notWholeNumberText);
    expect(invalidValueText(integer, '40000')).toBe(
      outOfRangeText('smallint', { min: -32768n, max: 32767n })
    );
    expect(
      invalidValueText(parameterInputOf(ch('UInt64')), '18446744073709551615')
    ).toBeUndefined();
    expect(invalidValueText(parameterInputOf(ch('UInt64')), '-1')).toContain('Out of the range');
    for (const value of [null, undefined, '', '  ']) {
      expect(invalidValueText(integer, value)).toBeUndefined();
    }
  });

  it('a decimal: a number, an exponent, infinity and NaN', () => {
    const decimal = parameterInputOf(pg({ type: 'numeric' }));
    for (const value of ['12.50', '.5', '-3', '1e-3', 'NaN', '-Infinity']) {
      expect(invalidValueText(decimal, value), value).toBeUndefined();
    }
    expect(invalidValueText(decimal, '12,50')).toBe(notNumberText);
  });

  it('an enum: a label; a ClickHouse enum also takes the number', () => {
    const mood = parameterInputOf(
      pg({ described: { type: 'mood', base: 'mood', category: 'E', labels: ['sad', 'ok'] } })
    );
    expect(invalidValueText(mood, 'ok')).toBeUndefined();
    expect(invalidValueText(mood, 'OK')).toBe(notLabelText('mood'));
    expect(invalidValueText(mood, '1')).toBe(notLabelText('mood'));
    const enum8 = parameterInputOf(ch("Enum8('a' = 1)"));
    expect(invalidValueText(enum8, '1')).toBeUndefined();
    expect(invalidValueText(enum8, 'b')).toBe(notLabelText("Enum8('a' = 1)"));
  });

  it('a text, a date and a boolean are not checked', () => {
    expect(invalidValueText(parameterInputOf(pg({ type: 'date' })), 'today')).toBeUndefined();
    expect(invalidValueText(parameterInputOf(pg()), 'anything')).toBeUndefined();
  });
});
