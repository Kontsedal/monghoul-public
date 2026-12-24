import { rawText } from '@renderer/features/sqlQuery/grid/providerGrid';
import {
  partHasBytes,
  partHasCut,
  partHasNull,
  partJson,
  partTsv
} from '@renderer/features/sqlQuery/menus/providerResult.copy';
import { columnLookOf, sqlColumnLookOf } from '@renderer/workspace/providers/sql/sqlClientAdapters';
import { neutralColumnLook, PLAIN_LOOK } from '@renderer/workspace/providers/sql/sqlColumnLook';
import { sqlChartDocuments } from '@shared/providers/sql/sqlChart';
import {
  asTabular,
  type SqlCell,
  type SqlColumn,
  type SqlResult,
  type TabularPayload
} from '@shared/providers/sql/sqlResult';
import {
  sqlResultBytesCount,
  sqlResultDelimited,
  sqlResultHasCut,
  sqlResultJson
} from '@shared/providers/sql/sqlResultExport';
import { describe, expect, it } from 'vitest';

/**
 * A table that no SQL result holds: a payload with no engine, no type OID and no type name, such
 * as a Redis key's value. Its copies, exports, chart documents and raw text are the exact text,
 * and the same text a SQL result of the same rows gives; its columns take the neutral look.
 */

const col = (ordinal: number, name: string, category: SqlColumn['category']): SqlColumn => ({
  id: `c${ordinal}`,
  ordinal,
  name,
  typeName: '',
  category,
  format: ''
});

const ROWS: SqlCell[][] = [
  ['field:1', '18446744073709551617', 'true', null],
  ['tab\there', '0.10', 'false', { kind: 'bytes', hex: '00ff', originalBytes: 2 }],
  [{ kind: 'truncated', prefix: 'long', originalBytes: 9000 }, '-1', null, '']
];

const PAYLOAD: TabularPayload = {
  kind: 'tabular',
  columns: [
    col(0, 'field', 'text'),
    col(1, 'n', 'integer'),
    col(2, 'b', 'boolean'),
    col(3, 'v', 'binary')
  ],
  rows: ROWS,
  completeness: {
    rowsComplete: true,
    valuesComplete: false,
    reason: 'complete',
    continuation: null,
    rerunRequired: false
  }
};

/** The same rows as a SQL result's, to show the payload gives the same text. */
const RESULT = {
  providerId: 'postgresql',
  operationId: 'op',
  payload: PAYLOAD
} as unknown as SqlResult;
const ALL = { rows: [0, 1, 2] };

describe('a payload with no engine', () => {
  it('asTabular gives the payload itself, a result its rows, and nothing for nothing', () => {
    expect(asTabular(PAYLOAD)).toBe(PAYLOAD);
    expect(asTabular(RESULT)).toBe(PAYLOAD);
    expect(asTabular({ ...RESULT, payload: undefined } as unknown as SqlResult)).toBeUndefined();
    expect(asTabular(null)).toBeUndefined();
  });

  it('copies and exports the exact text, the same as a SQL result of the same rows', () => {
    const tsv = partTsv(PAYLOAD, ALL);
    // The big number keeps every digit, a tab in a value is quoted, NULL is empty.
    expect(tsv.split('\n')[1]).toBe('field:1\t18446744073709551617\ttrue\t');
    expect(tsv).toBe(partTsv(RESULT, ALL));
    expect(partJson(PAYLOAD, ALL)).toBe(partJson(RESULT, ALL));
    expect(sqlResultDelimited(PAYLOAD, ',')).toBe(sqlResultDelimited(RESULT, ','));
    expect(sqlResultJson(PAYLOAD)).toBe(sqlResultJson(RESULT));
    expect(rawText(PAYLOAD)).toBe(sqlResultJson(PAYLOAD));
    expect(JSON.parse(rawText(PAYLOAD)).rows[0][1]).toBe('18446744073709551617');
  });

  it('counts its bytes, its cut values and its nulls, and charts its rows', () => {
    expect(partHasBytes(PAYLOAD, ALL)).toBe(true);
    expect(partHasCut(PAYLOAD, ALL)).toBe(true);
    expect(partHasNull(PAYLOAD, ALL)).toBe(true);
    expect(sqlResultHasCut(PAYLOAD)).toBe(true);
    expect(sqlResultBytesCount(PAYLOAD)).toBe(sqlResultBytesCount(RESULT));
    expect(sqlChartDocuments(PAYLOAD)).toEqual(sqlChartDocuments(RESULT));
    expect(sqlChartDocuments(PAYLOAD)).toHaveLength(3);
  });

  it('takes the neutral look, kept one function an engine', () => {
    const [first] = PAYLOAD.columns;
    if (!first) throw new Error('no column');
    expect(neutralColumnLook(first)).toBe(PLAIN_LOOK);
    expect(columnLookOf(undefined)).toBe(neutralColumnLook);
    expect(columnLookOf('sqlite')).toBe(neutralColumnLook);
    expect(columnLookOf('postgresql')).toBe(columnLookOf('postgresql'));
    const big = { ...first, typeOid: 20, typeName: 'int8', category: 'integer' as const };
    expect(columnLookOf('postgresql')(big)).toEqual(sqlColumnLookOf('postgresql', big));
  });
});
