/**
 * The result header's count and the pages of a result, pure. Split from the controller on its
 * seam: a count is a fact of the value, its type and the run's stats.
 */
import { ResultType } from '@renderer/results/values/resultTypes';

/** The count the header shows and the pages a pager has. */
export interface ResultPagination {
  documentCount: number;
  totalPages: number;
}

/**
 * The count of a result. `=== undefined`, not falsy: a `countDocuments` answering `0` and a
 * `findOne` resolving `null` are both ONE result.
 *
 * An explain is ONE document, which is not what the reader asked. `.explain()` resolves to a
 * single plan object, so the header would read `1 result` above a plan whose own readout says
 * `Returned 40`. `nReturned` is what the query returned: the run's stats, else the plan's own
 * count when the sidecar collected none, as for the toolbar's Explain, else the envelope.
 */
export function paginationOf(
  value: unknown,
  resultType: string,
  statsReturned: number | undefined,
  pageSize: number
): ResultPagination {
  if (value === undefined) return { documentCount: 0, totalPages: 1 };
  if (Array.isArray(value)) {
    return { documentCount: value.length, totalPages: Math.ceil(value.length / pageSize) };
  }
  const planStats =
    value !== null && typeof value === 'object'
      ? (value as { executionStats?: { nReturned?: unknown } }).executionStats
      : undefined;
  const returned =
    statsReturned ?? (typeof planStats?.nReturned === 'number' ? planStats.nReturned : undefined);
  if (resultType === ResultType.EXPLAIN_RESULT && returned !== undefined) {
    return { documentCount: returned, totalPages: 1 };
  }
  return { documentCount: 1, totalPages: 1 };
}
