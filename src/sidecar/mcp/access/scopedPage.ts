/**
 * Pagination that survives the access scope. The listings paginate in SQL and the scope filters the
 * returned page, so a restricted scope would give a short or empty page while more matching rows
 * exist, and an AI reads a short page as the end. So this walks source pages, keeping what the
 * scope allows, until `limit` is met or a short page marks the source's end. It holds the kept rows
 * and one page at a time. `offset` counts in-scope rows. `tab_search` always uses it; the other
 * listings only under a restricted scope.
 */

/** Never fetch less than this per round trip; a hostile scope costs trips, not correctness. */
const MIN_WINDOW = 100;

export async function scopedPage<T>(opts: {
  /** Reads one window from the source, in the source's own order. */
  fetchWindow: (window: { limit: number; offset: number }) => Promise<T[]>;
  /** Drops the rows the scope does not reach — normally `scope.filterRows`. */
  keep: (rows: T[]) => T[];
  limit: number;
  offset?: number;
}): Promise<T[]> {
  const { fetchWindow, keep, limit } = opts;
  const offset = opts.offset ?? 0;
  if (limit <= 0) return [];

  const windowSize = Math.max(limit + offset, MIN_WINDOW);
  const out: T[] = [];
  let sourceOffset = 0;
  let skipped = 0;

  for (;;) {
    const page = await fetchWindow({ limit: windowSize, offset: sourceOffset });
    for (const row of keep(page)) {
      if (skipped < offset) {
        skipped++;
        continue;
      }
      out.push(row);
      if (out.length === limit) return out;
    }
    if (page.length < windowSize) return out;
    sourceOffset += page.length;
  }
}
