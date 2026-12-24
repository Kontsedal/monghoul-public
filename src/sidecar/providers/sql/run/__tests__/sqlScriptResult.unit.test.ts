import { describe, expect, it } from 'bun:test';
import { RESULT_API_VERSION } from '@shared/providers/resultEnvelope';
import type { SqlResult, SqlScriptStep } from '@shared/providers/sql/sqlResult';
import {
  queryExecuteOutputSchema,
  resultGetOutputSchema
} from '@sidecar/mcp/answers/operationAnswers';
import { projectSqlResult } from '@sidecar/providers/assistant/resultProjection';
import { decodeSqlResult } from '@sidecar/providers/sql/run/sqlResultCodecs';
import { storedSqlResult } from '@sidecar/providers/sql/run/sqlResultSchema';

/** A script's result: the summary table and its kept results. */

const read = (rows: string[][], over: Partial<SqlResult> = {}): SqlResult => ({
  version: 1,
  providerId: 'clickhouse',
  operationId: 'op-1',
  requestDigest: 'd',
  status: 'success',
  executedAt: '2026-10-26T00:00:00.000Z',
  executionTimeMs: 1,
  connectionTimeMs: 0,
  resultLimit: 1000,
  statementClass: 'read',
  payload: {
    kind: 'tabular',
    columns: [
      {
        id: 'c0',
        ordinal: 0,
        name: 'v',
        typeName: 'String',
        format: 'clickhouse-json',
        category: 'text'
      }
    ],
    rows,
    completeness: {
      rowsComplete: true,
      valuesComplete: true,
      reason: 'complete',
      continuation: null,
      rerunRequired: false
    }
  },
  ...over
});

const step = (index: number, over: Partial<SqlScriptStep> = {}): SqlScriptStep => ({
  index,
  sourceStartUtf16: index * 10,
  sourceEndUtf16: index * 10 + 8,
  command: 'SELECT',
  status: 'success',
  executionTimeMs: 1,
  ...over
});

const scriptOf = (steps: SqlScriptStep[], results: SqlResult[]) =>
  read([['summary']], { script: { steps, results } });

describe('a script result', () => {
  it('decodes the summary with its steps and kept results', () => {
    const result = scriptOf(
      [
        step(0, { result: 0, rowCount: 1 }),
        step(1, { status: 'error', error: { code: 'QUERY_FAILED', message: 'no' } })
      ],
      [read([['a']])]
    );
    expect(decodeSqlResult(result)).toEqual(result as never);
  });

  it('refuses a step that names no kept result, steps out of order, and a nested script', () => {
    expect(decodeSqlResult(scriptOf([step(0, { result: 1 })], [read([['a']])]))).toEqual({
      unavailable: 'invalid'
    });
    expect(decodeSqlResult(scriptOf([step(1)], []))).toEqual({ unavailable: 'invalid' });
    const nested = read([['a']], { script: { steps: [step(0)], results: [] } });
    expect(decodeSqlResult(scriptOf([step(0, { result: 0 })], [nested]))).toEqual({
      unavailable: 'invalid'
    });
  });

  it("the disk copy withholds the kept results' rows and the steps' messages by the same rule", () => {
    const result = scriptOf(
      [
        step(0, { result: 0 }),
        step(1, { status: 'error', error: { code: 'QUERY_FAILED', message: 'value s3cret' } })
      ],
      [read([['s3cret']])]
    );
    const stored = storedSqlResult(result, false);
    expect(JSON.stringify(stored)).not.toContain('s3cret');
    expect(stored.script?.results[0]?.rowsWithheld).toBe(true);
    expect(decodeSqlResult(stored)).toEqual(stored as never);
    expect(storedSqlResult(result, true).script).toEqual(result.script as never);
  });

  it('an answer over its budget leaves out the kept results first and says how many', () => {
    const big = 'x'.repeat(2000);
    const result = scriptOf(
      [step(0, { result: 0 }), step(1, { result: 1 })],
      [read([[big]]), read([[big]])]
    );
    const base = {
      apiVersion: RESULT_API_VERSION,
      operationId: 'op-1',
      providerId: 'clickhouse' as const,
      payloadAvailability: 'live' as const
    };
    const envelope = projectSqlResult(base, result, 3000);
    expect(envelope.projection).toMatchObject({ complete: false, omittedResults: 2 });
    expect(envelope.result?.script?.results).toEqual([]);
    expect(envelope.result?.script?.steps.every((one) => one.result === undefined)).toBe(true);
    expect(projectSqlResult(base, result, 1_000_000).projection).toEqual({ complete: true });
    // The MCP output schemas take the answer, `omittedResults` included.
    const answer = queryExecuteOutputSchema.safeParse({
      apiVersion: RESULT_API_VERSION,
      state: 'completed',
      operationId: 'op-1',
      outcome: 'success',
      result: envelope
    });
    expect(answer.success).toBe(true);
    expect(resultGetOutputSchema.safeParse(envelope).success).toBe(true);
  });
});
