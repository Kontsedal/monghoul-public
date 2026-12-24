/**
 * The window of rows the SQL result grid shows: where its statement runs again, the pages of rows
 * around it, the row count, and Refresh.
 */
import { type Ctx, computed, type ReadSignal } from '@kontsedal/olas-core';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import type { RunPlacement } from '@renderer/workspace/providers/runSubmissions.types';
import { explainRequestOf } from '@renderer/workspace/providers/sql/sqlClientAdapters';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { isWriteResult, type SqlResult } from '@shared/providers/sql/sqlResult';
import { pagerOf, ROWS_PER_FETCH, type SqlPager } from '../providerGrid';
import { createRowCount } from '../providerQuery.count';
import { createRowsPerFetch } from '../providerQuery.rowsPerFetch';
import { sameStatement } from '../providerQuery.window';
import { createWindowFocus, type WindowFocusTarget } from '../providerQuery.windowFocus';

/**
 * The stored result's statement place in the same text revision, or null: none for a script step
 * or an Explain. A failed later window keeps the last good one's.
 */
export function storedPlaceOf(
  shown: SqlResult,
  tab: ProviderQueryTab | undefined
): RunPlacement | null {
  const { statement, requestRevision } = shown;
  const stored = tab?.result && 'operationId' in tab.result ? tab.result : null;
  const own = stored?.operationId === shown.operationId;
  const failedWindow =
    stored !== null &&
    stored.status !== 'success' &&
    (stored.rowOffset ?? 0) > 0 &&
    sameStatement(shown, stored);
  if (!tab || !(own || failedWindow)) return null;
  if (!statement || requestRevision !== tab.requestRevision) return null;
  const { sourceStartUtf16, sourceEndUtf16 } = statement;
  if (sourceEndUtf16 > tab.request.text.length || sourceStartUtf16 > sourceEndUtf16) return null;
  return {
    operationId: shown.operationId,
    executedText: tab.request.text.slice(sourceStartUtf16, sourceEndUtf16),
    sourceStartUtf16,
    sourceEndUtf16,
    prefixUtf16: 0,
    requestRevision
  };
}

/** The result and the tab's runs, as the window reads them. */
export interface GridWindowInputs {
  tabId: string;
  record: ReadSignal<ProviderQueryTab | undefined>;
  /** A success with a payload, or nothing; a non-SQL payload passes `signal(null)`. */
  result: ReadSignal<SqlResult | null>;
  /** The result is of an older request: no rerun of it. */
  previous: ReadSignal<boolean>;
  /** The tab's runs; absent for a table that no run makes, such as a Redis value. */
  runs?: RunSubmissions;
  /** The tab's run phase, which tells the window bar's focus when its read has ended. */
  phase?: ReadSignal<string>;
  /** Whether the tab is the window's current tab: a read that ends elsewhere keeps no focus intent. */
  isCurrentTab?: ReadSignal<boolean>;
}

export function createGridWindow(
  ctx: Ctx,
  inputs: GridWindowInputs,
  {
    endSort,
    saveResultLimit
  }: {
    /** The loaded-row sort ends once a new window runs. */
    endSort: () => void;
    saveResultLimit: (limit: number) => void;
  }
) {
  const { tabId, record, result, runs } = inputs;

  /** None for a write, which a rerun would repeat. */
  const rerunPlace = computed<RunPlacement | null>(() => {
    const shown = result.value;
    if (!shown || inputs.previous.value || isWriteResult(shown)) return null;
    const placement = runs?.placed.value.get(tabId);
    if (placement && placement.operationId === shown.operationId) return placement;
    return storedPlaceOf(shown, record.value);
  });

  /** The tab's Rows per fetch: the user's choice, not the shown window's size. */
  const { rowsPerFetch, choose: chooseRowsPerFetch } = createRowsPerFetch(ctx, { record, result });

  /** None for an Explain, which does not page. */
  const pager = computed<SqlPager | null>(() => {
    const place = rerunPlace.value;
    if (!result.value || !place || place.prefixUtf16 > 0) return null;
    return pagerOf(result.value, rowsPerFetch.value);
  });
  /** The window's first row, 0-based: the grid numbers its rows from it. */
  const rowOffset = computed(() => result.value?.rowOffset ?? 0);
  /** Count rows of the window's statement, on a click. */
  const rowCount = createRowCount(ctx, { tabId, result, place: rerunPlace });

  /** Where the focus goes back to after a window read. */
  const windowFocus = createWindowFocus(ctx, inputs.phase, inputs.isCurrentTab);
  /** One rerun at a time: the run state is set late, so a quick second click would send twice. */
  let rerunSending = false;
  /**
   * One window of the statement; the loaded-row sort ends. Pending grid changes are asked about
   * first.
   */
  function readWindow(
    offset: number,
    resultLimit: number,
    focus: WindowFocusTarget,
    onRan?: () => void
  ): void {
    const place = rerunPlace.peek();
    if (!place || rerunSending) return;
    windowFocus.request(focus);
    // The sort ends, and the size is kept, only once the window runs: a Cancel at the pending
    // changes' question changes nothing.
    rerun(
      {
        resultLimit,
        ...(offset > 0 ? { rowOffset: offset } : {}),
        statement: {
          startUtf16: place.sourceStartUtf16,
          endUtf16: place.sourceEndUtf16,
          requestRevision: place.requestRevision
        }
      },
      () => {
        endSort();
        onRan?.();
      }
    );
  }
  function rerun(request: Parameters<RunSubmissions['execute']>[1], onRan?: () => void): void {
    if (rerunSending || !runs) return;
    rerunSending = true;
    void runs
      .execute(tabId, request)
      .then((answer) => {
        if (answer === 'ran') onRan?.();
        // A read the user refused at the pending changes' question leaves no focus to restore.
        else windowFocus.clear();
      })
      .finally(() => {
        rerunSending = false;
      });
  }

  return {
    /** The result's statement can run again: a current read with a place. */
    rerunAvailable: computed(() => rerunPlace.value !== null),
    /** That read's placement, or null: click-to-filter changes its statement. */
    place: rerunPlace,
    /** The read's window, or null when the grid has none to page. */
    pager,
    rowOffset,
    count: rowCount.count,
    counting: rowCount.counting,
    countRows: rowCount.countRows,
    /** Next rows: the window right after this one, with the tab's Rows per fetch. */
    nextRows(): void {
      const window = pager.peek();
      if (window?.hasNext) readWindow(window.nextOffset, rowsPerFetch.peek(), 'next');
    },
    previousRows(): void {
      const window = pager.peek();
      if (window?.hasPrevious) readWindow(window.previousOffset, window.previousLimit, 'previous');
    },
    /** The tab's Rows per fetch, which the window bar shows. */
    rowsPerFetch,
    windowFocus,
    /** Reads the current window again with the new size. */
    setRowsPerFetch(limit: number): void {
      const window = pager.peek();
      if (!ROWS_PER_FETCH.includes(limit) || !window || rerunSending) return;
      readWindow(window.rowOffset, limit, 'rowsPerFetch', () => {
        chooseRowsPerFetch(limit);
        saveResultLimit(limit);
      });
    },
    /** Refresh results: the result's statement again with the same cap. */
    refresh(): void {
      const shown = result.peek();
      const place = rerunPlace.peek();
      if (!shown || !place) return;
      rerun({
        resultLimit: shown.resultLimit,
        // A window is read again from its own first row.
        ...(shown.rowOffset ? { rowOffset: shown.rowOffset } : {}),
        statement: {
          startUtf16: place.sourceStartUtf16,
          endUtf16: place.sourceEndUtf16,
          requestRevision: place.requestRevision
        },
        ...explainRequestOf(place)
      });
    }
  };
}
