/**
 * The PostgreSQL draft workspaces of a Run script: each way a script's
 * result can end, on the demo's `sales` and `scratch` schemas. The steps' places are the real
 * offsets of each statement in the draft's text, so Show in query selects it.
 */

import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type {
  SqlCategory,
  SqlResult,
  SqlScriptStep,
  TabularPayload
} from '@shared/providers/sql/sqlResult';
import STATEMENT_SETS from './postgresqlScriptStatements.json';
import { panel, providerQueryTab, workspace } from './workspace';

/**
 * The statements live in `postgresqlScriptStatements.json`, so the classifier's test reads the same
 * ones and the confirm's reasons cannot drift from what the classifier gives.
 */
const STATEMENTS = STATEMENT_SETS.script;

/** The script the scenes run: four statements, one a line. No write needs a review. */
const SCRIPT_SQL = STATEMENTS.join('\n');

/**
 * The script of the review's confirm: the same, but its last write is a DELETE with no
 * WHERE, so the classifier gives `no-where`. `SCRIPT_SQL` gets no review: its UPDATE has a WHERE
 * and its INSERT is no destructive write (`postgresqlClassify.unit.test.ts` holds both).
 */
export const SCRIPT_REVIEW_SQL = STATEMENT_SETS.review.join('\n');

/** The reasons the classifier gives `SCRIPT_REVIEW_SQL`, which the confirm scene shows. */
export const SCRIPT_REVIEW_REASONS = STATEMENT_SETS.reviewReasons;

/** Each statement's place in `SCRIPT_SQL`, without its semicolon. */
const places = STATEMENTS.map((text) => {
  const start = SCRIPT_SQL.indexOf(text);
  return { start, end: start + text.length - 1 };
});

const column = (ordinal: number, name: string, typeOid: number, category: SqlCategory) => ({
  id: `c${ordinal}`,
  ordinal,
  name,
  typeOid,
  typeName: category === 'integer' ? 'int4' : category === 'decimal' ? 'numeric' : 'text',
  format: 'postgres-text' as const,
  category
});

const table = (
  columns: ReturnType<typeof column>[],
  rows: (string | null)[][]
): TabularPayload => ({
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
});

const base = (operationId: string, patch: Partial<SqlResult> = {}): SqlResult => ({
  version: 1,
  providerId: 'postgresql',
  operationId,
  requestDigest: 'digest',
  status: 'success',
  executedAt: '2026-10-27T09:40:00.000Z',
  executionTimeMs: 12,
  connectionTimeMs: 2,
  resultLimit: 1000,
  statementClass: 'read',
  ...patch
});

/** The two grids a script keeps: the open orders, and the richest accounts. */
const ORDERS = base('op-step-1', {
  payload: table(
    [
      column(0, 'id', 23, 'integer'),
      column(1, 'status', 25, 'text'),
      column(2, 'total', 1700, 'decimal')
    ],
    [
      ['1004', 'paid', '129.90'],
      ['1007', 'paid', '54.00'],
      ['1011', 'paid', '310.25'],
      ['1015', 'paid', '18.40'],
      ['1019', 'paid', '77.10']
    ]
  )
});
const ACCOUNTS = base('op-step-3', {
  payload: table(
    [column(0, 'owner', 25, 'text'), column(1, 'balance', 1700, 'decimal')],
    [
      ['Northwind', '1510.00'],
      ['Contoso', '1200.00'],
      ['Fabrikam', '980.50']
    ]
  )
});

/** Each statement's place in `SCRIPT_REVIEW_SQL`, without its semicolon. */
const reviewPlaces = STATEMENT_SETS.review.map((text) => {
  const start = SCRIPT_REVIEW_SQL.indexOf(text);
  return { start, end: start + text.length - 1 };
});

const step = (index: number, patch: Partial<SqlScriptStep>, at = places): SqlScriptStep => ({
  index,
  sourceStartUtf16: at[index]!.start,
  sourceEndUtf16: at[index]!.end,
  command: ['SELECT', 'UPDATE', 'SELECT', 'INSERT'][index]!,
  status: 'success',
  executionTimeMs: [8, 21, 5, 9][index]!,
  ...patch
});

const SUCCEEDED: SqlScriptStep[] = [
  step(0, { rowCount: 5, result: 0 }),
  step(1, { affectedRows: '1', writeOutcome: 'committed' }),
  step(2, { rowCount: 3, result: 1 }),
  step(3, { affectedRows: '1', writeOutcome: 'committed' })
];

const FAILED_STEP = step(1, {
  status: 'error',
  executionTimeMs: 3,
  error: {
    code: 'DATABASE_ERROR',
    message: 'new row for relation "accounts" violates check constraint "accounts_balance_check"'
  }
});

/** The summary table of a script that succeeded, one line a statement. */
function summaryTable(steps: SqlScriptStep[]): TabularPayload {
  return table(
    [
      column(0, '#', 23, 'integer'),
      column(1, 'statement', 25, 'text'),
      column(2, 'status', 25, 'text'),
      column(3, 'rows', 23, 'integer'),
      column(4, 'time_ms', 23, 'integer'),
      column(5, 'message', 25, 'text')
    ],
    steps.map((s) => [
      String(s.index + 1),
      s.command,
      s.status,
      s.rowCount !== undefined ? String(s.rowCount) : (s.affectedRows ?? null),
      String(s.executionTimeMs),
      s.error?.message ?? null
    ])
  );
}

/** A script's summary: its steps and kept grids, with `patch` for how it ended. */
function summary(steps: SqlScriptStep[], patch: Partial<SqlResult> = {}): SqlResult {
  const kept = steps
    .filter((s) => s.result !== undefined)
    .map((s) => (s.index === 0 ? ORDERS : ACCOUNTS));
  return base('op-script', {
    requestRevision: 1,
    statement: { sourceStartUtf16: 0, sourceEndUtf16: SCRIPT_SQL.length },
    executionTimeMs: steps.reduce((sum, s) => sum + s.executionTimeMs, 0),
    ...(patch.status === undefined || patch.status === 'success'
      ? { payload: summaryTable(steps) }
      : {}),
    script: { steps, results: kept },
    ...patch
  });
}

const scriptDraft = (patch: Partial<ProviderQueryTab>, text = SCRIPT_SQL) =>
  workspace([
    panel('panel-main', [
      providerQueryTab({
        title: 'month end',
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

/** A script that succeeded: it opens on its first kept grid. */
export const POSTGRESQL_SCRIPT_RESULT = scriptDraft({ result: summary(SUCCEEDED) });

/** A script that stopped at its second statement: Statements, the error and Run script again. */
export const POSTGRESQL_SCRIPT_FAILED = scriptDraft({
  result: summary(
    [
      SUCCEEDED[0]!,
      FAILED_STEP,
      step(2, { status: 'skipped', executionTimeMs: 0 }),
      step(3, { status: 'skipped', executionTimeMs: 0 })
    ],
    {
      status: 'error',
      error: {
        code: 'DATABASE_ERROR',
        message: `Statement 2 of the script: ${FAILED_STEP.error!.message}`,
        retryable: false
      }
    }
  )
});

/**
 * The same script in one transaction: its last statement failed, so the transaction
 * rolled back. The earlier statements are rolled back, and no grid is kept.
 */
export const POSTGRESQL_SCRIPT_ROLLED_BACK = scriptDraft({
  result: summary(
    [
      step(0, { status: 'rolled-back', rowCount: 5 }),
      step(1, { status: 'rolled-back', affectedRows: '1', writeOutcome: 'rolled-back' }),
      step(2, { status: 'rolled-back', rowCount: 3 }),
      step(3, {
        status: 'error',
        executionTimeMs: 2,
        error: {
          code: 'DATABASE_ERROR',
          message: 'duplicate key value violates unique constraint "ledger_pkey"'
        }
      })
    ],
    {
      status: 'error',
      error: {
        code: 'DATABASE_ERROR',
        message:
          'Statement 4 of the script: duplicate key value violates unique constraint "ledger_pkey"',
        retryable: false
      }
    }
  )
});

/** The same script with On error Continue: the statements after the failure ran. */
export const POSTGRESQL_SCRIPT_CONTINUED = scriptDraft({
  result: summary([SUCCEEDED[0]!, FAILED_STEP, SUCCEEDED[2]!, SUCCEEDED[3]!], {
    status: 'error',
    error: {
      code: 'DATABASE_ERROR',
      message: `Statement 2 of the script: ${FAILED_STEP.error!.message}`,
      retryable: false
    }
  })
});

/** A script the user stopped during its third statement. */
export const POSTGRESQL_SCRIPT_STOPPED = scriptDraft({
  result: summary(
    [
      SUCCEEDED[0]!,
      SUCCEEDED[1]!,
      step(2, { status: 'cancelled', executionTimeMs: 1400 }),
      step(3, { status: 'skipped', executionTimeMs: 0 })
    ],
    { status: 'cancelled' }
  )
});

/** A script that stopped at a write whose commit is not known: no run, Inspect database. */
export const POSTGRESQL_SCRIPT_UNKNOWN = scriptDraft({
  result: summary(
    [
      SUCCEEDED[0]!,
      step(1, {
        status: 'unknown',
        writeOutcome: 'unknown',
        error: {
          code: 'WRITE_OUTCOME_UNKNOWN',
          message:
            'The commit was not confirmed, so the write may be saved. Check the database before you run it again.'
        }
      }),
      step(2, { status: 'skipped', executionTimeMs: 0 }),
      step(3, { status: 'skipped', executionTimeMs: 0 })
    ],
    {
      status: 'error',
      error: {
        code: 'SCRIPT_WRITE_UNKNOWN',
        message:
          'Statement 2 of the script: The commit was not confirmed, so the write may be saved. Check the database before you run it again.',
        retryable: false
      }
    }
  )
});

/** A script result of an older text: Previous result, and no step links to the query. */
export const POSTGRESQL_SCRIPT_PREVIOUS = scriptDraft({
  requestRevision: 2,
  result: summary(SUCCEEDED)
});

/** The ID of the running script, which its operation row names. */
export const SCRIPT_OPERATION_ID = 'op-script-running';

/** A script on its way: the spinner says how far it got. */
export const POSTGRESQL_SCRIPT_RUNNING = scriptDraft({
  execution: {
    operationId: SCRIPT_OPERATION_ID,
    startedAt: new Date(Date.now() - 4200).toISOString()
  }
});

/** A draft that holds the script, before its Run: the confirm and the menu scenes open over it. */
export const POSTGRESQL_SCRIPT_DRAFT = scriptDraft({});

/** A draft that holds the script with a DELETE of every row: the review's confirm opens over it. */
export const POSTGRESQL_SCRIPT_REVIEW_DRAFT = scriptDraft({}, SCRIPT_REVIEW_SQL);

/**
 * The same script after Run all in the tab's transaction: the four statements ran, the DELETE took
 * all 60 transfers, and nothing is committed yet. The transaction scene shows these statements
 * under the band, so the band's count sits over the statements that changed the rows.
 */
export const POSTGRESQL_SCRIPT_REVIEW_IN_TRANSACTION = scriptDraft(
  {
    result: summary(
      [
        step(0, { rowCount: 5, result: 0 }, reviewPlaces),
        step(1, { affectedRows: '1' }, reviewPlaces),
        step(2, { rowCount: 3, result: 1 }, reviewPlaces),
        step(3, { command: 'DELETE', affectedRows: '60' }, reviewPlaces)
      ],
      { statement: { sourceStartUtf16: 0, sourceEndUtf16: SCRIPT_REVIEW_SQL.length } }
    )
  },
  SCRIPT_REVIEW_SQL
);
