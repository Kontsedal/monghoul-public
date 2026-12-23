import { describe, expect, it } from 'bun:test';
import {
  WRITE_NOT_SENT,
  WRITE_OUTCOME_UNKNOWN,
  WRITE_ROLLED_BACK
} from '@shared/providers/providerErrors';
import { WRITE_OUTCOME_UNKNOWN_TEXT } from '@shared/providers/sql/sqlResult';
import type { WriteReceiptPhase } from '@shared/providers/writeReceipts';
import {
  CLICKHOUSE_RECORDED_REFUSED_TEXT,
  CLICKHOUSE_RECORDED_UNKNOWN_TEXT,
  RECORDED_NOT_SENT_TEXT,
  RECORDED_ROLLED_BACK_TEXT,
  receiptResult,
  recoveredPhase,
  storedReceiptResult
} from '@sidecar/providers/writes/writeReceiptResult';

/**
 * A write's result from its receipt alone: each phase's outcome, the statement class from the
 * command, the revision, and no result for a receipt of an engine this build does not know.
 */

const RECEIPT = {
  operationId: 'op-1',
  providerId: 'postgresql' as const,
  requestDigest: 'digest',
  phase: 'committed' as WriteReceiptPhase,
  command: 'UPDATE',
  affectedRows: '3',
  createdAt: Date.UTC(2026, 9, 24, 1, 0, 0)
};

describe('recoveredPhase', () => {
  it('a registered write was not sent; an executing or commit-pending one is unknown', () => {
    expect(recoveredPhase('registered')).toBe('not-dispatched');
    expect(recoveredPhase('executing')).toBe('unknown');
    expect(recoveredPhase('commit-pending')).toBe('unknown');
    for (const phase of ['committed', 'rolled-back', 'not-dispatched', 'unknown'] as const) {
      expect(recoveredPhase(phase)).toBe(phase);
    }
  });
});

describe('receiptResult', () => {
  it('a committed receipt is the command and its count, with no row', () => {
    const result = receiptResult(RECEIPT, { resultLimit: 500, requestRevision: 4 });
    expect(result).toEqual({
      version: 1,
      providerId: 'postgresql',
      operationId: 'op-1',
      requestDigest: 'digest',
      executedAt: '2026-10-24T01:00:00.000Z',
      executionTimeMs: 0,
      connectionTimeMs: 0,
      resultLimit: 500,
      statementClass: 'dml',
      requestRevision: 4,
      status: 'success',
      command: 'UPDATE',
      payload: { kind: 'command', command: 'UPDATE', affectedRows: '3' },
      affectedRows: '3',
      writeOutcome: 'committed'
    } as never);
  });

  it('a receipt with no command reads as COMMIT; with no revision the result has none', () => {
    const result = receiptResult({ ...RECEIPT, command: null }, { resultLimit: 1 });
    expect(result).toMatchObject({ command: 'COMMIT', statementClass: 'dml' });
    expect('requestRevision' in result).toBe(false);
  });

  it('the DDL command tags are ddl, by their first word; others are dml', () => {
    // TRUNCATE TABLE and the maintenance commands are the classifier's ddl too.
    for (const command of [
      'CREATE TABLE',
      'ALTER TABLE',
      'DROP TABLE',
      'COMMENT',
      'TRUNCATE TABLE',
      'ANALYZE',
      'REINDEX',
      'REFRESH MATERIALIZED VIEW',
      'CLUSTER'
    ]) {
      expect(receiptResult({ ...RECEIPT, command }, { resultLimit: 1 }).statementClass).toBe('ddl');
    }
    for (const command of ['INSERT 0 1', 'DELETE', 'CREATED', 'MERGE 2']) {
      expect(receiptResult({ ...RECEIPT, command }, { resultLimit: 1 }).statementClass).toBe('dml');
    }
  });

  it('an unknown outcome, a rollback and a write never sent each say so', () => {
    for (const phase of ['executing', 'commit-pending', 'unknown'] as const) {
      expect(receiptResult({ ...RECEIPT, phase }, { resultLimit: 1 })).toMatchObject({
        status: 'unknown',
        writeOutcome: 'unknown',
        error: {
          code: WRITE_OUTCOME_UNKNOWN,
          message: WRITE_OUTCOME_UNKNOWN_TEXT,
          retryable: false
        }
      });
    }
    expect(receiptResult({ ...RECEIPT, phase: 'rolled-back' }, { resultLimit: 1 })).toMatchObject({
      status: 'error',
      writeOutcome: 'rolled-back',
      error: { code: WRITE_ROLLED_BACK, message: RECORDED_ROLLED_BACK_TEXT, retryable: false }
    });
    for (const phase of ['registered', 'not-dispatched'] as const) {
      expect(receiptResult({ ...RECEIPT, phase }, { resultLimit: 1 })).toMatchObject({
        status: 'error',
        writeOutcome: 'not-dispatched',
        error: { code: WRITE_NOT_SENT, message: RECORDED_NOT_SENT_TEXT, retryable: false }
      });
    }
  });

  it("a ClickHouse receipt uses ClickHouse's words, never a COMMIT or a rollback", () => {
    const clickhouse = { ...RECEIPT, providerId: 'clickhouse' as const };
    for (const phase of ['executing', 'commit-pending', 'unknown'] as const) {
      const result = receiptResult({ ...clickhouse, phase }, { resultLimit: 1 });
      expect(result.error).toEqual({
        code: WRITE_OUTCOME_UNKNOWN,
        message: CLICKHOUSE_RECORDED_UNKNOWN_TEXT,
        retryable: false
      });
      expect(result.error?.message).toContain('the server may still run it');
    }
    const refused = receiptResult({ ...clickhouse, phase: 'rolled-back' }, { resultLimit: 1 });
    expect(refused.error?.message).toBe(CLICKHOUSE_RECORDED_REFUSED_TEXT);
    for (const result of [
      refused,
      receiptResult({ ...clickhouse, phase: 'unknown' }, { resultLimit: 1 })
    ]) {
      expect(result.error?.message).not.toMatch(/commit|rolled/i);
    }
    // A write never sent has the same words in both engines.
    expect(
      receiptResult({ ...clickhouse, phase: 'registered' }, { resultLimit: 1 }).error?.message
    ).toBe(RECORDED_NOT_SENT_TEXT);
  });

  it('a receipt with no command takes the run class the caller knows', () => {
    const unknown = { ...RECEIPT, phase: 'unknown' as const, command: null };
    expect(receiptResult(unknown, { resultLimit: 1, statementClass: 'ddl' }).statementClass).toBe(
      'ddl'
    );
    expect(receiptResult(unknown, { resultLimit: 1, statementClass: 'dml' }).statementClass).toBe(
      'dml'
    );
    expect(receiptResult(unknown, { resultLimit: 1 }).statementClass).toBe('dml');
    // The receipt's own command wins.
    expect(
      receiptResult({ ...RECEIPT, command: 'UPDATE' }, { resultLimit: 1, statementClass: 'ddl' })
        .statementClass
    ).toBe('dml');
  });

  it('keeps the receipt engine', () => {
    expect(
      receiptResult({ ...RECEIPT, providerId: 'clickhouse' }, { resultLimit: 1 }).providerId
    ).toBe('clickhouse');
  });
});

describe('storedReceiptResult', () => {
  it('a receipt of an engine this build does not know has no result', () => {
    for (const providerId of ['future-sql', 'mongodb', 'test-unregistered', '']) {
      expect(storedReceiptResult({ ...RECEIPT, providerId }, { resultLimit: 1 })).toBeNull();
    }
  });

  it('a receipt of a known engine reads as receiptResult reads it', () => {
    expect(storedReceiptResult(RECEIPT, { resultLimit: 7, requestRevision: 2 })).toEqual(
      receiptResult(RECEIPT, { resultLimit: 7, requestRevision: 2 })
    );
  });
});
