import {
  analysisMarkers,
  columnLabels,
  errorBadgeOf,
  errorTitleOf,
  isPreviousResult,
  noticesText,
  resultOutcome,
  scriptCountsText,
  scriptTabsOf,
  serverReadText,
  sourceOffsetOf,
  statusParts,
  stepRowsOf
} from '@renderer/features/sqlQuery/resultArea/providerQuery.result';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { describe, expect, it } from 'vitest';

/**
 * What a PostgreSQL draft's result area shows: the outcome of a stored result, the status line,
 * `Previous result`, the markers of an analysis and the place of an error.
 */

const read = (patch: Partial<SqlResult> = {}): SqlResult => ({
  version: 1,
  providerId: 'postgresql',
  operationId: 'op-1',
  requestDigest: 'd',
  status: 'success',
  executedAt: '2026-10-21T20:00:00.000Z',
  executionTimeMs: 7,
  connectionTimeMs: 1,
  resultLimit: 1000,
  statementClass: 'read',
  ...patch
});

const payload = (patch: { rows?: number; valuesComplete?: boolean } = {}) => ({
  kind: 'tabular' as const,
  columns: [
    {
      id: 'c0',
      ordinal: 0,
      name: 'n',
      typeOid: 1700,
      typeName: 'numeric',
      format: 'postgres-text' as const,
      category: 'decimal' as const
    }
  ],
  rows: Array.from({ length: patch.rows ?? 1 }, () => ['1']),
  completeness: {
    rowsComplete: true,
    valuesComplete: patch.valuesComplete ?? true,
    reason: (patch.valuesComplete === false ? 'value-limit' : 'complete') as 'complete',
    continuation: null,
    rerunRequired: false
  }
});

describe('the result area of a draft', () => {
  it('names each outcome of a stored result', () => {
    expect(resultOutcome(undefined)).toEqual({ kind: 'never' });
    expect(resultOutcome({ unavailable: 'version' })).toEqual({
      kind: 'unavailable',
      reason: 'version'
    });
    expect(resultOutcome(read()).kind).toBe('success');
    expect(resultOutcome(read({ rowsWithheld: true })).kind).toBe('notSaved');
    // An error the disk copy keeps is an error, with or without its rows.
    expect(
      resultOutcome(
        read({
          status: 'error',
          rowsWithheld: true,
          error: { code: 'DATABASE_ERROR', message: 'm', retryable: false }
        })
      ).kind
    ).toBe('error');
    expect(
      resultOutcome(
        read({ status: 'error', error: { code: 'QUERY_TIMEOUT', message: 'm', retryable: true } })
      ).kind
    ).toBe('timeout');
    expect(
      resultOutcome(
        read({
          status: 'error',
          error: { code: 'QUERY_INTERRUPTED', message: 'm', retryable: true }
        })
      ).kind
    ).toBe('interrupted');
    expect(resultOutcome(read({ status: 'error' }))).toMatchObject({
      kind: 'error',
      error: { code: 'QUERY_FAILED' }
    });
    expect(
      resultOutcome(read({ status: 'cancelled', cancellation: { reason: 'r', confirmation: 'c' } }))
        .kind
    ).toBe('cancelled');
  });

  it('a write with an unknown outcome is unknown, live or stored, never a success', () => {
    const unknown = read({
      statementClass: 'dml',
      status: 'unknown',
      command: 'UPDATE',
      writeOutcome: 'unknown',
      error: { code: 'WRITE_OUTCOME_UNKNOWN', message: 'Write outcome unknown.', retryable: false }
    });
    expect(resultOutcome(unknown)).toMatchObject({
      kind: 'unknown',
      error: { code: 'WRITE_OUTCOME_UNKNOWN' }
    });
    expect(resultOutcome({ ...unknown, rowsWithheld: true }).kind).toBe('unknown');
    // A result with no error still says the outcome is unknown.
    expect(resultOutcome({ ...unknown, error: undefined })).toMatchObject({
      kind: 'unknown',
      error: {
        code: 'WRITE_OUTCOME_UNKNOWN',
        message:
          'The commit was not confirmed, so the write may be saved. Check the database before you run it again.',
        retryable: false
      }
    });
  });

  it('the status line: one row, truncated values, a command with no rows', () => {
    expect(statusParts(read({ payload: payload() }))).toEqual(['Returned 1 row', '7 ms']);
    expect(statusParts(read({ payload: payload({ rows: 2, valuesComplete: false }) }))).toEqual([
      'Returned 2 rows',
      'Some values are truncated',
      '7 ms'
    ]);
    expect(statusParts(read({ command: 'SHOW' }))).toEqual(['SHOW', '7 ms']);
    expect(columnLabels(payload().columns)).toEqual(['n (numeric)']);
  });

  it('the notices line says when more were not kept', () => {
    expect(noticesText(read())).toBeNull();
    expect(
      noticesText(
        read({
          notices: [
            { severity: 'NOTICE', message: 'a' },
            { severity: 'NOTICE', message: 'b' }
          ],
          noticesTruncated: true
        })
      )
    ).toBe('2 notices (more not kept)');
  });

  it('Previous result: an older request or a pending edit; a result with no revision is current', () => {
    expect(isPreviousResult(read({ requestRevision: 3 }), 3, false)).toBe(false);
    expect(isPreviousResult(read({ requestRevision: 3 }), 4, false)).toBe(true);
    expect(isPreviousResult(read({ requestRevision: 3 }), 3, true)).toBe(true);
    expect(isPreviousResult(read(), 9, true)).toBe(false);
  });

  it('an error position maps into the source, and one inside the Explain prefix to the start', () => {
    expect(sourceOffsetOf(6, { sourceStartUtf16: 10, prefixUtf16: 0 })).toBe(16);
    expect(sourceOffsetOf(14, { sourceStartUtf16: 10, prefixUtf16: 8 })).toBe(16);
    expect(sourceOffsetOf(3, { sourceStartUtf16: 10, prefixUtf16: 8 })).toBe(10);
  });

  it('a write runs with no marker; a destructive one says Run asks first', () => {
    const write = (destructive: boolean) => ({
      startUtf16: 0,
      endUtf16: 20,
      command: 'DELETE',
      statementClass: 'dml' as const,
      allowed: true,
      requiresDestructiveReview: destructive
    });
    const analysis = (destructive: boolean) => ({
      sourceHash: 'h',
      requestRevision: 1,
      statements: [write(destructive)],
      diagnostics: [],
      selection: { state: 'refused' as const, reasonCode: 'EMPTY_QUERY' as const }
    });
    expect(analysisMarkers(analysis(false))).toEqual([]);
    expect(analysisMarkers(analysis(true))).toEqual([
      {
        startUtf16: 0,
        endUtf16: 20,
        message: 'This statement can drop data or change every row. Run asks you to confirm it.',
        severity: 'warning'
      }
    ]);
  });

  it('a read that runs has no marker', () => {
    expect(
      analysisMarkers({
        sourceHash: 'h',
        requestRevision: 1,
        statements: [
          {
            startUtf16: 0,
            endUtf16: 8,
            command: 'SELECT',
            statementClass: 'read',
            allowed: true,
            requiresDestructiveReview: false
          }
        ],
        diagnostics: [],
        selection: { state: 'refused', reasonCode: 'EMPTY_QUERY' }
      })
    ).toEqual([]);
  });
});

describe('a write in the result area', () => {
  const write = (patch: Partial<SqlResult> = {}): SqlResult =>
    read({
      statementClass: 'dml',
      command: 'DELETE',
      affectedRows: '50000',
      writeOutcome: 'committed',
      ...patch
    });

  it('the status line says the changed rows first, then the returned rows', () => {
    expect(
      statusParts(write({ payload: { kind: 'command', command: 'DELETE', affectedRows: '50000' } }))
    ).toEqual(['DELETE: 50,000 rows affected', '7 ms']);
    expect(statusParts(write({ affectedRows: '1', payload: payload({ rows: 1 }) }))).toEqual([
      '1 row affected; 1 returned',
      '7 ms'
    ]);
    const limited = payload({ rows: 2 });
    expect(
      statusParts(
        write({
          payload: {
            ...limited,
            completeness: {
              ...limited.completeness,
              rowsComplete: false,
              reason: 'row-limit' as never
            }
          }
        })
      )
    ).toEqual(['50,000 rows affected; 2 returned (limited)', '7 ms']);
    // A SELECT over a data-modifying CTE has no count of its own.
    expect(
      statusParts(
        write({ command: 'SELECT', affectedRows: null, countUnavailable: true, payload: payload() })
      )
    ).toEqual(['Affected rows not counted; 1 returned', '7 ms']);
  });

  it('the error panel names how a write ended', () => {
    const error = { code: 'DATABASE_ERROR', message: 'm', retryable: false };
    const titled = (result: SqlResult) => {
      const outcome = resultOutcome(result);
      if (!('error' in outcome)) throw new Error('no error');
      return errorTitleOf(outcome);
    };
    expect(titled(write({ status: 'error', writeOutcome: 'rolled-back', error }))).toBe(
      'Changes rolled back'
    );
    expect(titled(write({ status: 'error', writeOutcome: 'not-dispatched', error }))).toBe(
      'Write not sent'
    );
    expect(
      titled(
        write({
          status: 'unknown',
          writeOutcome: 'unknown',
          error: { ...error, code: 'WRITE_OUTCOME_UNKNOWN' }
        })
      )
    ).toBe('Write outcome unknown');
    expect(titled(read({ status: 'error', error }))).toBe('Query Error');
    // ClickHouse has no transaction: its refusal before the start changed nothing.
    expect(
      titled(
        write({ providerId: 'clickhouse', status: 'error', writeOutcome: 'rolled-back', error })
      )
    ).toBe('Nothing changed');
  });
});

describe('errorBadgeOf', () => {
  it("names the server's own code after the shared one", () => {
    expect(errorBadgeOf({ code: 'QUERY_SYNTAX', sqlState: '42601' })).toBe('QUERY_SYNTAX · 42601');
    expect(errorBadgeOf({ code: 'QUERY_SYNTAX', serverCode: 62 })).toBe('QUERY_SYNTAX · Code: 62');
    // ClickHouse's name of the number, when its message gave one.
    expect(
      errorBadgeOf({ code: 'QUERY_SYNTAX', serverCode: 62, serverCodeName: 'SYNTAX_ERROR' })
    ).toBe('QUERY_SYNTAX · Code: 62 SYNTAX_ERROR');
    expect(errorBadgeOf({ code: 'CONNECTION_LOST' })).toBe('CONNECTION_LOST');
  });
});

describe('serverReadText', () => {
  const base = {
    version: 1,
    providerId: 'clickhouse',
    operationId: 'op',
    requestDigest: 'd',
    status: 'success',
    executedAt: 'x',
    executionTimeMs: 12,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read'
  } as SqlResult;

  it("says the server's read rows and bytes, and nothing without stats", () => {
    expect(serverReadText({ ...base, serverStats: { readRows: '1200', readBytes: '9626' } })).toBe(
      'Read 1,200 rows, 9.4 KB'
    );
    expect(serverReadText({ ...base, serverStats: { readRows: '1', readBytes: '8' } })).toBe(
      'Read 1 row, 8 B'
    );
    // Wider than a double: the rows keep every digit.
    expect(
      serverReadText({
        ...base,
        serverStats: { readRows: '18446744073709551615', readBytes: '0' }
      })
    ).toBe('Read 18,446,744,073,709,551,615 rows, 0 B');
    expect(serverReadText(base)).toBeNull();
    // The status line has the same parts for both engines; the time's popover shows the read.
    expect(statusParts({ ...base, serverStats: { readRows: '10', readBytes: '2048' } })).toEqual([
      '12 ms'
    ]);
  });
});

describe("a script's steps and tabs", () => {
  const script = read({
    script: {
      steps: [
        {
          index: 0,
          sourceStartUtf16: 0,
          sourceEndUtf16: 8,
          command: 'SELECT',
          status: 'success',
          executionTimeMs: 3,
          rowCount: 2,
          result: 0
        },
        {
          index: 1,
          sourceStartUtf16: 10,
          sourceEndUtf16: 30,
          command: 'UPDATE',
          status: 'success',
          executionTimeMs: 4,
          affectedRows: '7'
        },
        {
          index: 2,
          sourceStartUtf16: 32,
          sourceEndUtf16: 40,
          command: 'SELECT',
          status: 'error',
          executionTimeMs: 1,
          error: { code: 'QUERY_FAILED', message: 'no table' }
        },
        {
          index: 3,
          sourceStartUtf16: 42,
          sourceEndUtf16: 50,
          command: 'SELECT',
          status: 'skipped',
          executionTimeMs: 0
        },
        {
          index: 4,
          sourceStartUtf16: 52,
          sourceEndUtf16: 60,
          command: 'SELECT',
          status: 'success',
          executionTimeMs: 1,
          rowCount: 5
        }
      ],
      results: [read({ operationId: 'kept' })]
    }
  });

  it("gives each step's rows, message and place, and says when a grid was not kept", () => {
    expect(
      stepRowsOf(script).map((row) => [row.rows, row.message, row.kept, row.gridNotKept])
    ).toEqual([
      ['2', null, 0, false],
      ['7', null, undefined, false],
      [null, 'no table', undefined, false],
      [null, null, undefined, false],
      ['5', null, undefined, true]
    ]);
    expect(stepRowsOf(read())).toEqual([]);
  });

  it('counts the steps by how they ended', () => {
    expect(scriptCountsText(stepRowsOf(script))).toBe(
      '3 of 5 statements succeeded, 1 failed, 1 skipped'
    );
  });

  it('names Statements first, then each kept grid by its statement', () => {
    expect(scriptTabsOf(script)).toEqual([
      { id: 'statements', label: 'Statements', title: 'Statements' },
      { id: 'result:0', label: 'Result 1', title: 'Result 1: statement 1, SELECT', kept: 0 }
    ]);
  });
});
