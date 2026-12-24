import { describe, expect, it } from 'bun:test';
import { MCP_RESULT_BUDGET_BYTES, RESULT_API_VERSION } from '@shared/providers/resultEnvelope';
import {
  type SqlCell,
  type SqlColumn,
  type SqlResult,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import { projectSqlResult } from '@sidecar/providers/assistant/resultProjection';

/**
 * The PostgreSQL MCP answer is bounded to 1 MiB of UTF-8, with the envelope and the native payload
 * metadata counted.
 */

const BASE = {
  apiVersion: RESULT_API_VERSION,
  operationId: 'op-pg',
  providerId: 'postgresql',
  payloadAvailability: 'live' as const
};
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

const column = (index: number, name = `col${index}`): SqlColumn => ({
  id: `c${index}`,
  ordinal: index + 1,
  name,
  typeOid: 25,
  typeName: 'text',
  format: 'postgres-text',
  category: 'text'
});

function pgResult(rows: SqlCell[][], columns: SqlColumn[] = [column(0), column(1)]) {
  const result: SqlResult = {
    version: 1,
    providerId: 'postgresql',
    operationId: 'op-pg',
    requestDigest: 'digest',
    status: 'success',
    executedAt: '2026-10-22T00:00:00.000Z',
    executionTimeMs: 4,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    command: 'SELECT',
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
  return result;
}
const rows = (count: number, size: number): SqlCell[][] =>
  Array.from({ length: count }, (_, i) => [String(i), 'x'.repeat(size)]);

describe('projectSqlResult', () => {
  it('keeps a result that fits whole, with the payload as the run wrote it', () => {
    const result = pgResult([
      ['1', null],
      ['2', { kind: 'truncated', prefix: 'ab', originalBytes: 9 }]
    ]);
    expect(projectSqlResult(BASE, result)).toEqual({
      ...BASE,
      result,
      projection: { complete: true }
    });
  });

  it('drops whole rows from the end, counts them, and stays within the budget', () => {
    const result = pgResult(rows(20, 100));
    const envelope = projectSqlResult(BASE, result, 1500);
    expect(bytes(envelope)).toBeLessThanOrEqual(1500);
    expect(envelope.projection.complete).toBe(false);
    expect(envelope.projection.reason).toBe('output-limit');
    const kept = tabularOf(envelope.result)?.rows ?? [];
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length + (envelope.projection.omittedItems ?? 0)).toBe(20);
    // Whole rows, in order, each cell as the run wrote it.
    expect(kept).toEqual((tabularOf(result)?.rows ?? []).slice(0, kept.length));
    // The payload's completeness describes the run, not this answer.
    expect(tabularOf(envelope.result)?.completeness).toEqual(tabularOf(result)?.completeness);
    // One more row would pass the budget.
    const next = projectSqlResult(BASE, pgResult(rows(kept.length + 1, 100)), 1500);
    expect(next.projection.complete).toBe(false);
  });

  it('keeps every row up to the exact budget, and none past it', () => {
    const result = pgResult(rows(3, 10));
    const exact = bytes({ ...BASE, result, projection: { complete: true } });
    expect(projectSqlResult(BASE, result, exact).projection).toEqual({ complete: true });
    const under = projectSqlResult(BASE, result, exact - 1);
    expect(under.projection.complete).toBe(false);
    expect(bytes(under)).toBeLessThanOrEqual(exact - 1);
  });

  it('keeps no row when the first row passes the budget, and says how many it left out', () => {
    const envelope = projectSqlResult(BASE, pgResult(rows(2, 2000)), 1200);
    expect(tabularOf(envelope.result)?.rows).toEqual([]);
    expect(envelope.projection).toEqual({
      complete: false,
      reason: 'output-limit',
      omittedItems: 2
    });
  });

  it('leaves the result out when its fields alone pass the budget', () => {
    const columns = Array.from({ length: 50 }, (_, i) => column(i, `a_long_column_name_${i}`));
    const envelope = projectSqlResult(BASE, pgResult([], columns), 600);
    expect(envelope).toEqual({ ...BASE, projection: { complete: false, reason: 'output-limit' } });
  });

  it('leaves out an error result with no payload that passes the budget', () => {
    const result: SqlResult = {
      ...pgResult([]),
      status: 'error',
      payload: undefined,
      error: { code: 'QUERY_FAILED', message: 'm'.repeat(4000), retryable: false }
    };
    expect(projectSqlResult(BASE, result, 1000)).toEqual({
      ...BASE,
      projection: { complete: false, reason: 'output-limit' }
    });
    expect(projectSqlResult(BASE, result).result).toEqual(result);
  });

  it('answers incomplete with no reason when nothing is held', () => {
    expect(projectSqlResult({ ...BASE, payloadAvailability: 'suppressed' }, undefined)).toEqual({
      ...BASE,
      payloadAvailability: 'suppressed',
      projection: { complete: false }
    });
  });

  it('holds an 8 MiB result to 1 MiB by default', () => {
    const envelope = projectSqlResult(BASE, pgResult(rows(8000, 1000)));
    expect(bytes(envelope)).toBeLessThanOrEqual(MCP_RESULT_BUDGET_BYTES);
    expect(bytes(envelope)).toBeGreaterThan(MCP_RESULT_BUDGET_BYTES - 1100);
    expect(
      (tabularOf(envelope.result)?.rows.length ?? 0) + (envelope.projection.omittedItems ?? 0)
    ).toBe(8000);
  });

  it('keeps two columns of one name apart', () => {
    const result = pgResult([['1', '2']], [column(0, 'id'), column(1, 'id')]);
    const envelope = projectSqlResult(BASE, result);
    expect(tabularOf(envelope.result)?.columns.map((c) => c.id)).toEqual(['c0', 'c1']);
  });
});
