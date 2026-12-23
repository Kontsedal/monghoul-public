/**
 * The tables, views and materialized views Export Database offers for a SQL database: a fresh
 * bounded catalog read on the server (`sqlExport.listTables`), because the
 * sidebar's cache can miss a schema the user never opened. No invalidator: the window reads it
 * when it opens and the entry goes stale at once.
 */
import { defineQuery } from '@kontsedal/olas-core';

export interface SqlExportTableRow {
  /** The PostgreSQL schema; null in ClickHouse. */
  schema: string | null;
  name: string;
  /** `table`, `view`, `materialized-view` or `foreign-table`. */
  kind: string;
}

export const sqlExportTablesQuery = defineQuery({
  id: 'sqlExport.listTables',
  key: (connectionId: string, database: string) => [connectionId, database],
  fetcher: (
    { signal, deps },
    connectionId: string,
    database: string
  ): Promise<{ tables: SqlExportTableRow[]; capped: boolean }> =>
    deps.trpc.sqlExport.listTables.query({ connectionId, database }, { signal }),
  staleTime: 0,
  structuralShare: true
});
