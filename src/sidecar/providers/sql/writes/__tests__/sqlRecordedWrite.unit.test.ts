import { describe, expect, it } from 'bun:test';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { WriteReceipt } from '@shared/providers/writeReceipts';
import {
  recordedWrite,
  type SqlWriteRunBase
} from '@sidecar/providers/sql/writes/sqlRecordedWrite';
import type { ReceiptRegistration } from '@sidecar/providers/writes/providerWriteReceiptsModel';
import {
  CLICKHOUSE_RECORDED_UNKNOWN_TEXT,
  RECORDED_NOT_SENT_TEXT
} from '@sidecar/providers/writes/writeReceiptResult';

/**
 * A write that throws after its point of no return (`recordedWrite`): the result is the receipt's,
 * unknown, with the run's own statement class, so a DDL still marks the catalog stale, and with its
 * engine's words.
 */

const REGISTRATION: ReceiptRegistration = {
  operationId: 'op-1',
  connectionId: 'p1',
  providerId: 'clickhouse',
  requestDigest: 'digest',
  submittedDigest: 'submitted',
  modifiedByUser: false,
  requesterId: 'user',
  targetConnectionId: 'p1',
  configRevision: 1,
  targetDatabase: 'default',
  sourceTabId: null,
  origin: 'user'
};

function receiptsFake() {
  let stored: WriteReceipt | null = null;
  return {
    register: (input: ReceiptRegistration) => {
      stored = {
        ...input,
        phase: 'registered',
        command: null,
        affectedRows: null,
        createdAt: 1,
        updatedAt: 1
      };
      return { registered: true as const, receipt: stored };
    },
    markExecuting: () => true,
    markCommitPending: () => true,
    settle: (_operationId: string, outcome: WriteReceipt['phase']) => {
      if (stored) stored = { ...stored, phase: outcome };
      return true;
    },
    get: () => stored
  };
}

const run = (statementClass?: 'dml' | 'ddl', providerId = 'clickhouse') =>
  recordedWrite<SqlWriteRunBase>(
    {
      writes: {
        run: async () => {
          throw new Error('the socket closed after the send');
        }
      },
      writeReceipts: receiptsFake()
    },
    { ...REGISTRATION, providerId },
    { resultLimit: 10, ...(statementClass ? { statementClass } : {}) },
    () => ({}) as SqlResult
  );

describe('recordedWrite after the point of no return', () => {
  it('a DDL that throws keeps its class; a DML and a run with no class read as a data change', async () => {
    const ddl = await run('ddl');
    expect(ddl).toMatchObject({
      status: 'unknown',
      writeOutcome: 'unknown',
      statementClass: 'ddl'
    });
    expect((await run('dml')).statementClass).toBe('dml');
    expect((await run()).statementClass).toBe('dml');
  });

  it("a ClickHouse write answers with ClickHouse's words; PostgreSQL keeps its own", async () => {
    expect((await run('dml')).error?.message).toBe(CLICKHOUSE_RECORDED_UNKNOWN_TEXT);
    const postgresql = await run('dml', 'postgresql');
    expect(postgresql.error?.message).not.toBe(CLICKHOUSE_RECORDED_UNKNOWN_TEXT);
    expect(postgresql.error?.message).not.toBe(RECORDED_NOT_SENT_TEXT);
  });
});
