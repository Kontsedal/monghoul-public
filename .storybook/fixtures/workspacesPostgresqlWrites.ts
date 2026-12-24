/**
 * The PostgreSQL draft workspaces of a write: each state a write's result
 * can take, on the demo's `scratch.accounts`. The results keep the real typed-text format.
 */

import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlCategory, SqlResult, TabularPayload } from '@shared/providers/sql/sqlResult';
import { panel, providerQueryTab, workspace } from './workspace';

const UPDATE_SQL = 'UPDATE scratch.accounts SET balance = balance + 10 WHERE id IN (1, 2, 3);';
const RETURNING_SQL = [
  "UPDATE scratch.accounts SET owner = btrim(owner) || ' (checked)'",
  'WHERE balance > 100',
  'RETURNING id, owner, balance, updated_at;'
].join('\n');
const FAILING_SQL =
  "INSERT INTO scratch.transfers (account_id, amount, note) VALUES (999, 5, 'no such account');";

const column = (
  ordinal: number,
  name: string,
  typeOid: number,
  typeName: string,
  category: SqlCategory
) => ({
  id: `c${ordinal}`,
  ordinal,
  name,
  typeOid,
  typeName,
  format: 'postgres-text' as const,
  category
});

/** The RETURNING rows of the accounts UPDATE: `rows` rows, stopped by the cap when `limited`. */
function returned(rows: number, limited = false): TabularPayload {
  return {
    kind: 'tabular',
    columns: [
      column(0, 'id', 23, 'int4', 'integer'),
      column(1, 'owner', 25, 'text', 'text'),
      column(2, 'balance', 1700, 'numeric', 'decimal'),
      column(3, 'updated_at', 1184, 'timestamptz', 'timestamp')
    ],
    rows: Array.from({ length: rows }, (_, i) => [
      String(i + 1),
      `owner ${i + 1} (checked)`,
      `${100 + ((i * 37) % 900)}.50`,
      '2026-10-23 02:10:00+00'
    ]),
    completeness: {
      rowsComplete: !limited,
      valuesComplete: true,
      reason: limited ? 'row-limit' : 'complete',
      continuation: null,
      rerunRequired: false
    }
  };
}

/** A committed UPDATE: its command payload, or its RETURNING rows with `patch`. */
function committed(patch: Partial<SqlResult> = {}): SqlResult {
  return {
    version: 1,
    providerId: 'postgresql',
    operationId: 'op-write',
    requestDigest: 'digest',
    status: 'success',
    executedAt: '2026-10-23T02:10:00.000Z',
    executionTimeMs: 18,
    connectionTimeMs: 3,
    resultLimit: 1000,
    statementClass: 'dml',
    requestRevision: 1,
    command: 'UPDATE',
    payload: { kind: 'command', command: 'UPDATE', affectedRows: '3' },
    affectedRows: '3',
    writeOutcome: 'committed',
    commitAcknowledgedAt: '2026-10-23T02:10:00.018Z',
    ...patch
  };
}

/** A write that did not commit: no payload, no count, and the outcome and error of `patch`. */
function ended(patch: Partial<SqlResult>): SqlResult {
  const { payload: _p, affectedRows: _a, commitAcknowledgedAt: _c, ...base } = committed();
  return { ...base, ...patch };
}

const writeDraft = (text: string, patch: Partial<ProviderQueryTab>) =>
  workspace([
    panel('panel-main', [
      providerQueryTab({
        title: 'accounts',
        active: true,
        text,
        request: {
          version: 1,
          providerId: 'postgresql',
          kind: 'sql',
          database: 'shop',
          schema: 'scratch',
          text,
          parameters: []
        },
        ...patch
      })
    ])
  ]);

/** A committed UPDATE with no RETURNING: MongoDB's write card with the command and the count. */
export const POSTGRESQL_WRITE_COMMAND = writeDraft(UPDATE_SQL, { result: committed() });

/** An UPDATE with RETURNING: the rows the trigger stored, "rows returned" and the affected badge. */
export const POSTGRESQL_WRITE_RETURNING = writeDraft(RETURNING_SQL, {
  result: committed({ payload: returned(12), affectedRows: '12' })
});

/** A RETURNING write over the cap: 1,000 rows kept of 4,200 changed, and no Load more. */
export const POSTGRESQL_WRITE_LIMITED = writeDraft(RETURNING_SQL, {
  result: committed({ payload: returned(1000, true), affectedRows: '4200' })
});

/** A deferred foreign key failed at COMMIT: "Changes rolled back" with the server's message. */
export const POSTGRESQL_WRITE_ROLLED_BACK = writeDraft(FAILING_SQL, {
  result: ended({
    status: 'error',
    command: 'INSERT',
    writeOutcome: 'rolled-back',
    error: {
      code: 'DATABASE_ERROR',
      message:
        'insert or update on table "transfers" violates foreign key constraint "transfers_account_id_fkey"',
      retryable: false,
      sqlState: '23503',
      constraint: 'transfers_account_id_fkey',
      detail: 'Key (account_id)=(999) is not present in table "accounts".'
    }
  })
});

/** The COMMIT reply was lost: "Write outcome unknown", Inspect database and Copy SQL, no Retry. */
export const POSTGRESQL_WRITE_UNKNOWN = writeDraft(UPDATE_SQL, {
  result: ended({
    status: 'unknown',
    writeOutcome: 'unknown',
    error: {
      code: 'WRITE_OUTCOME_UNKNOWN',
      message:
        'The commit was not confirmed, so the write may be saved. Check the database before you run it again.',
      retryable: false
    }
  })
});

/** A reopened draft of a profile that keeps result data off disk: the write's rows were not saved. */
export const POSTGRESQL_WRITE_RESTORED = writeDraft(RETURNING_SQL, {
  result: committed({ payload: returned(0), affectedRows: '12', rowsWithheld: true })
});

/** The destructive statement of the two confirm scenes. */
export const DESTRUCTIVE_SQL = 'TRUNCATE scratch.transfers;';

/** A draft that holds a destructive statement, before its Run: the confirm scenes open over it. */
export const POSTGRESQL_WRITE_DESTRUCTIVE = writeDraft(DESTRUCTIVE_SQL, {});

/** The ID of the write in the Committing scene, which its operation row names. */
export const COMMITTING_OPERATION_ID = 'op-write-committing';

/** A write whose COMMIT is out: the toolbar says Committing, Stop is off. */
export const POSTGRESQL_WRITE_COMMITTING = writeDraft(UPDATE_SQL, {
  requestRevision: 1,
  // A start just before the scene loads, so the elapsed time reads a few seconds.
  execution: {
    operationId: COMMITTING_OPERATION_ID,
    startedAt: new Date(Date.now() - 1800).toISOString()
  }
});

/** The text of the assistant's write under review. */
export const REVIEW_WRITE_SQL = 'DELETE FROM scratch.transfers;';

/** An assistant's destructive write under review: the draft the review opened. */
export const POSTGRESQL_WRITE_REVIEW = workspace([
  panel('panel-main', [
    providerQueryTab({
      id: 'tab-pg-write-review',
      title: 'MCP Query (Review)',
      active: true,
      origin: 'mcp',
      text: REVIEW_WRITE_SQL,
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: 'shop',
        schema: 'scratch',
        text: REVIEW_WRITE_SQL,
        parameters: []
      }
    })
  ])
]);
