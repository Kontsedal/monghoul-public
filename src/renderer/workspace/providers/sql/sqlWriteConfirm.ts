/**
 * MongoDB's write confirm for a SQL write: the same dialog through an adapter, never a lookalike.
 * A write on a write-protected connection
 * asks with MongoDB's own words; a destructive write on another connection asks the same way
 * with its own heading. The strip names the target, the reasons and the exact statement.
 */

import type { ConfirmOptions, ConfirmProtection } from '@renderer/platform/services';
import { CLICKHOUSE_REVIEW_REASON_LABELS } from '@shared/providers/clickhouse/clickhouseReviewReasons';
import { DESTRUCTIVE_REASON_LABELS } from '@shared/providers/postgresql/postgresqlAnalysis';
import type { SqlWriteReview } from '@shared/providers/sql/sqlWriteReview';

/** The review reasons of every SQL engine; a code both engines have keeps one label. */
const REASON_LABELS = { ...DESTRUCTIVE_REASON_LABELS, ...CLICKHOUSE_REVIEW_REASON_LABELS };

/** The question before a write to a protected scope, for every engine. */
export const PROTECTED_WRITE_CONFIRM = {
  title: 'Write-Protected Connection',
  message: 'This query writes to protected scope. Execute it anyway?',
  confirmLabel: 'Execute Anyway',
  cancelLabel: 'Cancel',
  variant: 'danger'
} as const;

/** A result cap limits the rows a result keeps, never the rows a write changes. */
export const WRITE_CAP_NOTE = 'Result caps do not limit the rows a write changes.';

/**
 * The strip a SQL write's review draws: the target, the reasons and the exact statement. The
 * draft's confirm and a tree action's share it.
 */
export function sqlWriteProtection(review: SqlWriteReview): ConfirmProtection {
  const labels =
    review.reasonLabels ??
    review.reasons.map(
      (code) => (REASON_LABELS as Record<string, string | undefined>)[code] ?? code
    );
  return {
    kind: review.writeProtected ? 'protected' : 'destructive',
    connectionName: review.connectionName,
    dbName: review.database,
    ...(review.schema === null ? {} : { schemaName: review.schema }),
    operations: labels.length > 0 ? labels : [review.command],
    statement: review.text,
    // The values the write binds: `$1` on PostgreSQL, the name on ClickHouse.
    ...(review.parameters && review.parameters.length > 0
      ? {
          values: review.parameters.map((parameter) => ({
            label: /^[0-9]+$/.test(parameter.name) ? `$${parameter.name}` : parameter.name,
            text: parameter.text
          }))
        }
      : {})
  };
}

/** "1 statement", "12 statements". */
const statementsText = (count: number) => `${count} ${count === 1 ? 'statement' : 'statements'}`;

/** What the tab's transaction adds: nothing commits, and the locks hold. */
const TAB_TRANSACTION_TEXT =
  ' They run in the open transaction: nothing is saved until you commit, and their locks hold until then.';

/**
 * The confirm of a script's review: MongoDB's dialog, with the number of statements
 * and of writes in the question, and what the tab's transaction means.
 */
function scriptConfirm(
  review: SqlWriteReview,
  script: NonNullable<SqlWriteReview['script']>
): ConfirmOptions {
  const counts = `This script runs ${statementsText(script.statements)}, and ${script.writes} of them write`;
  const transaction = script.session ? TAB_TRANSACTION_TEXT : '';
  return {
    ...PROTECTED_WRITE_CONFIRM,
    ...(review.writeProtected
      ? { message: `${counts} to protected scope.${transaction} Run it anyway?` }
      : {
          title: 'Destructive Write',
          message: `${counts}. At least one can drop data or change every row.${transaction} Run it anyway?`
        }),
    confirmLabel: 'Run All Anyway',
    note: WRITE_CAP_NOTE,
    protection: sqlWriteProtection(review)
  };
}

/** The confirm a SQL write's review shows. */
export function sqlWriteConfirm(review: SqlWriteReview): ConfirmOptions {
  if (review.script) return scriptConfirm(review, review.script);
  const protection = sqlWriteProtection(review);
  if (review.writeProtected) {
    return { ...PROTECTED_WRITE_CONFIRM, note: WRITE_CAP_NOTE, protection };
  }
  return {
    ...PROTECTED_WRITE_CONFIRM,
    title: 'Destructive Write',
    message: 'This statement can drop data or change every row. Execute it anyway?',
    note: WRITE_CAP_NOTE,
    protection
  };
}
