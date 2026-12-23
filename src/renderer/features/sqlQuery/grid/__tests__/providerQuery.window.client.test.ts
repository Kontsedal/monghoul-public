import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  windowOutcome,
  windowRequest
} from '@renderer/features/sqlQuery/grid/providerQuery.window';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { describe, expect, it } from 'vitest';

/** The last good window of a SQL read. */

const read = (patch: Partial<SqlResult> = {}): SqlResult =>
  ({
    version: 1,
    providerId: 'postgresql',
    operationId: 'op-1',
    requestDigest: 'd',
    status: 'success',
    executedAt: 'x',
    executionTimeMs: 1,
    connectionTimeMs: 0,
    resultLimit: 1000,
    statementClass: 'read',
    requestRevision: 3,
    statement: { sourceStartUtf16: 0, sourceEndUtf16: 20 },
    payload: {
      kind: 'tabular',
      columns: [],
      rows: [],
      completeness: {
        rowsComplete: false,
        valuesComplete: true,
        reason: 'row-limit',
        continuation: null,
        rerunRequired: false
      }
    },
    ...patch
  }) as SqlResult;

const failed = (patch: Partial<SqlResult> = {}): SqlResult =>
  read({
    operationId: 'op-2',
    status: 'error',
    payload: undefined,
    rowOffset: 1000,
    error: { code: 'QUERY_TIMEOUT', message: 'The query passed its time limit.', retryable: true },
    ...patch
  });

function setup(first: SqlResult) {
  const stored = signal<SqlResult | undefined>(first);
  const host = defineController((ctx) => ({ outcome: windowOutcome(ctx, stored) }));
  const c = createTestController(host, { deps: {} as never, props: undefined as never });
  return { stored, outcome: c.api.outcome, c };
}

describe('windowRequest', () => {
  it('a later window asks for its first row and its size; a first window for neither', () => {
    expect(windowRequest(read({ rowOffset: 2000, resultLimit: 500 }))).toEqual({
      rowOffset: 2000,
      resultLimit: 500
    });
    expect(windowRequest(read())).toEqual({});
    expect(windowRequest(null)).toEqual({});
  });
});

describe('windowOutcome', () => {
  it('a later window of the same statement that fails keeps the last good window, with the error', () => {
    const shown = read();
    const { stored, outcome, c } = setup(shown);
    stored.set(failed());
    expect(outcome.peek()).toMatchObject({
      kind: 'success',
      result: shown,
      windowError: { code: 'QUERY_TIMEOUT' }
    });
    c.dispose();
  });

  it('the first window, another statement or another revision shows its failure as before', () => {
    const { stored, outcome, c } = setup(read());
    stored.set(failed({ rowOffset: undefined }));
    expect(outcome.peek().kind).toBe('timeout');
    stored.set(failed({ statement: { sourceStartUtf16: 21, sourceEndUtf16: 30 } }));
    expect(outcome.peek().kind).toBe('timeout');
    stored.set(failed({ requestRevision: 4 }));
    expect(outcome.peek().kind).toBe('timeout');
    // A first window that was stopped shows as before.
    stored.set(failed({ status: 'cancelled', error: undefined, rowOffset: undefined }));
    expect(outcome.peek().kind).toBe('cancelled');
    c.dispose();
  });

  it('a stopped or interrupted later window keeps the good one, and names the failed rows', () => {
    const shown = read();
    const { stored, outcome, c } = setup(shown);
    stored.set(
      failed({
        status: 'cancelled',
        error: undefined,
        cancellation: { reason: 'user', confirmation: 'confirmed' }
      } as never)
    );
    expect(outcome.peek()).toMatchObject({
      kind: 'success',
      result: shown,
      windowError: { code: 'CANCELLED', message: 'The read was stopped.' },
      failedWindow: { rowOffset: 1000, resultLimit: 1000 }
    });
    stored.set(
      failed({
        error: { code: 'QUERY_INTERRUPTED', message: 'The connection was lost.', retryable: true }
      })
    );
    expect(outcome.peek()).toMatchObject({
      kind: 'success',
      result: shown,
      windowError: { message: 'The connection was lost.' }
    });
    c.dispose();
  });

  it('with no good window in this window, the failure shows alone, as after a restart', () => {
    const { outcome, c } = setup(failed());
    expect(outcome.peek().kind).toBe('timeout');
    c.dispose();
  });
});
