/**
 * How a SQL table's Schema Analysis drew its sample. A file with no import,
 * so `connectionTypes.ts` can hold it in `CollectionSchema` with no import cycle.
 */

/** How the sample was drawn. */
export interface SqlSampling {
  /**
   * `tablesample`: PostgreSQL's `TABLESAMPLE SYSTEM` (whole pages); `sample`: ClickHouse's
   * `SAMPLE` on its sampling key; `random`: SQLite's `ORDER BY random()` over the whole table;
   * `first-rows`: `LIMIT` alone, the first rows in the server's order, which can be biased.
   */
  method: 'tablesample' | 'sample' | 'random' | 'first-rows';
  /** The percent of pages `TABLESAMPLE` read. */
  percent?: number;
  /** The read stopped at the byte bound before the row count. */
  stoppedAtBytes?: true;
}
