/**
 * The result and source bounds every SQL engine shares.
 * PostgreSQL's own limits stay in `../postgresql/postgresqlLimits.ts`.
 */

/** The rows a read keeps: with paging, the rows of one window. */
export const SQL_RESULT_CAP = { min: 1, max: 10_000, default: 1_000 } as const;

/**
 * The first row of the deepest window, 0-based: beyond it the user adds a WHERE. MongoDB's Load
 * all uses the same number.
 */
export const SQL_PAGE_OFFSET_MAX = 10_000_000;

/**
 * The rows a window may skip on the client, for a ClickHouse user with `readonly = 1` that may not
 * set `offset`: past it the read refuses with words that say why.
 */
export const SQL_PAGE_SKIP_MAX_ROWS = 1_000_000;

/** A window past the first row of a write, which has no window. */
export const ONLY_READS_PAGE_TEXT = 'Only a read shows its rows in windows.';

const MIB = 1024 * 1024;

/** The UTF-8 JSON bytes of one result, its metadata included. */
export const SQL_RESULT_PAYLOAD_BYTES = 8 * MIB;
/** The UTF-8 bytes of one raw value before it is truncated. */
export const SQL_VALUE_BYTES = 1 * MIB;
/** The column descriptors of one result; more is `RESULT_METADATA_LIMIT`. */
export const SQL_MAX_COLUMNS = 4_096;
/** The UTF-8 bytes of the SQL source of one run. */
export const SQL_SOURCE_BYTES = 1 * MIB;

/**
 * The bound values of one request: the entries, one value's UTF-8 bytes, and all values' bytes.
 * Small, because a save sends the whole request while the user types, and because
 * ClickHouse takes the values in the URL.
 */
export const SQL_PARAMETERS_MAX = 100;
export const SQL_PARAMETER_BYTES = 16 * 1024;
export const SQL_PARAMETERS_BYTES = 64 * 1024;

/**
 * The time limit of one table export: longer than a run's, because an export reads the whole
 * table. A user's Stop ends it sooner.
 */
export const SQL_EXPORT_LIMIT_MS = 4 * 60 * 60 * 1000;
/** The time limit of one PostgreSQL FETCH of an export: a longer wait is a stuck server. */
export const SQL_EXPORT_FETCH_MS = 60_000;
/** The rows of one export batch: one FETCH, or the rows written before the next read. */
export const SQL_EXPORT_BATCH_ROWS = 500;
/** The tables Export Database lists; a larger database exports the first ones only. */
export const SQL_EXPORT_MAX_TABLES = 2_000;
/** The data rows of an Excel sheet: 1,048,576 rows less the header row. */
export const EXCEL_MAX_DATA_ROWS = 1_048_575;
/** The rows a SQL Schema Analysis samples at most. */
export const SQL_SCHEMA_MAX_ROWS = 100_000;
/** The bytes of a sample's values; the read stops there and reports it (MongoDB's 16 MiB). */
export const SQL_SCHEMA_MAX_BYTES = 16 * MIB;
/** The time limit of a sample read. */
export const SQL_SCHEMA_LIMIT_MS = 60_000;

/** The rows of one import batch: one INSERT, one transaction, one receipt. */
export const SQL_IMPORT_BATCH_ROWS = 500;
/** The bound values of one import batch: under PostgreSQL's 65,535 parameters of a statement. */
export const SQL_IMPORT_MAX_PARAMETERS = 60_000;
/** The UTF-8 bytes of one import batch's values; a batch closes before it passes them. */
export const SQL_IMPORT_BATCH_BYTES = 4 * MIB;
/** The UTF-8 bytes of one imported value. */
export const SQL_IMPORT_MAX_CELL_BYTES = 1 * MIB;
/** The time limit of one import (the export's): a user's Stop ends it sooner. */
export const SQL_IMPORT_LIMIT_MS = 4 * 60 * 60 * 1000;

/**
 * The time limit of a command that runs outside a transaction block: VACUUM FULL or a
 * CREATE INDEX CONCURRENTLY of a large table takes far longer than a query.
 */
export const SQL_MAINTENANCE_MS = 60 * 60_000;
