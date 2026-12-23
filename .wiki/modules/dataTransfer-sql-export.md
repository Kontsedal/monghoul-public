---
title: SQL export (a table, a database, a draft's query, a draft's loaded result)
type: module
covers:
  - src/sidecar/dataTransfer/export/partFile.ts @cefe43d9d9be
  - src/sidecar/dataTransfer/export/sqlTableExport.ts @c553f90ec8ab
  - src/sidecar/dataTransfer/export/sqlTableExportRouter.ts @80f16c3689f4
  - src/sidecar/dataTransfer/export/sqlQueryExport.ts @2796b46699ef
  - src/sidecar/dataTransfer/export/sqlQueryExportRoute.ts @a357b6a6d064
  - src/sidecar/dataTransfer/export/sqlRowWriters.ts @010f61615e3a
  - src/sidecar/dataTransfer/export/sqlResultExport.ts @05cde133bfce
  - src/sidecar/providers/sql/transfer/sqlTableReader.ts @05ac4f291c36
  - src/sidecar/providers/sql/transfer/sqlTableEntry.ts @2d68b5c55da0
  - src/sidecar/providers/postgresql/transfer/postgresqlTableExport.ts @c2498912e6fc
  - src/sidecar/providers/postgresql/statements/postgresqlFilterCheck.ts @dc22b4676331
  - src/sidecar/providers/clickhouse/transfer/clickhouseTableExport.ts @aae1a280b72b
  - src/sidecar/providers/clickhouse/statements/clickhouseFilterCheck.ts @10e99b0a41be
  - src/sidecar/providers/sqlite/transfer/sqliteTableExport.ts @1ca672488f79
  - src/shared/providers/sql/sqlTableStatements.ts @7aca44a13526
  - src/shared/providers/sql/sqlResultExport.ts @86554c2fb44b
  - src/shared/providers/sql/sqlRowLimit.ts @6ed62b47eddb
  - src/shared/providers/sql/sqlLimits.ts @82bd662bcdfd
  - src/renderer/features/sqlQuery/resultArea/providerReadResult.tsx @9584716f8c13
  - src/renderer/results/components/exportResultDropdown/exportResultDropdown.controller.ts @3ec33679f200
  - src/renderer/results/components/exportResultDropdown/exportResultDropdown.sql.ts @23cdc4b1acb4
  - src/renderer/features/modals/dataTransfer/exportDatabaseModal/exportDatabaseModal.controller.ts @16701a5442b0
edges:
  - {type: uses, target: dataTransfer.md}
  - {type: uses, target: providers.md}
  - {type: uses, target: sqlite.md}
  - {type: uses, target: clickhouse.md}
  - {type: uses, target: postgresql-reads.md}
  - {type: uses, target: operation-logs.md}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/export/__tests__/sqlTableExport.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/export/__tests__/sqlRowWriters.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/__tests__/sqlFilterCheck.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/sql/__tests__/sqlRowLimit.client.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/transfer/postgresqlTableExport.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/transfer/clickhouseTableExport.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/transfer/postgresqlQueryExport.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/transfer/clickhouseQueryExport.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/transfer/sqliteQueryExport.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/dataTransfer/sqlResultExport.integration.test.ts}
last_verified: 2026-12-23
confidence: high
---

# SQL export

This page covers the export of a PostgreSQL, ClickHouse or SQLite table, view or materialized
view to CSV, JSON or Excel. It also covers the export of a whole database to a folder, of every
row of a SQL draft's query, and of a draft's loaded result. The rules that all engines share
are on the hub [dataTransfer](dataTransfer.md).

The trap: the user's filter goes into the statement as text. Each filter passes `filterProblem`
and the engine's own reading before the server sees it, so a filter cannot close the wrapper's
bracket and add a UNION.

## Where the code is

| File | What it holds |
|---|---|
| `dataTransfer/export/sqlTableExportRouter.ts` | The routes `sqlExport.exportTable`, `exportDatabase`, `listTables` and `exportQuery`. |
| `dataTransfer/export/sqlTableExport.ts` | `writeTable`, `checkTableRead`, `startTableExport`, `startDatabaseExport`. |
| `dataTransfer/export/sqlQueryExportRoute.ts` | `checkQueryExport`: the checks of a query export before any file. |
| `dataTransfer/export/sqlQueryExport.ts` | `writeQuery` and `startSqlQueryExport`: the part file and its rename. |
| `dataTransfer/export/partFile.ts` | The part file of every export that has one: its path, its move and its removal. |
| `dataTransfer/export/sqlRowWriters.ts` | `createSqlRowSink`: the CSV, JSON and Excel writers. |
| `dataTransfer/export/sqlResultExport.ts` | `exportSqlResult`: a draft's loaded result to a file. |
| `providers/sql/transfer/sqlTableReader.ts` | The reader contract, `readSignal`, `ReadTimeLimitError`, `bytesCellsNotice`. |
| `shared/providers/sql/sqlTableStatements.ts` | `selectAllStatement` and `filterProblem`. |
| `shared/providers/sql/sqlLimits.ts` | The export's limits. |

`dataTransfer/` and `providers/` are under `src/sidecar/`, and `shared/` is `src/shared/`.

## Where the export runs

- The export runs in the sidecar, with no worker. The read is bound by the network, and a worker
  would need its own tunnel and its own secrets.
- The engine's reader runs the statement to its end and gives the rows in batches of 500
  (`SQL_EXPORT_BATCH_ROWS`). The writer writes each batch before the reader reads the next, with the
  stream's backpressure, so the memory holds one batch.
- SQLite's reader reads through a host cursor. Its rules are on [sqlite](sqlite.md).
- Each route resolves the profile's engine and reader (`sqlTableEntry`) before any file.
- A read-only profile exports, because nothing is written to the database.

## The statement and the filter

- `selectAllStatement` builds `SELECT * FROM <table>` from the locator in the engine's quoting.
  The filter goes inside `WHERE (` and `)` on lines of their own, so a trailing `--` comment cannot
  remove the bracket. There is no ORDER BY.
- `filterProblem` refuses a bracket that closes the wrapper's, an open bracket, string or quoted
  name, a `;`, a block comment and ClickHouse's `#` comment, with `FILTER_SHAPE_TEXT`. A `$tag$`
  string starts only where a token starts. SQLite has no dollar string.
- The reader's own `filterProblem` then reads the filter as the server does.
  `postgresqlFilterProblem` parses the whole statement, which must be one SELECT with no set
  operation and no lock. `clickhouseFilterProblem` reads the filter with ClickHouse's lexer.
- Before the grant is redeemed and before a file opens, `checkTableRead` runs the statement with
  `LIMIT 0`. A filter the server cannot parse, a table that is gone and a refused read answer the
  request with the server's text, and the window stays open.

## The deadline

- One deadline of 4 hours (`SQL_EXPORT_LIMIT_MS`) covers the lease, the read and the cleanup. A
  database export has one deadline for all its tables. When it passes, `readSignal` ends the read on
  the server with `ReadTimeLimitError`.
- One FETCH of a PostgreSQL table waits 60 seconds at most (`SQL_EXPORT_FETCH_MS`). A query export
  has only the deadline, because its first FETCH may sort or join every row.
- The server's own time limit is set from the time left, so it can end the read first. Near the
  deadline its timeout counts as the deadline (`isDeadlineTimeout`). An earlier cancel keeps the
  server's text.
- A ClickHouse error loses the statement's secret values before a refusal, a toast or the app log
  shows it (`withoutStatementSecrets`).

## The values

- CSV and Excel write the server's exact text (`delimitedField`, `excelCell`). CSV quotes a field
  that holds the delimiter, a line break or a quote, and writes NULL as an empty field. A CSV file
  starts with a BOM unless the user turns it off. Excel keeps a number it cannot hold exactly as
  text.
- JSON writes an array of objects or one object a line. A number keeps its text, a boolean is
  `true` or `false`, a JSON value is itself, and NaN and infinity are strings (`jsonValueText`).
- No value is cut.
- A ClickHouse value of bytes that are not UTF-8 is a bytes cell (`SqlExportValue`). CSV and Excel
  write `\x` and its hex. JSON writes `{"kind": "bytes", "hex", "originalBytes"}`. The read counts
  them in `bytesCells`. The export says so one time in its toast, with `bytesCellsNotice`.
- An Excel file refuses more than 1,048,575 rows (`EXCEL_MAX_DATA_ROWS`, `EXCEL_ROWS_TEXT`). The
  route refuses a row limit above it before the read.

## The writers

- A text file opens before the read. An open error, such as a folder that is gone, is kept and
  thrown by the next step. It does not become an uncaught error.
- An Excel write waits while the sheet's zip entry holds more than 4 MiB unread
  (`waitForSheetQueue`). The entry is a `readable-stream` 2.x PassThrough with no
  `writableLength`, so `queuedBytes` reads its state's `length`.
- A Stop or a failure tears the workbook down. The caller removes the file.

## The operation of a table export

- One `export` operation with the caller's ID, Stop, a toast and one log row whose target is the
  table's locator (`sqlActivityTarget`). A SQLite row names the profile only, because the log
  keeps no file path.
- With no row limit the operation has no total. `updateProgress` gets `null`, so the bar stays
  indeterminate and the text counts the rows.
- The file is written through its part file (`writeThroughPart`), so a Stop or a failure leaves the
  chosen name as it was.
- A read's notices, such as ClickHouse's `READONLY_VALUES_NOTICE`, go into the success toast.

## Refusals

- A ClickHouse dictionary is refused (`DICTIONARY_EXPORT_TEXT`), because its rows come from its
  source. Import into Table and Generate Data use the same text.
- A database locator is refused, and so is a PostgreSQL object that is not a relation.

## Export Database

- `listTables` reads the relations again, 2,000 at most (`SQL_EXPORT_MAX_TABLES`), and says when it
  cut the list.
- The route writes one file a table into the chosen folder, in name order, as one operation. The
  name is `schema.table` in PostgreSQL and `table` in ClickHouse and SQLite, through
  `fileNameOfCollection`. A compressed text file ends in `.gz`.
- With no choice it writes the tables only. The window starts with each view unchecked.
- A failed table names itself in the error, and its file goes. The finished files stay.
- The window's row label quotes a schema or a table name that holds a dot, a quote or white space,
  so two tables do not share a label.
- A SQLite file has one database, so its export names the profile.

## All rows of a draft's query

`sqlExport.exportQuery` exports every row of the query that a SQL draft's result ran.

- `checkQueryExport` checks before any file. It needs an open draft, else `NOT_FOUND`. It
  refuses a draft whose assistant's query waits for review with `UNDER_REVIEW_EXPORT_TEXT`.
- It needs the result on screen, else `RESULT_CHANGED_TEXT`. It needs the place of the result's
  statement, else `NO_PLACE_TEXT`, and the saved revision, else `QUERY_CHANGED_TEXT`.
- A tab with an open transaction is refused (`OPEN_TRANSACTION_EXPORT_TEXT`), because a new
  snapshot does not see the transaction.
- The engine plans the statement again with writes off. Only a read exports, else
  `READS_ONLY_TEXT`. An EXPLAIN is refused with `NOT_ROWS_TEXT`.
- `withoutRowLimit` removes the statement's own LIMIT, OFFSET and FETCH at bracket depth 0, as
  MongoDB's All matching drops `.limit()` and `.skip()`. A cap inside brackets and ClickHouse's
  `LIMIT n BY` stay. SQLite uses `withoutSqliteRowLimit`.
- The reader takes a `query` target: the draft's database, PostgreSQL's search path and bound
  values, or ClickHouse's `{name:Type}` values. PostgreSQL reads in one REPEATABLE READ READ ONLY
  snapshot, and ClickHouse with `readonly = 2`.
- The file is written as `<name>.<operation>.part` and renamed when it is whole, so a file at the
  chosen name stays until the new one is whole. A Stop after the last batch still ends the export
  before the rename.
- A whole file that cannot take its name stays as its part file (`PartKeptError`), and the error
  names it. Any other Stop or failure removes the part file.
- A JSON file refuses two columns of one name (`duplicateColumnText`).
- A TSV file is `format: 'csv'` with `csvDelimiter: '\t'`, and its title says TSV.

## Where the window offers All rows

- The export menu offers All rows for a current read that can run again (`exportAll`, set by
  `providerReadResult.tsx`). It offers none for a write or with an open transaction.
- A capped result asks "Export every row?" first. Then the save dialog opens, and the export runs
  in Operations, where the user can stop it.

## A draft's loaded result

- `export.exportSqlResult` writes the result a SQL draft shows. The sidecar reads it by the draft
  and its operation. It takes no rows from the window.
- A result that a later run replaced is refused (`RESULT_CHANGED_TEXT`). A result whose rows were
  not saved is refused (`ROWS_NOT_SAVED_TEXT`).
- A result with values cut at 1 MiB exports only after the user confirms (`CUT_VALUES_TEXT`,
  `acceptCut`), because the file holds only their start.
- `writeTabular` writes CSV, TSV, JSON or Excel. Its JSON is one object of `columns`, `rows` and
  `completeness`, not the table export's array of objects. TSV starts with the same BOM as CSV. A
  Redis console's table writes through it too.

## How to change the common things

- **Change an export limit.** Edit `src/shared/providers/sql/sqlLimits.ts`. Keep
  `EXCEL_MAX_DATA_ROWS` at the sheet's rows less the header.
- **Add a file format option.** Add it to `fileOptions` in `sqlTableExportRouter.ts`, to
  `SqlFileOptions`, and to the sink in `sqlRowWriters.ts`.
- **Add an engine.** Give it a `SqlTableReader` with `read`, `listTables`, `filterProblem` and
  `samplePlan`, and register it with the runtime's `sqlTableReaders`.
- **Prove a filter refusal.** Add a case to
  `src/sidecar/providers/__tests__/sqlFilterCheck.unit.test.ts`.

## Related

- [dataTransfer](dataTransfer.md): the map and the shared rules
- [dataTransfer-sql-import](dataTransfer-sql-import.md): the other direction
- [sqlite](sqlite.md): SQLite's reader and its host
- [clickhouse](clickhouse.md): the ClickHouse engine
- [postgresql-reads](postgresql-reads.md): PostgreSQL's reads
