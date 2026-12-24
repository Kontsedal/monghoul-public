import { chartFieldList } from '@renderer/results/views/chartView/chartFields';
import {
  chartRoundingNote,
  markSqlChartDocuments
} from '@renderer/results/views/chartView/chartRoundingNote';
import { profileResult } from '@shared/chart/chartProfile';
import {
  sqlChartColumnTypes,
  sqlChartDocuments,
  sqlChartFields,
  sqlChartValue
} from '@shared/providers/sql/sqlChart';
import type { SqlCell, SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import { describe, expect, it } from 'vitest';

/**
 * A PostgreSQL result as chart documents: the field name of each column, the exact values, and the
 * refusal that suggests a cast.
 */

const col = (ordinal: number, name: string, category: SqlColumn['category']): SqlColumn => ({
  id: `c${ordinal}`,
  ordinal,
  name,
  typeOid: 0,
  typeName: category,
  format: 'postgres-text',
  category
});

function resultOf(columns: SqlColumn[], rows: SqlCell[][]): SqlResult {
  return {
    version: 1,
    providerId: 'postgresql',
    operationId: 'op-1',
    requestDigest: 'd',
    status: 'success',
    executedAt: 'x',
    executionTimeMs: 1,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    payload: {
      kind: 'tabular',
      columns,
      rows,
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  };
}

describe('the field names', () => {
  it('a unique plain name is the field; a repeated, dotted, empty or `__type` name has its ID', () => {
    const fields = sqlChartFields([
      col(0, 'region', 'text'),
      col(1, 'id', 'integer'),
      col(2, 'id', 'integer'),
      col(3, 'a.b', 'text'),
      col(4, '', 'text'),
      col(5, '__type', 'text'),
      col(6, '__proto__', 'text')
    ]);
    expect([...fields.values()]).toEqual([
      'region',
      'id (c1)',
      'id (c2)',
      'a_b (c3)',
      ' (c4)',
      '__type (c5)',
      '__proto__ (c6)'
    ]);
  });

  it('a name the query gave that is already a field takes its ID, then `_` until free', () => {
    const fields = sqlChartFields([
      col(0, 'q (c2)', 'text'),
      col(1, 'c2', 'text'),
      col(2, 'q', 'text'),
      col(3, 'q', 'text')
    ]);
    expect([...fields.values()]).toEqual(['q (c2)', 'c2', 'c2_', 'q (c3)']);
  });
});

describe('the values', () => {
  it('a safe integer and a finite float are numbers; other integers and every decimal stay exact', () => {
    const integer = col(0, 'n', 'integer');
    const float = col(0, 'f', 'float');
    const decimal = col(0, 'd', 'decimal');
    expect(sqlChartValue('9007199254740991', integer)).toBe(9007199254740991);
    expect(sqlChartValue('-9007199254740991', integer)).toBe(-9007199254740991);
    expect(sqlChartValue('9007199254740992', integer)).toEqual({ $numberLong: '9007199254740992' });
    expect(sqlChartValue('1.5e+20', float)).toBe(1.5e20);
    expect(sqlChartValue('NaN', float)).toEqual({ $numberDouble: 'NaN' });
    expect(sqlChartValue('-Infinity', float)).toEqual({ $numberDouble: '-Infinity' });
    expect(sqlChartValue('12.50', decimal)).toEqual({ $numberDecimal: '12.50' });
  });

  it('booleans, timestamps as Date reads them, text as it is, NULL and cut values null', () => {
    expect(sqlChartValue('t', col(0, 'b', 'boolean'))).toBe(true);
    expect(sqlChartValue('f', col(0, 'b', 'boolean'))).toBe(false);
    // ClickHouse's Bool.
    expect(sqlChartValue('true', col(0, 'b', 'boolean'))).toBe(true);
    expect(sqlChartValue('false', col(0, 'b', 'boolean'))).toBe(false);
    const at = col(0, 'at', 'timestamp');
    expect(sqlChartValue('2026-10-22 14:00:00+00', at)).toBe('2026-10-22T14:00:00+00:00');
    expect(sqlChartValue('2026-10-22 14:00:00.5+05:30', at)).toBe('2026-10-22T14:00:00.5+05:30');
    expect(sqlChartValue('2026-10-22 14:00:00', at)).toBe('2026-10-22T14:00:00');
    expect(
      Number.isNaN(new Date(String(sqlChartValue('2026-10-22 14:00:00+02', at))).getTime())
    ).toBe(false);
    expect(sqlChartValue('2026-10-22', col(0, 'd', 'date'))).toBe('2026-10-22');
    expect(sqlChartValue('{"a":1}', col(0, 'j', 'json'))).toBe('{"a":1}');
    expect(sqlChartValue(null, col(0, 'n', 'integer'))).toBeNull();
    expect(
      sqlChartValue({ kind: 'truncated', prefix: '12', originalBytes: 9 }, col(0, 'n', 'integer'))
    ).toBeNull();
  });

  it('one document per row, by field name, and the chart offers each column by its name', () => {
    const result = resultOf(
      [col(0, 'region', 'text'), col(1, 'n', 'integer'), col(2, 'n', 'integer')],
      [
        ['north', '1', '2'],
        ['south', null, '3']
      ]
    );
    const docs = sqlChartDocuments(result);
    expect(docs).toEqual([
      { region: 'north', 'n (c1)': 1, 'n (c2)': 2 },
      { region: 'south', 'n (c1)': null, 'n (c2)': 3 }
    ]);
    // In the column order of the result.
    expect(chartFieldList(profileResult(docs)).map((f) => f.path)).toEqual([
      'region',
      'n (c1)',
      'n (c2)'
    ]);
  });

  it("declares each field's type by its column category, so the profile does not sniff it", () => {
    const result = resultOf(
      [
        col(0, 'code', 'text'),
        col(1, 'n', 'integer'),
        col(2, 'n', 'decimal'),
        col(3, 'ratio', 'float'),
        col(4, 'day', 'date'),
        col(5, 'at', 'timestamp'),
        col(6, 'ok', 'boolean'),
        col(7, 'took', 'interval'),
        col(8, 'doc', 'json')
      ],
      []
    );
    expect(sqlChartColumnTypes(result)).toEqual({
      code: 'string',
      'n (c1)': 'number',
      'n (c2)': 'number',
      ratio: 'number',
      day: 'date',
      at: 'date',
      ok: 'boolean',
      took: 'string',
      doc: 'string'
    });
  });
});

describe('the rounding note', () => {
  const result = resultOf(
    [col(0, 'region', 'text'), col(1, 'total', 'decimal'), col(2, 'big', 'integer')],
    [
      ['north', '12.50', '9007199254740993'],
      ['south', '1.25', '1']
    ]
  );

  it("a SQL result's chart names the column and its numeric values", () => {
    const docs = sqlChartDocuments(result);
    // The documents a draft's chart reads are marked as SQL (`providerQuery.chart.ts`).
    markSqlChartDocuments(docs);
    expect(
      chartRoundingNote(docs, {
        chartType: 'bar',
        xAxisField: 'region',
        yAxisField: 'total',
        aggregation: 'sum'
      })
    ).toBe(
      'The chart rounds "total": it holds numeric values, which a chart draws as approximate numbers. The table, copy and export keep the exact values.'
    );
    expect(
      chartRoundingNote(docs, {
        chartType: 'scatter',
        xAxisField: 'big',
        yAxisField: 'total',
        aggregation: 'none'
      })
    ).toBe(
      'The chart rounds "big", "total": they hold 64-bit integers beyond 2^53 and numeric values, which a chart draws as approximate numbers. The table, copy and export keep the exact values.'
    );
    expect(
      chartRoundingNote(docs, { chartType: 'bar', xAxisField: 'region', aggregation: 'count' })
    ).toBeNull();
  });

  it("the same documents unmarked get MongoDB's sentence", () => {
    expect(
      chartRoundingNote(sqlChartDocuments(result), {
        chartType: 'bar',
        xAxisField: 'region',
        yAxisField: 'total',
        aggregation: 'sum'
      })
    ).toContain('Decimal128 values');
  });
});

describe('a bytes cell in a chart', () => {
  it('is its own category, never NULL', () => {
    const text = { id: 'c0', ordinal: 0, name: 's', category: 'text' } as SqlColumn;
    expect(sqlChartValue({ kind: 'bytes', hex: 'ff41', originalBytes: 2 }, text)).toBe('\\xff41');
    expect(sqlChartValue(null, text)).toBeNull();
  });
});
