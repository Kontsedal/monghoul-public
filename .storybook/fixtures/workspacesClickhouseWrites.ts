/**
 * The ClickHouse draft workspaces of a write: each outcome a ClickHouse write can
 * take, on the `Events` profile's `events` database. ClickHouse has no transaction, so a refusal
 * before the statement started says "Nothing changed", and a write that failed after it started is
 * unknown. The results are as `ClickhouseWrites` builds them.
 */

import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { clickhouseDraft } from './workspacesClickhouse';

const INSERT_SQL = "INSERT INTO events.hits (id, kind) VALUES (1001, 'click'), (1002, 'view');";
const DELETE_SQL = "DELETE FROM events.hits WHERE kind = 'test';";
const MUTATION_SQL = "ALTER TABLE events.hits UPDATE price = price * 1.1 WHERE kind = 'sale';";
const SELECT_INSERT_SQL = 'INSERT INTO events.hits_copy SELECT * FROM events.hits;';
const MISSING_SQL = 'INSERT INTO events.hitz (id) VALUES (1);';

/** A ClickHouse write's result, committed unless `patch` says otherwise. */
function written(command: string, patch: Partial<SqlResult> = {}): SqlResult {
  return {
    version: 1,
    providerId: 'clickhouse',
    operationId: 'op-ch-write',
    requestDigest: 'digest',
    status: 'success',
    executedAt: '2026-10-25T06:00:00.000Z',
    executionTimeMs: 64,
    connectionTimeMs: 3,
    resultLimit: 1000,
    statementClass: 'dml',
    requestRevision: 1,
    command,
    payload: { kind: 'command', command, affectedRows: null },
    affectedRows: null,
    writeOutcome: 'committed',
    commitAcknowledgedAt: '2026-10-25T06:00:00.064Z',
    ...patch
  };
}

/** A write that did not commit: no payload and no count. */
function ended(command: string, patch: Partial<SqlResult>): SqlResult {
  const { payload: _p, affectedRows: _a, commitAcknowledgedAt: _c, ...base } = written(command);
  return { ...base, ...patch };
}

/** An INSERT: the count from the server's summary. */
export const CLICKHOUSE_WRITE_INSERT = clickhouseDraft({
  text: INSERT_SQL,
  result: written('INSERT', {
    payload: { kind: 'command', command: 'INSERT', affectedRows: '2' },
    affectedRows: '2'
  })
});

/** A lightweight DELETE: ClickHouse reports no count, so the line says so. */
export const CLICKHOUSE_WRITE_DELETE = clickhouseDraft({
  text: DELETE_SQL,
  result: written('DELETE')
});

const MUTATION_QUEUED_MESSAGE =
  'The wait for the mutation ended, and the server still holds a mutation of this table that is not done. It can be this write or another one, and it can still fail on a part. Check system.mutations before you run it again.';

/**
 * A mutation whose wait ended at the time limit while a mutation of its table is not done: unknown,
 * because that mutation can be another user's.
 */
export const CLICKHOUSE_WRITE_QUEUED = clickhouseDraft({
  text: MUTATION_SQL,
  result: ended('ALTER TABLE UPDATE', {
    executionTimeMs: 30_012,
    status: 'unknown',
    writeOutcome: 'unknown',
    error: {
      code: 'WRITE_OUTCOME_UNKNOWN',
      message: MUTATION_QUEUED_MESSAGE,
      retryable: false,
      serverCode: 159,
      serverCodeName: 'TIMEOUT_EXCEEDED'
    },
    notices: [{ severity: 'NOTICE', code: 'MUTATION_QUEUED', message: MUTATION_QUEUED_MESSAGE }]
  })
});

/** A write the server refused before it started: "Nothing changed", with ClickHouse's code. */
export const CLICKHOUSE_WRITE_REFUSED = clickhouseDraft({
  text: MISSING_SQL,
  result: ended('INSERT', {
    status: 'error',
    writeOutcome: 'rolled-back',
    error: {
      code: 'RESOURCE_NOT_FOUND',
      message:
        "Unknown table expression identifier 'events.hitz' in scope INSERT INTO events.hitz.",
      retryable: false,
      serverCode: 60,
      serverCodeName: 'UNKNOWN_TABLE'
    }
  })
});

/** An INSERT ... SELECT that failed after it started: unknown, because blocks commit one by one. */
export const CLICKHOUSE_WRITE_UNKNOWN = clickhouseDraft({
  text: SELECT_INSERT_SQL,
  result: ended('INSERT', {
    status: 'unknown',
    writeOutcome: 'unknown',
    error: {
      code: 'WRITE_OUTCOME_UNKNOWN',
      message:
        'Memory limit (total) exceeded: would use 9.31 GiB. ClickHouse has no transactions, so part of this write may be saved. Check the data before you run it again.',
      retryable: false,
      serverCode: 241,
      serverCodeName: 'MEMORY_LIMIT_EXCEEDED'
    }
  })
});
