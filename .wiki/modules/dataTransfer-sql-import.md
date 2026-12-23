---
title: SQL import (Import into Table for PostgreSQL, ClickHouse and SQLite)
type: module
covers:
  - src/sidecar/dataTransfer/import/sqlTableImportRouter.ts @d7ca3dfc3ec2
  - src/sidecar/dataTransfer/import/sqlTableImport.ts @ba2620670259
  - src/sidecar/dataTransfer/import/sqlImportFile.ts @653d6f953d21
  - src/sidecar/dataTransfer/sqlBatchRun.ts @337d70f79f21
  - src/sidecar/dataTransfer/import/jsonValueStream.ts @281ad9235cc3
  - src/sidecar/providers/sql/transfer/sqlTableWriter.ts @61f3ad4098a6
  - src/sidecar/providers/postgresql/transfer/postgresqlTableImport.ts @408a3256092f
  - src/sidecar/providers/postgresql/transfer/postgresqlImportStatements.ts @612e57f310b1
  - src/sidecar/providers/postgresql/transfer/postgresqlImportExecutor.ts @7676f4dd9636
  - src/sidecar/providers/clickhouse/transfer/clickhouseTableImport.ts @e71fb869dc06
  - src/sidecar/providers/clickhouse/transfer/clickhouseImportStatements.ts @d23db13a2779
  - src/sidecar/providers/clickhouse/transfer/clickhouseImportExecutor.ts @1dc7e1845522
  - src/sidecar/providers/clickhouse/writes/clickhouseTimeRange.ts @59ee8fefb9ed
  - src/sidecar/providers/sqlite/transfer/sqliteTableImport.ts @afaf748b2dd0
  - src/sidecar/providers/sqlite/transfer/sqliteImportExecutor.ts @b1087cb611a9
  - src/shared/providers/sql/sqlTableImport.ts @49b4a9124061
  - src/shared/providers/sql/sqlLimits.ts @82bd662bcdfd
  - src/renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.sql.ts @716bf4cd03ef
  - src/renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.controller.ts @06db9a5fb5b0
edges:
  - {type: uses, target: dataTransfer.md}
  - {type: uses, target: dataTransfer-sql-generate.md}
  - {type: uses, target: providers.md}
  - {type: uses, target: postgresql-edits.md}
  - {type: uses, target: clickhouse.md}
  - {type: uses, target: sqlite.md}
  - {type: uses, target: write-protection.md}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/import/__tests__/sqlTableImport.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/import/__tests__/sqlImportFile.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/__tests__/sqlBatchRun.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/sql/__tests__/sqlTableImport.client.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/transfer/__tests__/postgresqlImportStatements.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/transfer/__tests__/clickhouseImportStatements.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/transfer/__tests__/clickhouseTableImport.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/sqlite/transfer/__tests__/sqliteTableImport.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/transfer/postgresqlTableImport.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/transfer/postgresqlImportEdges.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/transfer/clickhouseTableImport.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/transfer/sqliteTableImport.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/modals/dataTransfer/importIntoCollectionModal/__tests__/importIntoCollectionModal.sql.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# SQL import

This page covers Import into Table: a CSV, JSON or Excel file into a PostgreSQL, ClickHouse or
SQLite table. The routes, the file reader and the batch loop are the same for each engine, and
each engine has its own writer. Generate Data writes through the same loop and writers, on
[dataTransfer-sql-generate](dataTransfer-sql-generate.md).

The trap: the server's text and a CSV parser's text can quote a value of the user's file. Only the
windows' toast gets that text. The operation's failure text, the log row and an assistant's view
keep the place, the counts and the code.

## Where the code is

| File | What it holds |
|---|---|
| `dataTransfer/import/sqlTableImportRouter.ts` | The routes `sqlImport.preview`, `prepare` and `start`. |
| `dataTransfer/import/sqlTableImport.ts` | `startTableImport`: one `import` operation. |
| `dataTransfer/import/sqlImportFile.ts` | `openSqlImportFile`: the file as one stream of text rows. |
| `dataTransfer/sqlBatchRun.ts` | `runSqlBatches`, `SqlBatchStop` and `SqlBatchTally`. |
| `providers/sql/transfer/sqlTableWriter.ts` | The writer contract each engine implements. |
| `providers/postgresql/transfer/postgresqlImportStatements.ts` | PostgreSQL's INSERT, its transaction body and the search for a refused row. |
| `providers/clickhouse/transfer/clickhouseTableImport.ts` | ClickHouse's writer, `IMPORT_SETTINGS`, the count check. |
| `providers/clickhouse/transfer/clickhouseImportStatements.ts` | ClickHouse's value checks and the TabSeparated body. |
| `providers/sqlite/transfer/sqliteTableImport.ts` | SQLite's writer. |
| `shared/providers/sql/sqlTableImport.ts` | `SqlImportTable`, `mappingProblem`, `suggestMapping`, `importBatchRows`, the texts. |

`dataTransfer/` and `providers/` are under `src/sidecar/`, and `shared/` is `src/shared/`.

## The window

- Import into Table on a table's tree row opens MongoDB's import window
  (`import-into-collection`) with a `sql` prop. Its SQL part is `importIntoCollectionModal.sql.ts`.
- The window reads a preview after a file pick and holds the column map. It keeps the user's map
  when a file option is read again.
- While the review runs and while the import runs (`inputsLocked`), the file, its options, the map
  and the NULL box do not change, and Start sends what the click saw. Start is off while the
  review and the confirm are open, so one click runs one import.
- A close during the review aborts it, and its answer starts nothing.
- A file with no row after its header shows no sample.
- A cover keeps the form and the run (`coveredLongTask`).

## The routes

The routes reach an engine only through the writer contract (`SqlTableWriter`). Each one resolves
the profile's engine and writer before any file or catalog read.

- The target is a table only (`IMPORT_TABLE_ONLY_TEXT`). A PostgreSQL system schema, a ClickHouse
  system database and SQLite's own `sqlite_` tables are refused.
- **`preview`** reads the table's live catalog and the file's fields and first 20 rows
  (`SQL_IMPORT_SAMPLE_ROWS`). It answers the default map: the same name, else the same name in any
  case. A read-only profile may preview.
- **`prepare`** is the review. The writer's statement for the strategy and the mapped columns (one
  row of NULLs, or the clear of the table) is planned with the draft's validator. Its token binds
  the strategy, the table and a digest of the columns (`import:` subject).
- The window shows MongoDB's confirm only for a reason or a write-protected connection. `start`
  takes the token in each case.
- **`start`** checks again in order. It checks the table, the engine, that the engine runs writes,
  the profile and read-only. Then it checks the live catalog against the preview's fingerprint
  (`IMPORT_TABLE_CHANGED_TEXT`), `mappingProblem`, the token, then the file.
- `mappingProblem` is the check that the window and the sidecar both ask. It refuses an empty map,
  an unknown column, a refused column, a column mapped twice and a required column left out. For an
  upsert it also refuses a table with no primary key or a key column left out. A strategy that the
  engine turned off for the table (`upsertDisabled`, `clearDisabled`) is refused first.

## The file

- **CSV** is parsed with no type casting, so `007` stays `007`. A row's place is `line N`, its
  first line, also after a quoted new line and empty lines. A quoted CRLF counts as one line.
- A line of only spaces and tabs is skipped as an empty line. A quoted empty or blank cell, such
  as `""`, is a value. The parser's `raw` record text tells the two apart.
- An unclosed quote names the first line of its record. A file with no header has `field1`,
  `field2` and so on. A repeated header name gets ` #2`, a name no other header has.
- An empty cell is NULL when `nullEmpty` is on, else the empty text.
- **JSON** is an array or a sequence of objects. Its place is `record N`, because a stream of
  values has no lines. The fields are the keys of the first 100 records.
- A JSON number keeps its exact text through Bun's `JSON.rawJSON`, so an int8 or a numeric above
  2^53 loses no digit. An object or a list is its JSON text, which only a json or jsonb column
  takes.
- A JSON string is a `{ jsonString }` cell. A json or jsonb column takes it as a JSON string, and
  each other column takes its text (`plainCell`).
- **Excel** is the first sheet, `.xlsx` only, and its place is `row N`. A date is its ISO text and
  a formula its result.

## Bounds

- One CSV record holds 4 MiB at most (`max_record_size`), so an unclosed quote fails early.
- One JSON record holds as many characters at most (`maxValueChars`, `JsonValueTooLargeError`). The
  scanner checks while it reads, so a huge value is not read whole.
- One value holds 1 MiB at most (`SQL_IMPORT_MAX_CELL_BYTES`).
- An Excel file holds 64 MB at most, because ExcelJS reads the whole workbook.
- One import runs 4 hours at most (`SQL_IMPORT_LIMIT_MS`). A Stop ends it sooner.

## The batch loop

- `runSqlBatches` takes the rows from a lazy source, one at a time, so the memory holds one batch
  of a large file and not the file. Generate Data shares the loop.
- A batch closes at the writer's `batchRows`, else at `importBatchRows`, or at 4 MiB of values
  (`SQL_IMPORT_BATCH_BYTES`). `importBatchRows` is 500 rows, fewer for a wide table, so a batch
  keeps 60,000 parameters at most.
- Each batch is one write with its receipt, named `<id>-b<n>`. The coordinator runs it as kind
  `table-import-batch`, owned by the import, with `activity: 'none'`, so it makes no log row of its
  own.
- A batch run is `ephemeral`: it keeps no outcome and frees its run identity when it settles, so a
  long file fills no registry. Its receipt answers a repeat.
- A batch's result has the command `TABLE_IMPORT_COMMAND`, so the log and an assistant see the
  code only.
- Clear table, then insert clears the table in the first batch. An empty file with Clear table
  stops with `IMPORT_EMPTY_CLEAR_TEXT` and clears nothing.

## A stop

- The loop stops at the first batch that the writer or the server refuses, and reads no more rows.
  The batch that holds the row rolled back.
- The text is `Stopped at line N of <file>`, with what was saved before it. The user can fix the
  file and import the rest.
- `SqlBatchStop` holds `message`, which goes to the toast, and `logText`, which names no value and
  goes to the operation and the log row. A refused value of the writer's own check is safe to log.
- A Stop takes effect between batches. A batch in flight commits or rolls back as a whole.
- A batch whose outcome is unknown stops the import with "may or may not be saved".
- The windows hear `providerData:changed` once, through `writer.afterImport`, when a batch
  committed or an outcome is unknown. They hear it also after a stop or a failure.
- The success toast adds the writer's notes, each one time (`withNotes`).

## PostgreSQL

- `describe` reads the grid's catalog (`readEditCatalog`). It refuses a table with rewrite rules
  (`IMPORT_TABLE_RULES_TEXT`), because an INSERT rule can send the rows to another table and ON
  CONFLICT refuses such a table.
- A deferrable primary key sets `upsertDisabled` (`DEFERRABLE_KEY_UPSERT_TEXT`), because ON
  CONFLICT takes no deferrable key.
- One batch is one `INSERT ... VALUES` with each value a bound text parameter cast to its column's
  type. A value too long for its column is refused at its line, as the grid does. It is not cut.
- An upsert adds `ON CONFLICT (<key>) DO UPDATE SET` the mapped columns, or `DO NOTHING` when only
  key columns are mapped.
- The transaction body pins `search_path` to `pg_catalog, pg_temp`, takes ROW EXCLUSIVE, and
  compares the catalog fingerprint again under the lock.
- Clear table runs in the first batch's transaction. `TRUNCATE TABLE ONLY` keeps an inheritance
  child's rows. A partitioned table takes the plain `TRUNCATE TABLE`.
- When the server refuses the INSERT, the body goes back to its savepoint, and `firstRefusedRow`
  sends the rows in halves, each part under a savepoint. A batch of 500 rows takes about 10
  savepoints, not 500.
- An upsert refused with `21000` asks the server which key repeats an earlier row
  (`repeatedKeyRow`). The server casts each key text, so `1` and `01` of an integer key are one
  key.
- When the search ends at the first row, the body sends an INSERT of no row
  (`emptyImportStatement`). A statement trigger fires for it too, so a failure there names the
  batch and not its first row.

## ClickHouse

- `describe` reads `system.tables` and `system.columns`. It refuses a view, a materialized view, a
  dictionary and an engine outside `IMPORT_ENGINES`: the MergeTree family, Memory, Log, TinyLog and
  StripeLog. Another engine, such as Buffer, answers before it stores the data.
- A MATERIALIZED, ALIAS or EPHEMERAL column and an aggregate state column take no value. A
  DEFAULT column may stay out of the map. The sorting key is the window's key.
- ClickHouse has no upsert (`CLICKHOUSE_UPSERT_TEXT`), and `mappingProblem` says so first.
- A batch is 5,000 rows (`CLICKHOUSE_IMPORT_BATCH_ROWS`), so a file makes few data parts.
- The writer checks each value by its type text before it sends anything. It checks an integer's
  width and sign with no leading zero, a Decimal's scale, a Date's range, the basic DateTime
  form, Enum names, UUID and IP. NULL goes only into a Nullable column. An IPv4 part with a
  leading zero is refused.
- The writer refuses a value that the server would store changed with no error. That is a
  DateTime or DateTime64 out of its range in its zone, as `clickhouseTimeRange.ts` reads it. It is
  also a local time that a clock change skips, a float that overflows or underflows, and an IPv6
  zone.
- An Array, Map, Tuple, Nested, Variant, Dynamic, JSON or geo column is refused in the map. The
  server reads such a field with its own rules, so a backslash in it is doubled.
- `INSERT INTO ... FORMAT TabSeparated` goes in the URL and the rows are the body. The review plans
  the `VALUES (NULL, ...)` form, because the classifier refuses `FORMAT`.
- `IMPORT_SETTINGS` pins each input setting that changes what the reader reads, because a server
  user's profile can set them and the URL's settings win. A server with no `input_format` setting
  answers 115, and the writer sends again without it (`NEWER_SETTINGS`).
- A server error of an INSERT is `unknown`, so the import says the batch "may or may not be
  saved". A parse error names its row as `(at row N)`, and the toast names that line.
- A committed batch counts the rows sent, because `written_rows` also counts what a materialized
  view wrote. For a table that no view reads, a `written_rows` that differs from the rows sent
  makes the batch `unknown` (`IMPORT_COUNT_TEXT`).
- The server drops a row past the table's TTL at the insert and still counts it. A committed batch
  of a table with a TTL carries the note `IMPORT_TTL_TEXT`.
- Clear table is two requests and two receipts: the TRUNCATE under `<batch>:clear`, then the
  INSERT. A refused value stops the import before the TRUNCATE, so the table keeps its rows.
- A failed TRUNCATE ends the batch with "The table was not cleared:" and the server's text, marked
  `namesNoValue`, because the TRUNCATE sends no value of the file.
- After a committed clear the writer tells the windows at once, because a failed INSERT then
  commits nothing.
- An INSERT stopped before its send says "The table was cleared and no row was written."
- After the import's own Stop, a cancelled batch whose clear went through sends the toast "Import
  into <table> stopped: ..." beside the operation's cancel toast.

## SQLite

- `describe` reads the table's facts on a host. A view is refused. A generated column and a virtual
  table's hidden column take no value. A rowid alias may stay out of the map.
- A table with no declared primary key, or a virtual table, has no upsert. A table has no Clear
  table (`clearDisabled`) when a foreign key of another table that holds rows names it, because its
  DELETE could change those rows.
- An upsert that maps only key columns sets the first key column to itself, so a row that is there
  still counts.
- A batch is one transaction in one host, and Clear table is a `DELETE` in the first batch.
- Most values go as text, so the column's affinity decides how SQLite stores them.
  `sqliteImportValue` holds the exceptions: a plain number for a column with no type or `ANY`, the
  exported bytes of a BLOB, and `true` or `false` for a BOOL column. The rest of SQLite's rules are
  on [sqlite](sqlite.md).

## How to change the common things

- **Change a batch bound.** Edit `src/shared/providers/sql/sqlLimits.ts`. ClickHouse's size is
  `CLICKHOUSE_IMPORT_BATCH_ROWS` in its writer.
- **Add a map rule.** Add it to `mappingProblem`, so the window and the sidecar refuse it, and add
  a case to `src/shared/providers/sql/__tests__/sqlTableImport.client.test.ts`.
- **Add an engine.** Implement `SqlTableWriter`: `describe`, `reviewStatement`, `writeBatch` and
  `afterImport`. Register it with the runtime's `sqlTableWriters`.
- **Pin a ClickHouse setting.** Add it to `IMPORT_SETTINGS`. A setting that an older server lacks
  goes in `NEWER_SETTINGS` in `clickhouseWrites.ts`.

## Related

- [dataTransfer](dataTransfer.md): the map and the shared rules
- [dataTransfer-sql-generate](dataTransfer-sql-generate.md): the other user of the loop
- [postgresql-edits](postgresql-edits.md): the grid's catalog and value codec
- [write-protection](write-protection.md): the review and the confirm
