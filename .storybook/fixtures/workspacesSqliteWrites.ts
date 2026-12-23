/**
 * The SQLite draft workspaces of a write: each outcome a SQLite write can
 * take, on the `Inventory` file. A write runs in autocommit, so SQLite's error rolls it back whole,
 * and a Stop after the send leaves the outcome unknown. The results are as `SqliteWrites` builds
 * them.
 */

import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { sqliteDraft } from './workspacesSqlite';

const INSERT_SQL =
  "INSERT INTO orders (customer_id, status, total) VALUES (17, 'new', 42.5), (42, 'new', 9.9);";
const NULL_SQL = "INSERT INTO orders (customer_id, status) VALUES (NULL, 'new');";
const BACKFILL_SQL = "UPDATE orders SET note = 'checked' WHERE placed_at < '2026-01-01';";

/** A SQLite write's result, committed unless `patch` says otherwise. */
function written(command: string, patch: Partial<SqlResult> = {}): SqlResult {
  return {
    version: 1,
    providerId: 'sqlite',
    operationId: 'op-sqlite-write',
    requestDigest: 'digest',
    status: 'success',
    executedAt: '2026-10-30T15:00:00.000Z',
    executionTimeMs: 3,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'dml',
    requestRevision: 1,
    command,
    payload: { kind: 'command', command, affectedRows: '2' },
    affectedRows: '2',
    writeOutcome: 'committed',
    commitAcknowledgedAt: '2026-10-30T15:00:00.003Z',
    ...patch
  };
}

/** A write that did not commit: no payload and no count. */
function ended(command: string, patch: Partial<SqlResult>): SqlResult {
  const { payload: _p, affectedRows: _a, commitAcknowledgedAt: _c, ...base } = written(command);
  return { ...base, ...patch };
}

/** An INSERT of two rows: SQLite's count. */
export const SQLITE_WRITE_INSERT = sqliteDraft({ text: INSERT_SQL, result: written('INSERT') });

/** SQLite's error: autocommit rolled the whole statement back, so nothing changed. */
export const SQLITE_WRITE_ROLLED_BACK = sqliteDraft({
  text: NULL_SQL,
  result: ended('INSERT', {
    status: 'error',
    writeOutcome: 'rolled-back',
    error: {
      code: 'DATABASE_ERROR',
      message: 'NOT NULL constraint failed: orders.customer_id',
      retryable: false,
      serverCodeName: 'SQLITE_CONSTRAINT_NOTNULL'
    }
  })
});

/** A Stop after the write went out: the host was killed, so the outcome is unknown. */
export const SQLITE_WRITE_UNKNOWN = sqliteDraft({
  text: BACKFILL_SQL,
  result: ended('UPDATE', {
    status: 'unknown',
    writeOutcome: 'unknown',
    executionTimeMs: 4210,
    error: {
      code: 'WRITE_OUTCOME_UNKNOWN',
      message:
        'Stop came after the write went out. SQLite rolls back a write that did not finish, so the file holds this write only if it finished before the stop. Check the data before you run it again.',
      retryable: false
    }
  })
});
