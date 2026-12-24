import { describe, expect, it } from 'bun:test';
import { SQL_MAX_COLUMNS, SQL_PAGE_OFFSET_MAX } from '@shared/providers/sql/sqlLimits';
import {
  columnSignature,
  isWriteResult,
  type SqlColumn,
  type SqlResult,
  type TabularPayload,
  tabularOf,
  WRITE_OUTCOME_UNKNOWN_TEXT
} from '@shared/providers/sql/sqlResult';
import {
  categoryOf,
  columnsOf,
  postgresqlResultSchema
} from '@sidecar/providers/postgresql/contract/postgresqlResult';
import { decodeSqlResult } from '@sidecar/providers/sql/run/sqlResultCodecs';
import {
  boundedNotices,
  cellOf,
  fitResultBudget,
  ResultMetadataLimitError,
  SQL_MAX_NOTICES,
  SQL_MESSAGE_BYTES,
  storedSqlResult,
  TabularCollector,
  utf8Prefix
} from '@sidecar/providers/sql/run/sqlResultSchema';

/** The PostgreSQL result contract: its envelope and value semantics, the pure parts. */

const field = (name: string, dataTypeID = 25, tableID = 0, columnID = 0) => ({
  name,
  dataTypeID,
  tableID,
  columnID
});

const TYPES = new Map([
  [25, { name: 'text', typcategory: 'S' }],
  [20, { name: 'int8', typcategory: 'N' }],
  [1700, { name: 'numeric', typcategory: 'N' }]
]);

function payload(
  rows: (string | null)[][],
  columns = columnsOf([field('a')], TYPES)
): TabularPayload {
  const collector = new TabularCollector(columns, { rowLimit: 1000, reservedBytes: 0 });
  for (const row of rows) collector.accept(row);
  return collector.payload();
}

/** A one-row payload whose value passed the value bound. */
function cutPayload(): TabularPayload {
  const collector = new TabularCollector(columnsOf([field('a')], TYPES), {
    rowLimit: 10,
    reservedBytes: 0,
    valueBytes: 3
  });
  collector.accept(['abcdef']);
  return collector.payload();
}

function result(patch: Partial<SqlResult> = {}): SqlResult {
  return {
    version: 1,
    providerId: 'postgresql',
    operationId: 'op-1',
    requestDigest: 'digest',
    status: 'success',
    executedAt: '2026-10-21T00:00:00.000Z',
    executionTimeMs: 3,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    command: 'SELECT',
    payload: payload([['x']]),
    ...patch
  };
}

describe('values', () => {
  it('a value is its exact text; NULL, empty text and the text null stay apart', () => {
    for (const value of ['9223372036854775807', '1234567890.123456789012345', 'NaN', '', 'null']) {
      expect(cellOf(value)).toBe(value);
    }
    expect(cellOf(null)).toBeNull();
  });

  it('a value over the bound keeps a UTF-8 prefix at a character boundary, and its size', () => {
    // "é" is two bytes: a cut at 5 bytes would split the third one, so the prefix holds two.
    expect(cellOf('ééé', 5)).toEqual({ kind: 'truncated', prefix: 'éé', originalBytes: 6 });
    // A four-byte emoji at the cut is left out whole.
    expect(cellOf('ab😀cd', 4)).toEqual({ kind: 'truncated', prefix: 'ab', originalBytes: 8 });
    expect(cellOf('abcd', 4)).toBe('abcd');
    // Two three-byte characters in two UTF-16 units: the short-text check counts 3 bytes a unit.
    expect(cellOf('€€', 5)).toEqual({ kind: 'truncated', prefix: '€', originalBytes: 6 });
  });

  it('the cut prefix is valid UTF-8 at every cut of a mixed text', () => {
    const text = 'aé😀€z'.repeat(3);
    const bytes = Buffer.byteLength(text, 'utf8');
    for (let max = 0; max < bytes; max++) {
      const prefix = utf8Prefix(text, max);
      expect(prefix.cut).toBe(true);
      expect(Buffer.byteLength(prefix.text, 'utf8')).toBeLessThanOrEqual(max);
      expect(text.startsWith(prefix.text)).toBe(true);
      // The next character would pass the bound: the cut is as late as it can be.
      const next = text.slice(prefix.text.length, prefix.text.length + 2);
      const char = String.fromCodePoint(next.codePointAt(0)!);
      expect(Buffer.byteLength(prefix.text + char, 'utf8')).toBeGreaterThan(max);
    }
  });

  it('a JSON cell is raw text, so a database object cannot pose as the marker', () => {
    const text = '{"kind":"truncated","prefix":"x","originalBytes":9}';
    expect(cellOf(text)).toBe(text);
  });
});

describe('columns', () => {
  it('ordinal IDs keep two columns of one name apart; a source needs a table and a column', () => {
    const columns = columnsOf(
      [field('id', 20, 16384, 1), field('id', 20), field('n', 1700)],
      TYPES
    );
    expect(columns).toEqual([
      {
        id: 'c0',
        ordinal: 0,
        name: 'id',
        typeOid: 20,
        typeName: 'int8',
        format: 'postgres-text',
        category: 'integer',
        source: { relationOid: '16384', attributeNumber: 1 }
      },
      {
        id: 'c1',
        ordinal: 1,
        name: 'id',
        typeOid: 20,
        typeName: 'int8',
        format: 'postgres-text',
        category: 'integer'
      },
      {
        id: 'c2',
        ordinal: 2,
        name: 'n',
        typeOid: 1700,
        typeName: 'numeric',
        format: 'postgres-text',
        category: 'decimal'
      }
    ]);
  });

  it('a computed value of a table query has no source', () => {
    const [column] = columnsOf([field('total', 20, 16384, 0)], TYPES);
    expect(column).not.toHaveProperty('source');
  });

  it('a system column has no source', () => {
    const [column] = columnsOf([field('ctid', 27, 16384, -1)], TYPES);
    expect(column).not.toHaveProperty('source');
  });

  it('an unknown type falls back to its OID and keeps its value', () => {
    const [column] = columnsOf([field('x', 987654)], TYPES);
    expect([column!.typeName, column!.category]).toEqual(['987654', 'other']);
  });

  it('more than SQL_MAX_COLUMNS columns is RESULT_METADATA_LIMIT', () => {
    const fields = Array.from({ length: SQL_MAX_COLUMNS + 1 }, (_, i) => field(`c${i}`));
    expect(() => columnsOf(fields, TYPES)).toThrow(ResultMetadataLimitError);
    expect(columnsOf(fields.slice(1), TYPES)).toHaveLength(SQL_MAX_COLUMNS);
  });

  it('the category of each kind of type', () => {
    const rows: [number, string | undefined, string][] = [
      [16, 'B', 'boolean'],
      [21, 'N', 'integer'],
      [23, 'N', 'integer'],
      [20, 'N', 'integer'],
      [1700, 'N', 'decimal'],
      [700, 'N', 'float'],
      [701, 'N', 'float'],
      [1082, 'D', 'date'],
      [1083, 'D', 'time'],
      [1266, 'D', 'time'],
      [1114, 'D', 'timestamp'],
      [1184, 'D', 'timestamp'],
      [1186, 'T', 'interval'],
      [114, 'U', 'json'],
      [3802, 'U', 'json'],
      [17, 'U', 'binary'],
      [25, 'S', 'text'],
      [1043, 'S', 'text'],
      [1042, 'S', 'text'],
      [18, 'Z', 'text'],
      [19, 'S', 'text'],
      // The vector types are in category A, but their text is `1 2 3`.
      [22, 'A', 'other'],
      [30, 'A', 'other'],
      [1007, 'A', 'array'],
      [50000, 'S', 'text'],
      [50001, 'E', 'other'],
      [50002, undefined, 'other']
    ];
    expect(
      rows.map(([oid, typcategory]) => [oid, typcategory, categoryOf(oid, typcategory)])
    ).toEqual(rows);
  });

  it('the column signature changes with a name, a type or a source, not with an ID', () => {
    const base = columnsOf([field('id', 20, 16384, 1)], TYPES);
    const same: SqlColumn[] = [{ ...base[0]!, typeName: 'bigint' }];
    expect(columnSignature(same)).toBe(columnSignature(base));
    for (const changed of [
      columnsOf([field('ID', 20, 16384, 1)], TYPES),
      columnsOf([field('id', 1700, 16384, 1)], TYPES),
      columnsOf([field('id', 20, 16385, 1)], TYPES),
      columnsOf([field('id', 20, 16384, 2)], TYPES),
      columnsOf([field('id', 20)], TYPES)
    ]) {
      expect(columnSignature(changed)).not.toBe(columnSignature(base));
    }
  });
});

describe('the collector', () => {
  const columns = columnsOf([field('n')], TYPES);
  const rows = (count: number) => Array.from({ length: count }, (_, i) => [String(i)]);

  it('1 000 rows of a cap of 1 000 are complete; the look-ahead row proves a cap', () => {
    const complete = new TabularCollector(columns, { rowLimit: 1000, reservedBytes: 0 });
    for (const row of rows(1000)) expect(complete.accept(row)).toBe(true);
    expect(complete.wanted).toBe(1);
    expect(complete.payload().completeness).toEqual({
      rowsComplete: true,
      valuesComplete: true,
      reason: 'complete',
      continuation: null,
      rerunRequired: false
    });
    const capped = new TabularCollector(columns, { rowLimit: 1000, reservedBytes: 0 });
    for (const row of rows(1000)) capped.accept(row);
    expect(capped.accept(['1000'])).toBe(false);
    expect(capped.wanted).toBe(0);
    const p = capped.payload();
    // The look-ahead row is not in the result.
    expect(p.rows).toHaveLength(1000);
    expect(p.rows.at(-1)).toEqual(['999']);
    expect(p.completeness).toMatchObject({
      rowsComplete: false,
      reason: 'row-limit',
      rerunRequired: true
    });
    expect(capped.accept(['1001'])).toBe(false);
  });

  it('wanted is the rest of the cap and one look-ahead row', () => {
    const collector = new TabularCollector(columns, { rowLimit: 3, reservedBytes: 0 });
    expect(collector.wanted).toBe(4);
    collector.accept(['a']);
    expect(collector.wanted).toBe(3);
  });

  it('a row that would pass the byte budget is left out, and the read stops', () => {
    // Each row `["0"]` is 5 bytes, and a comma between rows is 1 more.
    const collector = new TabularCollector(columns, {
      rowLimit: 1000,
      reservedBytes: 10,
      payloadBytes: 10 + 5 + 6
    });
    expect(collector.accept(['0'])).toBe(true);
    expect(collector.accept(['1'])).toBe(true);
    expect(collector.accept(['2'])).toBe(false);
    expect(collector.accept(['3'])).toBe(false);
    const p = collector.payload();
    expect(p.rows).toEqual([['0'], ['1']]);
    expect(p.completeness).toMatchObject({ rowsComplete: false, reason: 'byte-limit' });
  });

  it('the comma between rows counts against the budget', () => {
    // Two rows `["0"]` and `["1"]` are 5 + 1 + 5 bytes: a budget of 10 holds only the first.
    const collector = new TabularCollector(columns, {
      rowLimit: 1000,
      reservedBytes: 0,
      payloadBytes: 10
    });
    expect(collector.accept(['0'])).toBe(true);
    expect(collector.accept(['1'])).toBe(false);
  });

  it('one row larger than the whole budget is left out, so the result has no row', () => {
    const collector = new TabularCollector(columns, {
      rowLimit: 10,
      reservedBytes: 0,
      payloadBytes: 4
    });
    expect(collector.accept(['0'])).toBe(false);
    expect(collector.payload()).toMatchObject({ rows: [], completeness: { reason: 'byte-limit' } });
  });

  it('a value over the bound counts as its marker against the budget', () => {
    // The raw value is 1 000 bytes and the budget 100: only its cut marker fits.
    const collector = new TabularCollector(columns, {
      rowLimit: 10,
      reservedBytes: 0,
      payloadBytes: 100,
      valueBytes: 10
    });
    expect(collector.accept(['x'.repeat(1000)])).toBe(true);
    expect(collector.payload().rows).toEqual([
      [{ kind: 'truncated', prefix: 'x'.repeat(10), originalBytes: 1000 }]
    ]);
  });

  it('a cut value makes the values incomplete; a byte limit comes before a value limit', () => {
    const cut = new TabularCollector(columns, { rowLimit: 10, reservedBytes: 0, valueBytes: 2 });
    cut.accept(['abc']);
    expect(cut.payload().rows).toEqual([[{ kind: 'truncated', prefix: 'ab', originalBytes: 3 }]]);
    expect(cut.payload().completeness).toEqual({
      rowsComplete: true,
      valuesComplete: false,
      reason: 'value-limit',
      continuation: null,
      rerunRequired: true
    });
    const both = new TabularCollector(columns, {
      rowLimit: 10,
      reservedBytes: 0,
      valueBytes: 2,
      payloadBytes: 60
    });
    both.accept(['abc']);
    for (let i = 0; i < 10 && both.accept(['x'.repeat(40)]); i++);
    expect(both.payload().completeness).toMatchObject({
      valuesComplete: false,
      reason: 'byte-limit'
    });
  });

  it('zero rows keep the columns', () => {
    const p = payload([], columnsOf([field('id', 20), field('id', 20)], TYPES));
    expect(p.columns.map((c) => [c.id, c.name])).toEqual([
      ['c0', 'id'],
      ['c1', 'id']
    ]);
    expect(p.rows).toEqual([]);
    expect(p.completeness.reason).toBe('complete');
  });
});

describe('the result budget', () => {
  const bytesOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

  it('a result within the budget is the same object', () => {
    const r = result();
    expect(fitResultBudget(r)).toBe(r);
  });

  it('trailing rows go until the whole envelope fits, and the reason is byte-limit', () => {
    const r = result({ payload: payload(Array.from({ length: 50 }, (_, i) => [`row-${i}-é`])) });
    const budget = bytesOf(r) - 30;
    const fitted = fitResultBudget(r, budget);
    expect(bytesOf(fitted)).toBeLessThanOrEqual(budget);
    const rows = tabularOf(fitted)!.rows;
    expect(rows.length).toBeLessThan(50);
    expect(rows).toEqual(tabularOf(r)!.rows.slice(0, rows.length));
    // One more row would not fit: the fit keeps as many rows as it can.
    const oneMore = {
      ...fitted,
      payload: { ...tabularOf(fitted)!, rows: tabularOf(r)!.rows.slice(0, rows.length + 1) }
    };
    expect(bytesOf(oneMore)).toBeGreaterThan(budget);
    expect(tabularOf(fitted)!.completeness).toEqual({
      rowsComplete: false,
      valuesComplete: true,
      reason: 'byte-limit',
      continuation: null,
      rerunRequired: true
    });
    expect(postgresqlResultSchema.safeParse(fitted).success).toBe(true);
  });

  it('the fit keeps the first rows only, never a later small row after a large one', () => {
    const r = result({ payload: payload([['a'], ['x'.repeat(100)], ['b']]) });
    const fitted = fitResultBudget(r, bytesOf(r) - 50);
    expect(tabularOf(fitted)!.rows).toEqual([['a']]);
  });

  it('the fitted envelope is within the budget at every budget', () => {
    for (const cut of [false, true]) {
      const columns = columnsOf([field('a')], TYPES);
      const collector = new TabularCollector(columns, {
        rowLimit: 100,
        reservedBytes: 0,
        valueBytes: cut ? 3 : undefined
      });
      for (let i = 0; i < 40; i++) collector.accept([`value-${i}`]);
      const r = result({ payload: collector.payload() });
      const size = bytesOf(r);
      for (let budget = size - 80; budget <= size; budget++) {
        const fitted = fitResultBudget(r, budget);
        expect({ budget, size: bytesOf(fitted) <= budget }).toEqual({ budget, size: true });
        expect(postgresqlResultSchema.safeParse(fitted).success).toBe(true);
      }
    }
  });

  it('metadata alone over the budget is RESULT_METADATA_LIMIT', () => {
    const r = result({ payload: payload([]) });
    expect(() => fitResultBudget(r, bytesOf(r) - 1)).toThrow(ResultMetadataLimitError);
    expect(fitResultBudget(r, bytesOf(r))).toBe(r);
  });

  it('a value cut in a kept row stays a value limit flag after a fit', () => {
    const columns = columnsOf([field('a')], TYPES);
    const collector = new TabularCollector(columns, {
      rowLimit: 10,
      reservedBytes: 0,
      valueBytes: 3
    });
    collector.accept(['abcdef']);
    collector.accept(['x'.repeat(2)]);
    collector.accept(['y'.repeat(2)]);
    const r = result({ payload: collector.payload() });
    const fitted = fitResultBudget(r, bytesOf(r) - 4);
    expect(tabularOf(fitted)!.completeness).toMatchObject({
      valuesComplete: false,
      reason: 'byte-limit'
    });
  });
});

describe('notices', () => {
  it('keeps 100 notices of at most 4 KiB each, and says when it cut', () => {
    const many = Array.from({ length: SQL_MAX_NOTICES + 1 }, (_, i) => ({
      severity: 'NOTICE',
      message: `n${i}`
    }));
    expect(boundedNotices(many).notices).toHaveLength(SQL_MAX_NOTICES);
    expect(boundedNotices(many).truncated).toBe(true);
    const long = boundedNotices([{ severity: 'NOTICE', message: 'é'.repeat(SQL_MESSAGE_BYTES) }]);
    expect(Buffer.byteLength(long.notices[0]!.message, 'utf8')).toBe(SQL_MESSAGE_BYTES);
    expect(long.truncated).toBe(true);
    expect(boundedNotices([{ severity: 'WARNING', code: '01000', message: 'ok' }])).toEqual({
      notices: [{ severity: 'WARNING', code: '01000', message: 'ok' }],
      truncated: false
    });
  });
});

describe('the schema and the decoder', () => {
  const refused = (r: unknown) => postgresqlResultSchema.safeParse(r).success === false;

  it('a window past the first row keeps its rowOffset; absent means 0, and the bound holds', () => {
    expect(refused(result())).toBe(false);
    expect(refused(result({ rowOffset: 0 }))).toBe(false);
    expect(decodeSqlResult(result({ rowOffset: 20_000 }))).toMatchObject({ rowOffset: 20_000 });
    expect(refused(result({ rowOffset: SQL_PAGE_OFFSET_MAX }))).toBe(false);
    expect(refused(result({ rowOffset: SQL_PAGE_OFFSET_MAX + 1 }))).toBe(true);
    expect(refused(result({ rowOffset: -1 }))).toBe(true);
    expect(refused(result({ rowOffset: 1.5 }))).toBe(true);
  });

  it('a withheld copy has no rows and no notices (storedSqlResult)', () => {
    const full = result();
    const stored = storedSqlResult(full, false);
    expect(refused(stored)).toBe(false);
    expect(stored).toMatchObject({ rowsWithheld: true, payload: { rows: [] } });
    expect(tabularOf(stored)?.columns).toEqual(tabularOf(full)?.columns);
    expect(refused({ ...stored, payload: full.payload })).toBe(true);
    expect(refused({ ...stored, notices: [{ severity: 'NOTICE', message: 'n' }] })).toBe(true);
    // Stored with its rows, the copy is the result as it is.
    expect(storedSqlResult(full, true)).toEqual(full);
  });

  it('a withheld copy of a cut value reads back; a full result needs its cut value', () => {
    const cut = result({ payload: cutPayload() });
    expect(refused(cut)).toBe(false);
    const stored = storedSqlResult(cut, false);
    expect(refused(stored)).toBe(false);
    expect(decodeSqlResult(stored)).toMatchObject({ rowsWithheld: true });
    // With its rows kept, a result that says a value is cut must hold one.
    expect(refused({ ...stored, rowsWithheld: undefined })).toBe(true);
  });

  it('accepts each status with what it needs', () => {
    expect(refused(result())).toBe(false);
    expect(
      refused(
        result({
          status: 'error',
          payload: undefined,
          error: {
            code: 'QUERY_SYNTAX',
            message: 'syntax error',
            retryable: false,
            sqlState: '42601',
            position: 3
          }
        })
      )
    ).toBe(false);
    expect(
      refused(
        result({
          status: 'cancelled',
          payload: undefined,
          cancellation: { reason: 'user', confirmation: 'server-confirmed' }
        })
      )
    ).toBe(false);
  });

  it('refuses a status without what it needs or with what it may not hold', () => {
    const error = { code: 'X', message: 'm', retryable: false };
    const cancellation = { reason: 'user', confirmation: 'not-dispatched' };
    expect(refused(result({ payload: undefined }))).toBe(true);
    expect(refused(result({ error }))).toBe(true);
    expect(refused(result({ cancellation }))).toBe(true);
    expect(refused(result({ status: 'error' }))).toBe(true);
    expect(refused(result({ status: 'error', payload: undefined }))).toBe(true);
    // An error with its error but with rows: no provisional rows of a failed read.
    expect(refused(result({ status: 'error', error }))).toBe(true);
    expect(refused(result({ status: 'cancelled', cancellation }))).toBe(true);
    expect(refused(result({ status: 'cancelled', payload: undefined }))).toBe(true);
    // A read holds no write field.
    expect(refused({ ...result(), writeOutcome: 'committed' })).toBe(true);
    expect(refused({ ...result(), statementClass: 'dml' })).toBe(true);
  });

  it('refuses columns out of order, a short row, and flags that do not match', () => {
    const good = tabularOf(result())!;
    const withPayload = (p: unknown) => result({ payload: p as TabularPayload });
    expect(refused(withPayload({ ...good, columns: [{ ...good.columns[0]!, id: 'c1' }] }))).toBe(
      true
    );
    expect(refused(withPayload({ ...good, rows: [[]] }))).toBe(true);
    const completeness = good.completeness;
    for (const patch of [
      { reason: 'row-limit' },
      { rowsComplete: false },
      { rowsComplete: false, reason: 'value-limit', rerunRequired: true },
      { valuesComplete: false, rerunRequired: true },
      { rerunRequired: true }
    ]) {
      expect(refused(withPayload({ ...good, completeness: { ...completeness, ...patch } }))).toBe(
        true
      );
    }
    const cutRow = { ...good, rows: [[{ kind: 'truncated', prefix: 'x', originalBytes: 2 }]] };
    expect(refused(withPayload(cutRow))).toBe(true);
    expect(
      refused(
        withPayload({
          ...cutRow,
          completeness: {
            ...completeness,
            valuesComplete: false,
            reason: 'value-limit',
            rerunRequired: true
          }
        })
      )
    ).toBe(false);
  });

  it('refuses the bounds the schema holds', () => {
    const cut = (prefix: string, originalBytes: number) => ({
      ...result().payload!,
      rows: [[{ kind: 'truncated', prefix, originalBytes }]],
      completeness: {
        rowsComplete: true,
        valuesComplete: false,
        reason: 'value-limit',
        continuation: null,
        rerunRequired: true
      }
    });
    const withPayload = (p: unknown) => result({ payload: p as TabularPayload });
    expect(refused(withPayload(cut('ab', 3)))).toBe(false);
    expect(refused(withPayload(cut('abc', 3)))).toBe(true);
    expect(refused(withPayload(cut('x'.repeat(1024 * 1024 + 1), 2 * 1024 * 1024)))).toBe(true);
    expect(refused(result({ resultLimit: 0 }))).toBe(true);
    expect(refused(result({ resultLimit: 10_001 }))).toBe(true);
    expect(refused(result({ resultLimit: 1, payload: payload([['a'], ['b']]) }))).toBe(true);
    expect(refused(result({ executedAt: 'yesterday' }))).toBe(true);
    expect(refused(result({ command: '' }))).toBe(true);
    expect(refused(result({ notices: [{ severity: 'NOTICE', message: 'x'.repeat(4097) }] }))).toBe(
      true
    );
    const good = tabularOf(result())!;
    const sourced = {
      ...good,
      columns: [{ ...good.columns[0]!, source: { relationOid: '16384', attributeNumber: 0 } }]
    };
    expect(refused(withPayload(sourced))).toBe(true);
    expect(
      refused(
        withPayload({
          ...good,
          completeness: {
            ...good.completeness,
            valuesComplete: false,
            reason: 'value-limit',
            rerunRequired: true
          }
        })
      )
    ).toBe(true);
    const error = { code: 'X', message: 'm', retryable: false };
    const cancellation = { reason: 'user', confirmation: 'not-dispatched' };
    expect(refused(result({ status: 'error', payload: undefined, error, cancellation }))).toBe(
      true
    );
    expect(refused(result({ status: 'cancelled', payload: undefined, error, cancellation }))).toBe(
      true
    );
  });

  it('a stored value that is not an object reads as invalid', () => {
    for (const stored of ['text', 7, [], {}]) {
      expect(decodeSqlResult(stored)).toEqual({ unavailable: 'invalid' });
    }
  });

  it('decodes a stored result; another version or shape is unavailable, and no row is none', () => {
    const r = result();
    expect(decodeSqlResult(JSON.parse(JSON.stringify(r)))).toEqual(r);
    expect(decodeSqlResult({ ...r, version: 2 })).toEqual({ unavailable: 'version' });
    expect(decodeSqlResult({ ...r, status: 'unknown' })).toEqual({ unavailable: 'invalid' });
    expect(decodeSqlResult(undefined)).toBeUndefined();
    expect(decodeSqlResult(null)).toBeUndefined();
  });
});

describe('a write result', () => {
  const valid = (r: unknown) => postgresqlResultSchema.safeParse(r).success;
  const command = { kind: 'command', command: 'UPDATE', affectedRows: '50000' } as const;
  const committed = (patch: Partial<SqlResult> = {}): SqlResult =>
    result({
      statementClass: 'dml',
      command: 'UPDATE',
      payload: command,
      affectedRows: '50000',
      writeOutcome: 'committed',
      commitAcknowledgedAt: '2026-10-22T00:00:00.000Z',
      ...patch
    });
  const unknownOutcome = (patch: Partial<SqlResult> = {}): SqlResult => {
    const { payload: _payload, affectedRows: _rows, ...rest } = committed();
    const { commitAcknowledgedAt: _at, ...base } = rest;
    return {
      ...base,
      status: 'unknown',
      writeOutcome: 'unknown',
      error: {
        code: 'WRITE_OUTCOME_UNKNOWN',
        message:
          'The commit was not confirmed, so the write may be saved. Check the database before you run it again.',
        retryable: false
      },
      ...patch
    };
  };

  it('a committed command has its command, its count and the outcome committed', () => {
    expect(valid(committed())).toBe(true);
    expect(
      valid(committed({ affectedRows: null, payload: { ...command, affectedRows: null } }))
    ).toBe(true);
    expect(valid(committed({ writeOutcome: 'rolled-back' }))).toBe(false);
    expect(valid({ ...committed(), writeOutcome: undefined })).toBe(false);
    expect(valid(committed({ affectedRows: '-1' }))).toBe(false);
    expect(valid(committed({ payload: { ...command, affectedRows: '1e3' } }))).toBe(false);
  });

  it('RETURNING rows are a table that never asks for a rerun, though it is limited', () => {
    const rows = payload([['1'], ['2']]);
    const limited: TabularPayload = {
      ...rows,
      completeness: { ...rows.completeness, rowsComplete: false, reason: 'row-limit' }
    };
    expect(valid(committed({ payload: limited }))).toBe(true);
    expect(
      valid(
        committed({
          payload: { ...limited, completeness: { ...limited.completeness, rerunRequired: true } }
        })
      )
    ).toBe(false);
    // A read that is not complete still asks for one.
    expect(valid(result({ payload: limited }))).toBe(false);
  });

  it('an unknown outcome has WRITE_OUTCOME_UNKNOWN, not retryable, and no payload', () => {
    expect(valid(unknownOutcome())).toBe(true);
    expect(valid(unknownOutcome({ payload: command }))).toBe(false);
    expect(
      valid(
        unknownOutcome({ error: { code: 'WRITE_OUTCOME_UNKNOWN', message: 'x', retryable: true } })
      )
    ).toBe(false);
    expect(
      valid(unknownOutcome({ error: { code: 'CONNECTION_LOST', message: 'x', retryable: false } }))
    ).toBe(false);
    expect(valid(unknownOutcome({ writeOutcome: 'committed' }))).toBe(false);
  });

  it('a failed or stopped write was not sent or rolled back; only a committed one has a commit time', () => {
    const {
      payload: _payload,
      commitAcknowledgedAt: _at,
      affectedRows: _rows,
      ...base
    } = committed();
    const failed = {
      ...base,
      status: 'error',
      error: { code: 'DATABASE_ERROR', message: 'violates', retryable: false, sqlState: '23503' }
    };
    expect(valid({ ...failed, writeOutcome: 'rolled-back' })).toBe(true);
    expect(valid({ ...failed, writeOutcome: 'not-dispatched' })).toBe(true);
    expect(valid({ ...failed, writeOutcome: 'committed' })).toBe(false);
    expect(
      valid({
        ...failed,
        writeOutcome: 'rolled-back',
        commitAcknowledgedAt: '2026-10-22T00:00:00.000Z'
      })
    ).toBe(false);
    const stopped = {
      ...base,
      status: 'cancelled',
      cancellation: { reason: 'user', confirmation: 'server-confirmed' }
    };
    expect(valid({ ...stopped, writeOutcome: 'rolled-back' })).toBe(true);
    expect(valid({ ...stopped, writeOutcome: 'unknown' })).toBe(false);
  });

  it('the counts follow the outcome', () => {
    const rolledBack = {
      ...unknownOutcome(),
      status: 'error',
      writeOutcome: 'rolled-back',
      error: { code: 'DATABASE_ERROR', message: 'x', retryable: false }
    } as SqlResult;
    expect(valid(rolledBack)).toBe(true);
    // A write that did not commit changed no row; an unknown one has no count to trust.
    expect(valid({ ...rolledBack, affectedRows: '50' })).toBe(false);
    expect(valid(unknownOutcome({ affectedRows: '50' }))).toBe(false);
    expect(valid(unknownOutcome({ countUnavailable: true }))).toBe(false);
    // A count that is unavailable is null, and a committed write names its command and count.
    expect(valid(committed({ countUnavailable: true }))).toBe(false);
    expect(
      valid(
        committed({
          command: 'SELECT',
          affectedRows: null,
          countUnavailable: true,
          payload: payload([['2']])
        })
      )
    ).toBe(true);
    const { affectedRows: _rows, ...noCount } = committed();
    expect(valid(noCount)).toBe(false);
    const { command: _command, ...noCommand } = committed();
    expect(valid(noCommand)).toBe(false);
    // The command payload repeats the top-level command and count.
    expect(valid(committed({ affectedRows: '7' }))).toBe(false);
    expect(valid(committed({ command: 'DELETE' }))).toBe(false);
    // Only an unknown outcome has WRITE_OUTCOME_UNKNOWN.
    expect(
      valid({
        ...rolledBack,
        error: { code: 'WRITE_OUTCOME_UNKNOWN', message: 'x', retryable: false }
      })
    ).toBe(false);
  });

  it('the status rules no other case pins', () => {
    const { payload: _payload, ...readBase } = result();
    expect(
      valid({
        ...readBase,
        status: 'unknown',
        error: { code: 'WRITE_OUTCOME_UNKNOWN', message: 'x', retryable: false }
      })
    ).toBe(false);
    expect(valid(result({ commitAcknowledgedAt: '2026-10-22T00:00:00.000Z' }))).toBe(false);
    expect(
      valid(unknownOutcome({ cancellation: { reason: 'user', confirmation: 'not-dispatched' } }))
    ).toBe(false);
    expect(
      valid({
        ...unknownOutcome(),
        status: 'error',
        error: { code: 'DATABASE_ERROR', message: 'x', retryable: false }
      })
    ).toBe(false);
  });

  it('a read has no write field and no command payload', () => {
    expect(valid(result({ writeOutcome: 'committed' }))).toBe(false);
    expect(valid(result({ affectedRows: '1' }))).toBe(false);
    expect(valid(result({ countUnavailable: true }))).toBe(false);
    expect(valid(result({ payload: command }))).toBe(false);
  });

  it('the stored copy keeps a command; withheld RETURNING rows go; both read back', () => {
    expect(decodeSqlResult(storedSqlResult(committed(), false))).toMatchObject({
      payload: command,
      writeOutcome: 'committed',
      affectedRows: '50000'
    });
    const returning = committed({ payload: payload([['secret']]) });
    const withheld = storedSqlResult(returning, false);
    expect(tabularOf(withheld)?.rows).toEqual([]);
    expect(decodeSqlResult(withheld)).toMatchObject({
      rowsWithheld: true,
      writeOutcome: 'committed'
    });
    // An unknown outcome keeps its own words on disk, never "The query failed".
    expect(decodeSqlResult(storedSqlResult(unknownOutcome(), false))).toMatchObject({
      status: 'unknown',
      error: {
        code: 'WRITE_OUTCOME_UNKNOWN',
        message: WRITE_OUTCOME_UNKNOWN_TEXT,
        retryable: false
      }
    });
    // A RETURNING result with a cut value reads back with its rows withheld.
    const cut = cutPayload();
    const writeCut = { ...cut, completeness: { ...cut.completeness, rerunRequired: false } };
    expect(decodeSqlResult(storedSqlResult(committed({ payload: writeCut }), false))).toMatchObject(
      { rowsWithheld: true, writeOutcome: 'committed' }
    );
  });

  it('a command has no table; a write is told by its class', () => {
    expect(tabularOf(committed())).toBeUndefined();
    expect(tabularOf(result())).toEqual(payload([['x']]));
    expect(tabularOf(null)).toBeUndefined();
    expect(isWriteResult(committed())).toBe(true);
    expect(isWriteResult(result())).toBe(false);
  });
});
