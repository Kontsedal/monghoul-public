/**
 * What Run takes on a SQL draft, and its button's words. Pure. A selection: `Run selection`. Two
 * statements or more and no selection: the statement at the caret by the sidecar's rule
 * (`statementUnderCaret`), `Run statement` (also above the band limit, since the sidecar picks at
 * any count). Otherwise `Run`. The words follow the last analysis, so they can lag one analysis but
 * never flicker to `Run` while typing.
 */

import type { SqlOffsets, SqlStatementMark } from '@renderer/platform/services/platform';
import type { SqlAnalysis } from '@shared/providers/sql/sqlAnalysis';
import { semicolonText, statementUnderCaret } from '@shared/providers/sql/statementPick';

export type RunTarget =
  | { kind: 'selection' }
  | { kind: 'statement'; startUtf16: number; endUtf16: number }
  | { kind: 'whole' };

/** The statements an analysis found, as the editor and the toolbar keep them. */
export function statementsOf(analysis: SqlAnalysis, text: string): SqlStatementMark[] {
  return analysis.statements.map((statement) => ({
    startUtf16: statement.startUtf16,
    endUtf16: statement.endUtf16,
    allowed: statement.allowed,
    semicolon: text[statement.endUtf16] === ';',
    write: statement.statementClass === 'dml' || statement.statementClass === 'ddl'
  }));
}

/** The selection's range, or undefined with no selection: Run then takes the whole text. */
export function selectionRange(
  offsets: SqlOffsets | undefined
): { startUtf16: number; endUtf16: number } | undefined {
  if (!offsets || offsets.selectionStart === offsets.selectionEnd) return undefined;
  return {
    startUtf16: Math.min(offsets.selectionStart, offsets.selectionEnd),
    endUtf16: Math.max(offsets.selectionStart, offsets.selectionEnd)
  };
}

/** Whether a statement of `range` writes; with no range, of the whole text. */
export function writesIn(
  statements: readonly SqlStatementMark[] | null,
  range: { startUtf16: number; endUtf16: number } | undefined
): boolean {
  return (statements ?? []).some(
    (statement) =>
      statement.write === true &&
      (range === undefined ||
        (statement.startUtf16 < range.endUtf16 && statement.endUtf16 > range.startUtf16))
  );
}

/** What Run takes now. */
export function runTargetOf(
  offsets: SqlOffsets | undefined,
  statements: readonly SqlStatementMark[] | null
): RunTarget {
  if (offsets && offsets.selectionStart !== offsets.selectionEnd) return { kind: 'selection' };
  if (!statements || statements.length < 2) return { kind: 'whole' };
  const picked = statementUnderCaret(
    semicolonText(statements),
    statements,
    offsets?.cursorOffset ?? 0
  );
  return picked
    ? { kind: 'statement', startUtf16: picked.startUtf16, endUtf16: picked.endUtf16 }
    : { kind: 'whole' };
}

/** The button's words for a target. */
export function runLabelOf(target: RunTarget): 'Run' | 'Run statement' | 'Run selection' {
  if (target.kind === 'selection') return 'Run selection';
  return target.kind === 'statement' ? 'Run statement' : 'Run';
}
