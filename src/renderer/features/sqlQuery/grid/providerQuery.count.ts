/**
 * Count rows of a SQL read: on a click, the statement at the result's
 * place is counted as a read of its own, and the window bar says "of N" with the time it was
 * counted. The count belongs to the statement: its request revision and its place in the text, so
 * Next rows, Previous rows and Refresh Results keep it. An edit of
 * the text, or another statement, clears it.
 *
 * A sibling module of `providerQuery.grid.ts` (`.wiki/guides/client-architecture.md`).
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { RunPlacement } from '@renderer/workspace/providers/runSubmissions.types';
import type { SqlResult } from '@shared/providers/sql/sqlResult';

export interface RowCount {
  /** The count of the shown result's statement, or null until counted. */
  count: ReadSignal<{ count: string; countedAt: string } | null>;
  counting: ReadSignal<boolean>;
  countRows(): void;
}

/** One statement of the tab: its request revision and its place in that revision's text. */
const statementKey = (result: SqlResult): string | null =>
  result.statement && result.requestRevision !== undefined
    ? `${result.requestRevision}:${result.statement.sourceStartUtf16}:${result.statement.sourceEndUtf16}`
    : null;

/** What a failed count's toast says first. */
export const COUNT_FAILED_TITLE = 'The rows were not counted';

export function createRowCount(
  ctx: Ctx,
  inputs: {
    tabId: string;
    result: ReadSignal<SqlResult | null>;
    place: ReadSignal<RunPlacement | null>;
  }
): RowCount {
  const counted = signal<{ statement: string | null; count: string; countedAt: string } | null>(
    null
  );
  const counting = signal(false);
  // A count belongs to the statement it was counted for.
  const count = computed(() => {
    const one = counted.value;
    const result = inputs.result.value;
    return one && result && one.statement !== null && one.statement === statementKey(result)
      ? { count: one.count, countedAt: one.countedAt }
      : null;
  });
  return {
    count,
    counting,
    countRows(): void {
      const result = inputs.result.peek();
      const place = inputs.place.peek();
      if (!result || !place || counting.peek()) return;
      counting.set(true);
      ctx.deps.trpc.providerTabs.countRows
        .mutate({
          tabId: inputs.tabId,
          expectedRequestRevision: place.requestRevision,
          selectionStart: place.sourceStartUtf16,
          selectionEnd: place.sourceEndUtf16,
          operationId: crypto.randomUUID()
        })
        .then(
          (answer) => counted.set({ statement: statementKey(result), ...answer }),
          (error: unknown) =>
            ctx.deps.toast.error(COUNT_FAILED_TITLE, {
              detail: error instanceof Error ? error.message : String(error)
            })
        )
        .finally(() => counting.set(false));
    }
  };
}
