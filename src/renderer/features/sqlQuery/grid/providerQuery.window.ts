/**
 * The last good window of a SQL read. When the read of a later window
 * fails or times out, the draft keeps the window it showed, with Previous rows and Next rows, and
 * the error shows in a strip above it, so one timeout never loses the pager. The window is this
 * window's memory only: after a restart the stored error shows alone.
 *
 * The kept window and the failed read are of one statement: the same request revision and the same
 * place in the text. Any other failure shows with no kept window.
 *
 * A sibling module of `providerQuery.controller.ts` (`.wiki/guides/client-architecture.md`).
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { UnavailableProviderResult } from '@shared/providers/providerTab';
import {
  isWriteResult,
  type ProviderError,
  type SqlResult,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import { type ResultOutcome, resultOutcome } from '../resultArea/providerQuery.result';

/**
 * The run request's window of a later window: its first row and its size, so a re-read reads the
 * same rows. A first window asks for neither.
 */
export const windowRequest = (
  result: SqlResult | null | undefined
): { rowOffset?: number; resultLimit?: number } =>
  result?.rowOffset ? { rowOffset: result.rowOffset, resultLimit: result.resultLimit } : {};

/** What a stopped window says over the kept one. */
const STOPPED_WINDOW: ProviderError = {
  code: 'CANCELLED',
  message: 'The read was stopped.',
  retryable: true
};

/** Whether two results ran one statement: its revision and its place in the text. */
export function sameStatement(kept: SqlResult, failed: SqlResult): boolean {
  return (
    kept.requestRevision === failed.requestRevision &&
    kept.statement?.sourceStartUtf16 === failed.statement?.sourceStartUtf16 &&
    kept.statement?.sourceEndUtf16 === failed.statement?.sourceEndUtf16
  );
}

/** The draft's outcome, with the last good window in place of a later window's failure. */
export function windowOutcome(
  ctx: Ctx,
  stored: ReadSignal<SqlResult | UnavailableProviderResult | undefined>
): ReadSignal<ResultOutcome> {
  const lastWindow = signal<SqlResult | null>(null);
  ctx.effect(() => {
    const result = stored.value;
    if (!result || 'unavailable' in result || result.status !== 'success') return;
    if (!isWriteResult(result) && tabularOf(result)) lastWindow.set(result);
  });
  return computed<ResultOutcome>(() => {
    const outcome = resultOutcome(stored.value);
    const kept = lastWindow.value;
    // A window that failed, timed out, lost its connection or was stopped.
    const failed =
      outcome.kind === 'error' ||
      outcome.kind === 'timeout' ||
      outcome.kind === 'interrupted' ||
      outcome.kind === 'cancelled';
    if (
      failed &&
      kept &&
      (outcome.result.rowOffset ?? 0) > 0 &&
      sameStatement(kept, outcome.result)
    ) {
      const { rowOffset = 0, resultLimit } = outcome.result;
      return {
        kind: 'success',
        result: kept,
        windowError: 'error' in outcome ? outcome.error : STOPPED_WINDOW,
        failedWindow: { rowOffset, resultLimit }
      };
    }
    return outcome;
  });
}
