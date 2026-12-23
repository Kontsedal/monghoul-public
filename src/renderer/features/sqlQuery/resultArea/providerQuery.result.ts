/**
 * What a PostgreSQL draft's result area shows. Pure: the controller derives it from the tab's
 * stored result, and the cases test it without a controller.
 */

import type { SqlMarker } from '@renderer/platform/services/platform';
import { formatBytes } from '@renderer/utils/formatters';
import { QUERY_INTERRUPTED, WRITE_OUTCOME_UNKNOWN } from '@shared/providers/providerErrors';
import type { UnavailableProviderResult } from '@shared/providers/providerTab';
import {
  DESTRUCTIVE_REVIEW_TEXT,
  type SqlAnalysis,
  type SqlAnalyzedStatement
} from '@shared/providers/sql/sqlAnalysis';
import {
  isWriteResult,
  type ProviderError,
  type SqlColumn,
  type SqlResult,
  type SqlScriptStep,
  tabularOf,
  WRITE_OUTCOME_UNKNOWN_TEXT
} from '@shared/providers/sql/sqlResult';

/** The outcome the area shows for the tab's last run. */
export type ResultOutcome =
  | { kind: 'never' }
  | { kind: 'unavailable'; reason: UnavailableProviderResult['unavailable'] }
  /** A stored read whose rows stayed off disk, read after a restart. */
  | { kind: 'notSaved'; result: SqlResult }
  /**
   * `windowError`: a later window of this read failed, and the last good window shows with the
   * error beside it (`providerQuery.window.ts`). `failedWindow` is the
   * first row and the size of the window that failed.
   */
  | {
      kind: 'success';
      result: SqlResult;
      windowError?: ProviderError;
      failedWindow?: { rowOffset: number; resultLimit: number };
    }
  | { kind: 'error'; result: SqlResult; error: ProviderError }
  | { kind: 'timeout'; result: SqlResult; error: ProviderError }
  | { kind: 'interrupted'; result: SqlResult; error: ProviderError }
  /** A write whose COMMIT had no reply: never a success, and never run again. */
  | { kind: 'unknown'; result: SqlResult; error: ProviderError }
  | { kind: 'cancelled'; result: SqlResult };

const UNKNOWN_ERROR: ProviderError = {
  code: 'QUERY_FAILED',
  message: 'The query failed.',
  retryable: false
};

/** The outcome of a stored result, or `never` when the tab has none. */
export function resultOutcome(
  result: SqlResult | UnavailableProviderResult | undefined
): ResultOutcome {
  if (!result) return { kind: 'never' };
  if ('unavailable' in result) return { kind: 'unavailable', reason: result.unavailable };
  if (result.status === 'cancelled') return { kind: 'cancelled', result };
  if (result.status === 'unknown') {
    const error = result.error ?? {
      code: WRITE_OUTCOME_UNKNOWN,
      message: WRITE_OUTCOME_UNKNOWN_TEXT,
      retryable: false
    };
    return { kind: 'unknown', result, error };
  }
  if (result.status === 'error') {
    const error = result.error ?? UNKNOWN_ERROR;
    if (error.code === 'QUERY_TIMEOUT') return { kind: 'timeout', result, error };
    if (error.code === QUERY_INTERRUPTED) return { kind: 'interrupted', result, error };
    return { kind: 'error', result, error };
  }
  // The session holds the rows of a profile that keeps them off disk; a stored copy
  // that still withholds them is what a restart reads. A command summary holds no rows, so a
  // restored write with one shows whole.
  if (result.rowsWithheld && result.payload?.kind !== 'command') {
    return { kind: 'notSaved', result };
  }
  return { kind: 'success', result };
}

/**
 * A write whose returned rows stayed off disk, read after a restart: running
 * it again is another write, so the text does not invite it.
 */
export const WRITE_NOT_SAVED_TEXT =
  'Returned data is unavailable. Running again performs another write.';

/** The rows a write changed, as the status line says them. */
export function affectedText(result: SqlResult): string {
  if (
    result.countUnavailable ||
    result.affectedRows === null ||
    result.affectedRows === undefined
  ) {
    return 'Affected rows not counted';
  }
  const count = BigInt(result.affectedRows);
  const text = `${count.toLocaleString('en-US')} ${count === 1n ? 'row' : 'rows'} affected`;
  // A write in the tab's open transaction is not saved until its COMMIT.
  return result.writeOutcome === 'pending' ? `${text}, not committed yet` : text;
}

/** The title of the error panel of an outcome with an error: a write names its end. */
export function errorTitleOf(outcome: Extract<ResultOutcome, { error: ProviderError }>): string {
  if (outcome.kind === 'unknown') return 'Write outcome unknown';
  if (outcome.kind === 'timeout') return 'Query timed out';
  if (outcome.kind === 'interrupted') return 'Query interrupted';
  // The words for a confirmed rollback. ClickHouse has no transaction: its `rolled-back` is a
  // refusal before the statement started.
  if (outcome.result.writeOutcome === 'rolled-back') {
    return outcome.result.providerId === 'clickhouse' ? 'Nothing changed' : 'Changes rolled back';
  }
  if (outcome.result.writeOutcome === 'not-dispatched') return 'Write not sent';
  return 'Query Error';
}

/**
 * The status line of a result: a read's rows, why the result stops and the time; a
 * write's changed rows first, then its returned rows ("N rows affected; M returned").
 */
export function statusParts(result: SqlResult): string[] {
  const parts: string[] = [];
  const payload = tabularOf(result);
  if (isWriteResult(result)) {
    if (payload) {
      const count = payload.rows.length;
      const returned = `${count.toLocaleString('en-US')} returned`;
      parts.push(
        `${affectedText(result)}; ${payload.completeness.reason === 'row-limit' ? `${returned} (limited)` : returned}`
      );
      if (payload.completeness.reason === 'byte-limit') parts.push('Result size limit reached');
      if (!payload.completeness.valuesComplete) parts.push('Some values are truncated');
    } else {
      parts.push(
        result.command ? `${result.command}: ${affectedText(result)}` : affectedText(result)
      );
    }
  } else if (payload) {
    const count = payload.rows.length;
    const rows = `Returned ${count.toLocaleString('en-US')} ${count === 1 ? 'row' : 'rows'}`;
    parts.push(payload.completeness.reason === 'row-limit' ? `${rows} (limited)` : rows);
    if (payload.completeness.reason === 'byte-limit') parts.push('Result size limit reached');
    if (!payload.completeness.valuesComplete) parts.push('Some values are truncated');
  } else if (result.command) {
    parts.push(result.command);
  }
  parts.push(`${result.executionTimeMs.toLocaleString('en-US')} ms`);
  return parts;
}

/**
 * What the server read for the run: `Read 1,200 rows, 9.4 KB`, from ClickHouse's
 * summary; null for a result with no server stats, such as PostgreSQL's. The time's popover shows
 * it, not the status line, so both engines' headers have the same parts.
 */
export function serverReadText(result: SqlResult): string | null {
  const stats = result.serverStats;
  if (!stats) return null;
  const rows = BigInt(stats.readRows);
  const noun = rows === 1n ? 'row' : 'rows';
  return `Read ${rows.toLocaleString('en-US')} ${noun}, ${formatBytes(Number(stats.readBytes))}`;
}

/** The columns as the area names them: `name (type)`, in result order. */
export function columnLabels(columns: readonly SqlColumn[]): string[] {
  return columns.map((column) => `${column.name} (${column.typeName})`);
}

/** The notices line, or `null` for a run with none. */
export function noticesText(result: SqlResult): string | null {
  const count = result.notices?.length ?? 0;
  if (count === 0) return null;
  const text = `${count} ${count === 1 ? 'notice' : 'notices'}`;
  return result.noticesTruncated ? `${text} (more not kept)` : text;
}

/**
 * A result is a `Previous result` while the request it ran is older than the tab's, and
 * while an edit in this window is not saved yet. A result with no `requestRevision` is current.
 */
export function isPreviousResult(
  result: SqlResult,
  requestRevision: number,
  editPending: boolean
): boolean {
  if (result.requestRevision === undefined) return false;
  return editPending || result.requestRevision < requestRevision;
}

/** Why a statement does not run, or asks first, for its marker; `null` for one that runs. */
function refusalOf(statement: SqlAnalyzedStatement): string | null {
  if (!statement.allowed)
    return statement.reason ?? `${statement.command} does not run in Monghoul.`;
  // A write runs; a destructive one asks MongoDB's confirm first.
  if (statement.requiresDestructiveReview) return DESTRUCTIVE_REVIEW_TEXT;
  return null;
}

/**
 * The editor's markers for an analysis: each parse error, and each statement that does
 * not run, with the reason the route gives for it.
 */
export function analysisMarkers(analysis: SqlAnalysis): SqlMarker[] {
  const markers: SqlMarker[] = analysis.diagnostics.map((diagnostic) => ({
    startUtf16: diagnostic.startUtf16,
    endUtf16: diagnostic.endUtf16,
    message: diagnostic.message,
    severity: 'error'
  }));
  for (const statement of analysis.statements) {
    const reason = refusalOf(statement);
    if (reason === null) continue;
    markers.push({
      startUtf16: statement.startUtf16,
      endUtf16: statement.endUtf16,
      message: reason,
      severity: 'warning'
    });
  }
  return markers;
}

/**
 * The error pill's text: the shared code, and the server's own code after it, PostgreSQL's
 * SQLSTATE or ClickHouse's error number.
 */
export function errorBadgeOf(
  error: Pick<ProviderError, 'code' | 'sqlState' | 'serverCode' | 'serverCodeName'>
): string {
  const server = serverCodeOf(error);
  return server === undefined ? error.code : `${error.code} · ${server}`;
}

/**
 * The server's own code of an error: PostgreSQL's SQLSTATE, or ClickHouse's number with its name
 * (`Code: 62 SYNTAX_ERROR`); undefined when the error has none.
 */
export function serverCodeOf(
  error: Pick<ProviderError, 'sqlState' | 'serverCode' | 'serverCodeName'>
): string | undefined {
  if (error.sqlState) return error.sqlState;
  if (error.serverCode === undefined) return undefined;
  return error.serverCodeName
    ? `Code: ${error.serverCode} ${error.serverCodeName}`
    : `Code: ${error.serverCode}`;
}

/**
 * The place of an error position in the saved source: `sourceStartUtf16 + p - prefixUtf16`
 * (`ProviderRunAnswer`). A position inside Explain's prefix points to the statement's start.
 */
export function sourceOffsetOf(
  position: number,
  placement: { sourceStartUtf16: number; prefixUtf16: number }
): number {
  return placement.sourceStartUtf16 + Math.max(0, position - placement.prefixUtf16);
}

/** One line of a script's Statements tab. */
export interface ScriptStepRow {
  /** Its place in the script, from 0; the tab shows it from 1. */
  index: number;
  command: string;
  status: SqlScriptStep['status'];
  /** A read's rows, else a write's count, as text; null when there is none. */
  rows: string | null;
  executionTimeMs: number;
  message: string | null;
  startUtf16: number;
  endUtf16: number;
  /** The kept grid's place in `script.results`; absent when the step kept none. */
  kept?: number;
  /** A read whose grid the script did not keep: past the most grids, or over the size. */
  gridNotKept: boolean;
}

/** The tab of a script's statements; a kept grid's tab is `result:<n>`. */
export const STATEMENTS_TAB = 'statements';

/** The lines of a script's Statements tab; none for a result that is no script. */
export function stepRowsOf(result: SqlResult | null): ScriptStepRow[] {
  return (result?.script?.steps ?? []).map((step) => ({
    index: step.index,
    command: step.command,
    status: step.status,
    rows: step.rowCount !== undefined ? String(step.rowCount) : (step.affectedRows ?? null),
    executionTimeMs: step.executionTimeMs,
    message: step.error?.message ?? null,
    startUtf16: step.sourceStartUtf16,
    endUtf16: step.sourceEndUtf16,
    ...(step.result === undefined ? {} : { kept: step.result }),
    gridNotKept: step.rowCount !== undefined && step.result === undefined
  }));
}

/** The words of a step's status in the counts: "1 failed", "2 skipped". */
const STEP_COUNT_WORDS: Record<Exclude<SqlScriptStep['status'], 'success'>, string> = {
  error: 'failed',
  cancelled: 'stopped',
  unknown: 'with an unknown outcome',
  skipped: 'skipped',
  'rolled-back': 'rolled back'
};

/** The counts of a script's steps: "5 of 6 statements succeeded, 1 failed". */
export function scriptCountsText(steps: readonly ScriptStepRow[]): string {
  const succeeded = steps.filter((step) => step.status === 'success').length;
  const parts = [
    `${succeeded} of ${steps.length} ${steps.length === 1 ? 'statement' : 'statements'} succeeded`
  ];
  for (const [status, word] of Object.entries(STEP_COUNT_WORDS)) {
    const count = steps.filter((step) => step.status === status).length;
    if (count > 0) parts.push(`${count} ${word}`);
  }
  return parts.join(', ');
}

/** A tab of a script's result: Statements, or one kept grid with the statement that made it. */
export interface ScriptTab {
  id: string;
  label: string;
  /** The full name of the tab, for its tooltip. */
  title: string;
  /** The grid's place in `script.results`; absent for Statements. */
  kept?: number;
}

/** The tabs of a script's result: Statements first, then each kept grid in statement order. */
export function scriptTabsOf(result: SqlResult | null): ScriptTab[] {
  const steps = result?.script?.steps ?? [];
  const tabs: ScriptTab[] = [{ id: STATEMENTS_TAB, label: 'Statements', title: 'Statements' }];
  for (const step of steps) {
    if (step.result === undefined) continue;
    tabs.push({
      id: `result:${step.result}`,
      label: `Result ${step.result + 1}`,
      title: `Result ${step.result + 1}: statement ${step.index + 1}, ${step.command}`,
      kept: step.result
    });
  }
  return tabs;
}

/** The tab a script's result opens on: its first grid after a success, else Statements. */
export function defaultScriptTabOf(result: SqlResult): string {
  const first = result.script?.steps.find((step) => step.result !== undefined)?.result;
  return result.status === 'success' && first !== undefined ? `result:${first}` : STATEMENTS_TAB;
}
