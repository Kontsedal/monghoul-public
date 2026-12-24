/**
 * The words of click-to-filter: the refusals of its rows. A module of its own, so
 * the planning (`providerQuery.filterPlan.ts`, loaded on demand) and the menu shell share them.
 */

/** The longest statement click-to-filter changes. */
export const FILTER_STATEMENT_MAX = 64 * 1024;

export const NO_PLACE_TEXT =
  'Only the current result of a read can be filtered. Run the query again.';
export const RUN_ON_TEXT = 'A run is on.';
export const QUERY_CHANGED_TEXT = 'The query changed since this result. Run it again, then filter.';
export const LONG_STATEMENT_TEXT = 'The statement is too long to change here.';
export const GONE_TEXT = 'This result is gone. Run the query again.';
export const NO_EDITOR_TEXT = 'The query editor of this tab is not open in this window.';
export const LOADING_TEXT = 'Click-to-filter is loading. Open the menu again.';

export type FilterAction = 'filter' | 'exclude' | 'sortAsc' | 'sortDesc';

/** A cell or a header of the result a menu opened on. */
export interface FilterTarget {
  operationId: string;
  columnId: string;
  /** A cell's row; absent for a header. */
  rowIndex?: number;
}
