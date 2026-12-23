---
title: SQLite data tools (export, import, Generate Data, Schema, the Database Map and MCP)
type: module
covers:
  - src/sidecar/providers/sqlite/transfer/sqliteTableExport.ts @1ca672488f79
  - src/sidecar/providers/sqlite/transfer/sqliteTableImport.ts @afaf748b2dd0
  - src/sidecar/providers/sqlite/transfer/sqliteImportExecutor.ts @b1087cb611a9
  - src/sidecar/providers/sqlite/host/sqliteHostEdits.ts @bc33de69e1bb
  - src/sidecar/providers/sqlite/transfer/sqliteGenerateFacts.ts @31813568a792
  - src/shared/providers/sqlite/sqliteRowLimit.ts @41a5b3840627
  - src/sidecar/databaseMap/sql/sqliteMap.ts @2ad6721662a4
  - src/sidecar/databaseMap/sql/sqliteMapProvider.ts @9116d36dbdfd
  - src/sidecar/providers/sqlite/catalog/sqliteMapCatalog.ts @03c7c2fe60f9
  - src/sidecar/providers/sqlite/run/sqlitePathGuard.ts @0d2983bf873d
  - src/sidecar/mcp/tools/browsing/sqliteBrowsing.ts @e912cb2615a9
  - src/sidecar/providers/sqlite/run/sqliteResultSource.ts @c35720a469c4
  - src/shared/providers/sqlite/sqliteQuote.ts @73b63d586dd1
  - src/shared/providers/sqlite/sqliteRequest.ts @2b0bcd891416
  - src/renderer/features/sidebar/menu/sidebar.sqliteMenu.ts @58aa20ff57cc
  - src/renderer/features/sidebar/menu/sidebar.sqliteMenuActions.ts @5dc5a46379ed
edges:
  - {type: uses, target: sqlite.md}
  - {type: related, target: sqlite-writes.md}
  - {type: related, target: providers.md}
  - {type: related, target: dataTransfer.md}
  - {type: related, target: database-map.md}
  - {type: related, target: mcp.md}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/transfer/sqliteTableExport.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/transfer/sqliteTableImport.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/transfer/sqliteGenerate.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/transfer/sqliteQueryExport.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/catalog/sqliteSchema.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/catalog/sqliteMap.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/sqliteMcp.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/sqliteDemo.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/sqlite/run/__tests__/sqlitePathGuard.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/sqlite/run/__tests__/sqliteResultSource.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/databaseMap/sql/__tests__/sqliteMap.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# SQLite data tools

This page covers the tools that read or fill a SQLite file beside a query. They are the exports,
Import into Table, Generate Data, Schema Analysis, the Database Map and an assistant's access
over MCP. The page also holds result reference links, filter by value and the demo file. Each
tool is SQLite's engine half of a shared SQL route, and the windows are MongoDB's.

The trap: SQLite stores a value of any class in any column. Each tool binds a value as text and
lets the column's affinity convert it, except where a rule below keeps the class. A change that
binds a typed value in one tool makes that tool disagree with the grid and the other tools.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/sqlite/transfer/sqliteTableExport.ts` | `sqliteTableReader`: the cursor read, `listTables`, `samplePlan`, the filter check. |
| `src/sidecar/providers/sqlite/transfer/sqliteTableImport.ts` | `sqliteTableWriter`: `describe`, `writeBatch`, `generationFacts`, the value rules. |
| `src/sidecar/providers/sqlite/transfer/sqliteImportExecutor.ts` | `createSqliteImportExecutor` and the stored batches. |
| `src/sidecar/providers/sqlite/host/sqliteHostEdits.ts` | The host's `importRows` and the Clear table check. |
| `src/sidecar/providers/sqlite/transfer/sqliteGenerateFacts.ts` | `sqliteValueTypeOf` and `readSqliteGenerationFacts`. |
| `src/shared/providers/sqlite/sqliteRowLimit.ts` | `withoutSqliteRowLimit`, for All rows. |
| `src/sidecar/databaseMap/sql/sqliteMap.ts` | The map's nodes, lines, gaps and the one finding. Pure. |
| `src/sidecar/providers/sqlite/catalog/sqliteMapCatalog.ts` | The host reads of the map: `readMap`, `readRow`, `checkLine`. |
| `src/sidecar/databaseMap/sql/sqliteMapProvider.ts` | `sqliteMapOf` and `sqliteUnknownOf`. |
| `src/sidecar/providers/sqlite/run/sqlitePathGuard.ts` | The guard and the scrub that keep the file's path from an assistant. |
| `src/sidecar/mcp/tools/browsing/sqliteBrowsing.ts` | `resource_list` and `resource_describe` for SQLite. |
| `src/sidecar/providers/sqlite/run/sqliteResultSource.ts` | `sqliteColumnSources`, for the reference links. |

## Where the tools open

- A table's tree row has Import into Table and Generate Data. A pin has neither.
- A table, a view and their pins have Export Table and Schema. An index and a trigger have none.
- The root has Export Database and Database Map.
- Each window opens on `dbName: 'main'` with the object's SQLite locator.
- The registry gives SQLite the features `catalog`, `databaseMap`, `transfer` and `schema`.
- The routes find a SQLite profile with `sqlProfileOf` in `src/sidecar/api.ts`. A profile that it
  does not name fails with "Connection not found".
- A log row of these tools names the profile only, and no file path.

## Export Table and Export Database

- The routes are the shared SQL export routes (`sqlTableExportRouter.ts`).
- The reader leases a host and opens a cursor on the statement (`openCursor`). It asks for the
  rows in batches of 500 rows or 4 MiB (`nextRows`). The caller writes each batch before the next
  read.
- The reader closes a cursor that did not reach its end (`closeCursor`), so the host holds no
  read. A host that cannot close it is not used again.
- The values are whole. A TEXT is its exact text, a BLOB its bytes, and an INTEGER keeps its 64
  bits. CSV writes a BLOB as `\x` and its hex.
- The cursor reads its first row when it opens, because SQLite knows the declared types only after a
  step. Therefore a table with no row has columns of the type `other`.
- The table's name is `main."name"` (`quotedTableName`), so the read takes no TEMP object of the
  same name.
- The shared filter check reads `[name]` and backticks as quoted names for SQLite, and reads no
  dollar string. The reader then needs the whole statement to split into one statement.
- A filter with a placeholder is refused with `SQLITE_FILTER_PARAMETER_TEXT`, because a table
  export binds no values.
- `bun:sqlite` reads a TEXT that is not UTF-8 with U+FFFD. The export counts the text values that
  hold U+FFFD and says so in a notice (`replacementNotice`). The count is an upper bound.
- Stop, the deadline, an edit or a delete of the profile kill the host. A host that ran a PRAGMA
  ends at its release.
- `listTables` gives Export Database the file's tables and views, by name.

## All rows of a query result

- The result's Export offers All rows for a SQLite read. The route is `sqlQueryExportRoute.ts`.
- The route plans the result's statement again with writes off.
- `withoutSqliteRowLimit` takes out the statement's own LIMIT clause at bracket depth 0, with its
  OFFSET or its second number. A cap inside brackets stays. SQLite's own lexer reads the text.
- The bound values are the ones the plan names (`plan.bind`). The table reader reads the statement
  through its host cursor.

## Import into Table

- The routes are the shared import routes (`sqlTableImportRouter.ts`). The route refuses a table
  whose name starts with `sqlite_`.
- `describe` reads the table's facts on a host (`tableFacts`). The facts hash is the fingerprint.
- A view and a shadow table are refused. A generated column and a virtual table's hidden column
  take no value.
- A rowid alias may stay out of the map, because SQLite gives a new row its number. The alias is
  the one `INTEGER PRIMARY KEY` column of a rowid table. A key with its own index, such as
  `INTEGER PRIMARY KEY DESC`, is no alias.
- A table with no declared primary key, and a virtual table, have no upsert.
- An upsert is `ON CONFLICT (key) DO UPDATE SET` the mapped columns that are no key.
- A batch is 500 rows at most. The writer stores its INSERT and rows, and the coordinator runs it
  as kind `table-import-batch` through `SqliteWrites`, with a receipt. A batch gets 60 seconds at
  least.
- The host's `importRows` checks the facts hash and writes each row in one `BEGIN IMMEDIATE`. A
  row that SQLite refuses rolls the whole batch back and names the row. The batches before it
  stay.
- A row that adds no row also rolls the batch back, because the import would count a row it did
  not write. The text names a trigger or the table's ON CONFLICT IGNORE.
- After the import, `afterImport` ends the file's edit snapshots and tells each window that the
  data changed.

### Clear table

- Clear table, then insert, runs a DELETE of each row in the first batch's transaction. Therefore a
  failed first batch keeps the old rows.
- The DELETE runs the ON DELETE actions of other tables. `REFERENCING_TABLES_SQL` lists the
  tables whose foreign key names the table with CASCADE, SET NULL or SET DEFAULT. A child counts
  only when it holds a row (`tableHasRowsSql`).
- `describe` sets `clearDisabled` from that list, which turns Clear table off in the window and
  in `mappingProblem`. `importRows` reads the same list again in its transaction and answers
  `CLEAR_REFERENCED` before the DELETE.

### How a file value binds

- A value binds as text, so the column's affinity decides how SQLite stores it.
- A column with no declared type, or STRICT's `ANY`, takes a plain number as a number
  (`sqliteBoundValue`).
- A BLOB column, and a column with no type or `ANY`, takes `\x` and its hex, or JSON's bytes object,
  as bytes. The value is `{ hex }`, and the host binds a `Buffer`. This way an export and an import
  keep the bytes.
- A column whose type has BOOL in it takes `true` and `t` as 1, and `false` and `f` as 0.

## Generate Data

- The run writes its rows through the import's writer, so a batch is one `importRows` transaction.
  The route refuses a `sqlite_` table.
- `generationFacts` reads the table's details from the catalog, then the parent samples and the
  maxima on one host.
- The types come from the declared type (`sqliteValueTypeOf`). A type with BOOL in it is an
  integer from 0 to 1. A type with INT in it is an integer, and one with REAL, FLOA or DOUB is a
  float. DATE, DATETIME, TIMESTAMP, TIME, JSON, UUID and DECIMAL take their kinds by
  name. Any other type, and no type, is text.
- A DATETIME or TIMESTAMP has `fraction: 0`. The generator writes whole seconds and steps one
  second, so a unique column gets no repeat.
- A BLOB is `unsupported`, because its generated text would be stored as text.
- The unique keys are the primary key and each unique index of plain names. An expression index
  is left out.
- A foreign key has no name in SQLite, so its name is its columns and its parent. A key that names
  no parent column takes the parent's primary key. The sample is up to 10,000 parent key rows with
  no NULL (`GENERATE_PARENT_SAMPLE_ROWS`).
- The CHECK count is the count of CHECK words in the table's DDL.
- A maximum reads only the values of the column's class, so a text in an INTEGER column does not
  stop a count up.

## Schema Analysis

- Schema opens the shared Schema window on the route `sqlSchemaRouter.ts`.
- The reader's `samplePlan` counts a table's rows first, and the count is the estimate.
- A table with more rows than the sample is read with `ORDER BY random()`, so the sample stands
  for the whole table. A smaller table is read whole.
- A view is read from its first rows with no count, because a count runs the view's whole query.

## The Database Map

- `sqliteMapOf` is SQLite's engine of the shared SQL map provider (`sqlMapProvider.ts`). The tab's
  title is "Map:" and the profile's name.
- The catalog is one host read (`sqliteMapSql`): `pragma_table_list` joined with
  `pragma_foreign_key_list`, `pragma_table_xinfo` and `pragma_index_list`, one row a fact.
- A view over a dropped table fails that statement. The read then takes the tables' columns only
  and reads each view alone. A view that fails has no columns and a gap.
- A node is a table or a view, keyed by its name. Its relation is `{schema: 'main', name}`.
  A virtual table is no node, and a gap gives the count.
- A declared foreign key is a Verified line. A key that names no column ends at the parent's
  primary key. The key's names match the tables and columns with ASCII case folded.
- A foreign key to a view, or to a column the parent lacks, gives a gap and no line.
- The one finding is a foreign key that no index and no primary key leads with. Its index name
  gets `_2` and up when the file has the name.
- A column with no type, or STRICT's `ANY`, shows `(none)`.
- A Likely line ends at a one-column primary key or a one-column unique index, by MongoDB's name
  rules. A view is no source and no end. SQLite has unique keys, so a Scan can make a line
  Verified (`uniqueKeys: true`).
- A check reads at most its limits in one statement. It compares numbers with numbers, text with
  text and none with none (`sqliteComparesNatively`). Any other pair compares as text.
- A link's row read binds each key value as text. A column with no affinity also matches a number
  by its text. A BLOB key is not followed.
- Each read has the profile's time limit. Stop or the limit kill the host. `sqliteUnknownOf` names
  a time limit or a held lock `timeout`.

## AI assistants over MCP

- MCP serves SQLite's `catalog` and `databaseMap` (`mcpProviders.ts`). The gate lets SQLite reach
  `workspace_open`, `query_execute` and the six `sqlite_map_*` tools (`mcpProviderGate.ts`).
- `resource_list` with no `dbName` lists `main` and reads no file, so a damaged file cannot fail
  the first call. With `dbName: "main"` it lists the file's objects in one page.
- `resource_describe` takes a SQLite locator. Another database is refused.
- The scope guard reads a SQLite locator's database as `main` (`mcpTargetArgs.ts`), and an activity
  row's too. Therefore a database allowlist without `main` refuses SQLite.
- `query_execute` takes SQLite's request, whose database must be `main` (`sqliteRequestSchema`).
  The read and write rules are the shared SQL path's.
- The map tools use `sqliteJoin`: double quotes and no database prefix. `sqlAccess` refuses a
  `dbName` other than `main`.

### The file's path stays hidden

- No answer carries the profile's config.
- `sqliteAssistantRefusal` refuses a statement that reads the path, before any review.
  `pragma_database_list` is refused anywhere, in any case, quoted or in a CTE. `database_list` is
  refused only as a PRAGMA's name, after `PRAGMA` or `PRAGMA schema.`, also as a string there.
- An approval asks the guard again of the text the user edited (`assistantStatementRefusal`).
- `scrubSqlitePath` replaces the path, its other slash form and its folder with `<file>` in a
  error text of a browse answer. The file's name alone is not scrubbed, because a new profile is named
  after it.
- A view can select `pragma_database_list`, and the statement guard cannot see that. So
  `operationResults.read` passes a SQLite result through `scrubSqliteResult`, which scrubs each
  string of it, keys too. `providerRuntime` gives it the path (`sqlitePathOf`).

## Result reference links

- A SQLite result links its cells to the rows the map's lines point to. The window's part is
  `providerQuery.references.ts`, and the sidecar's part is the adapter's `textSources`.
- `bun:sqlite` names no source table for a result column, so `sqliteColumnSources` reads the
  statement that ran. It takes only the shape the grid may edit (`sqliteEditableSelect`).
- The listed names must be the result's columns in order. A name that comes two times gets no
  source. Any other text gives no source, because a missed link is better than a wrong one.
- A name keeps the case of the text, and the map keeps the file's case. A read that names a table
  or a column in another case gets no link. Browse and `SELECT *` use the file's names.
- The links hold while the text is the one that ran. An edit of the text drops them.
- Open and Find references write `sqliteRowsWhereSql`. Each value is a string literal, and the
  column's affinity converts it, so `'42'` finds the integer 42. A value with a NUL gets no draft.

## Filter by value

- The code is `providerQuery.filterPlan.ts` and `src/shared/providers/sql/sqlFilterLiteral.ts`.
- SQLite names a placeholder by its text, and a statement binds by number or by name, not both
  (`sqliteBindingOf`). For this reason the filter follows the statement's form.
- A statement that numbers its places takes its next `?n`. Any other statement takes `:` and the
  column's name, with `_2` and up while the draft uses the name.
- A statement with a bare `?` gets the literal, because the window numbers a bare `?` over the
  whole draft.
- A SQLite string literal doubles `'` and keeps a backslash. It has no `E''` form and no `::text`
  cast, also for a column declared JSON.
- A plain number is bare unless the column is TEXT, as `sqliteBoundValue` binds it.
- `planFilter` still reads the statement with PostgreSQL's lexer to find its WHERE.

## The demo file

- `bun run demo:sqlite` writes `demo-data/shop.sqlite` from `docker/sqlite-demo/seed.sql`. The
  folder is ignored by git. `bun run demo:seed` writes the file too.
- The file holds the PostgreSQL demo's shop in SQLite's dialect, and objects that show SQLite's
  own features. Among them are a STRICT table, a WITHOUT ROWID table, a partial index, an
  expression index, a column with no type, a name with a space and an FTS5 table.

## How to change the common things

- **Change how an imported value binds.** Edit `sqliteImportValue`. Keep it equal to the grid's
  rule in `sqliteEditStatements.ts`, and add a case to
  `src/sidecar/providers/sqlite/transfer/__tests__/sqliteTableImport.unit.test.ts`.
- **Add a generated type.** Add the name to `sqliteValueTypeOf`. Put it before a shorter name
  that it holds, as DATETIME stands before DATE.
- **Hide one more path source from an assistant.** Add the name to `sqliteAssistantRefusal` and a
  case to `src/sidecar/providers/sqlite/run/__tests__/sqlitePathGuard.unit.test.ts`.
- **Add a SQLite MCP tool.** Add its name to the `sqlite` set of `mcpProviderGate.ts`, or the gate
  refuses the call.
- **Add an object to the demo.** Edit `docker/sqlite-demo/seed.sql`, then run
  `bun run demo:sqlite`.

## Related

- [sqlite](sqlite.md): the map of the SQLite pages.
- [sqlite-writes](sqlite-writes.md): `SqliteWrites`, which runs an import batch, and grid edits.
- [sqlite-host](sqlite-host.md): the host process and its cursor requests.
- [sqlite-queries](sqlite-queries.md): the run plan.
- [sqlite-catalog](sqlite-catalog.md): the catalog and the tree.
- [dataTransfer](dataTransfer.md): the shared export and import routes.
- [database-map](database-map.md): the shared map provider and the Scan.
- [mcp](mcp.md): the provider gate and the tools.
