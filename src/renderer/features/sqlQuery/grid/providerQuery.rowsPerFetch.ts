/**
 * The Rows per fetch of a SQL draft: the user's choice, which the window bar
 * shows and Next rows reads with. It is not the shown window's size: Previous rows can read a
 * shorter window, the rows before the shown one, and the choice stays after it.
 *
 * A sibling module of `providerQuery.grid.ts` (`.wiki/guides/client-architecture.md`).
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { PROVIDER_TAB_RESULT_LIMIT, type ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlResult } from '@shared/providers/sql/sqlResult';

export function createRowsPerFetch(
  ctx: Ctx,
  inputs: {
    record: ReadSignal<ProviderQueryTab | undefined>;
    result: ReadSignal<SqlResult | null>;
  }
) {
  const { record, result } = inputs;
  const local = signal<number | undefined>(undefined);
  // A change of the stored choice answers from here on: this window's own save coming back, or
  // another window's later choice.
  let lastStored = record.peek()?.resultLimit;
  ctx.effect(() => {
    const stored = record.value?.resultLimit;
    if (stored === lastStored) return;
    lastStored = stored;
    local.set(undefined);
  });
  return {
    /**
     * This window's choice at once, the stored one otherwise. A grid with no tab record (a Redis
     * value or console) takes its result's size.
     */
    rowsPerFetch: computed(
      () =>
        local.value ??
        record.value?.resultLimit ??
        result.value?.resultLimit ??
        PROVIDER_TAB_RESULT_LIMIT
    ),
    /** The user chose `limit`: the bar shows it before the save comes back. */
    choose(limit: number): void {
      local.set(limit);
    }
  };
}
