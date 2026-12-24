---
title: Actions on a SQL result (the result menus, click to filter, the exports, Open Table)
type: module
covers:
  - src/renderer/features/sqlQuery/menus/providerResult.menus.ts @c690cf95b04b
  - src/renderer/features/sqlQuery/menus/providerResult.sections.ts @a16a55bcd176
  - src/renderer/features/sqlQuery/menus/providerResult.commands.ts @a97ba1ef8b7a
  - src/renderer/features/sqlQuery/menus/providerResult.copying.ts @1110ca01435a
  - src/renderer/features/sqlQuery/menus/providerResult.copy.ts @eca4a5b1cdd8
  - src/renderer/features/sqlQuery/menus/providerTabular.menus.ts @ea4dad8ec28e
  - src/renderer/features/sqlQuery/menus/providerQuery.filter.ts @bda251699d74
  - src/renderer/features/sqlQuery/menus/providerQuery.filterPlan.ts @4e2c82f28846
  - src/renderer/features/sqlQuery/menus/providerQuery.filterTexts.ts @cc89db7d5fe6
  - src/renderer/editor/sql/sqlFilterShape.ts @cad601458a2a
  - src/renderer/editor/sql/sqlFilterEdit.ts @c0835ebda6bc
  - src/renderer/editor/sql/functions/sqlAggregates.ts @c88417025127
  - src/renderer/editor/sql/sqlEditorState.ts @48a09eca072c
  - src/shared/providers/sql/sqlFilterLiteral.ts @8310ecc1a915
  - src/renderer/results/resultViewer.headerActions.ts @846f43d8e869
  - src/renderer/results/components/exportResultDropdown/exportResultDropdown.controller.ts @3ec33679f200
  - src/renderer/results/components/exportResultDropdown/exportResultDropdown.sql.ts @23cdc4b1acb4
  - src/sidecar/dataTransfer/export/sqlResultExport.ts @05cde133bfce
  - src/shared/providers/sql/sqlResultExport.ts @86554c2fb44b
  - src/sidecar/providers/postgresql/transfer/postgresqlTableExport.ts @c2498912e6fc
  - src/sidecar/query/providerTabs/providerTabsSources.ts @d4a2862fd680
edges:
  - {type: uses, target: postgresql-runs-results.md}
  - {type: related, target: postgresql-result.md}
  - {type: related, target: dataTransfer.md}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/menus/__tests__/providerResult.menus.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/menus/__tests__/providerQuery.filter.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/sql/__tests__/sqlFilterEdit.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/sql/__tests__/sqlFilterLiteral.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/sql/__tests__/sqlResultExport.client.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/dataTransfer/sqlResultExport.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/transfer/postgresqlTableExport.integration.test.ts}
last_verified: 2026-12-23
confidence: high
---

# Actions on a SQL result

This page covers what the user does with a SQL result. That is the menus and their copies, click to
filter, the export of the loaded result, a table's export, and Open Table. What the result shows
is on [postgresql-runs-results](postgresql-runs-results.md). Read it before you change a result
menu, a copy, a filter or an export.

The trap: a menu's target names its result's operation. An action that reads the current result
with no `isLive` check acts on the rows of a later run.

## Where the code is

| File | What it holds |
|---|---|
| `features/sqlQuery/menus/providerResult.menus.ts` | `createResultMenus`: the action registry and its handlers. |
| `features/sqlQuery/menus/providerResult.sections.ts` | The sections and the rows of the five menus. |
| `features/sqlQuery/menus/providerResult.commands.ts` | The filter rows, Open Table and Show Diff. |
| `features/sqlQuery/menus/providerResult.copying.ts` | The copies to the clipboard and their toasts. |
| `features/sqlQuery/menus/providerResult.copy.ts` | The copy texts. Pure. |
| `features/sqlQuery/menus/providerTabular.menus.ts` | `createTabularMenus`: the copy-only menus of a payload. |
| `features/sqlQuery/menus/providerQuery.filter.ts` | Click to filter: the availability, the apply, `loadFilterPlanner`. |
| `features/sqlQuery/menus/providerQuery.filterPlan.ts` | `planChange` and `placeholderOf`. Loaded on demand. |
| `features/sqlQuery/menus/providerQuery.filterTexts.ts` | The refusal texts and `FILTER_STATEMENT_MAX`. |
| `editor/sql/sqlFilterShape.ts` | `analyzeShape`: the token scan of a statement. |
| `editor/sql/sqlFilterEdit.ts` | `planFilter` and `planSort`. |
| `src/shared/providers/sql/sqlFilterLiteral.ts` | `filterCondition`, `filterParameter`, `FILTER_VALUE_MAX`. |
| `src/sidecar/dataTransfer/export/sqlResultExport.ts` | `exportSqlResult`: the export of the loaded result. |
| `src/shared/providers/sql/sqlResultExport.ts` | The pure writers: delimited text, JSON, the Excel cell. |
| `src/sidecar/providers/postgresql/transfer/postgresqlTableExport.ts` | `postgresqlTableReader` and `listTables`. |
| `src/sidecar/query/providerTabs/providerTabsSources.ts` | `providerTabs.sourceRelation` for Open Table. |

The renderer paths in the table are under `src/renderer/`.

## The result menus

- `createResultMenus` is one action registry over five targets: a cell, a column header, a row,
  the selection and the result background.
- A target names its result's operation. The menu's `isLive` treats a target of another operation
  as gone, so a menu opened before a rerun runs nothing on the new rows.
- A menu reads only the loaded result and the editor text when it is built. It calls no server.
- The menus are MongoDB's. The grid draws the rows with MongoDB's `resultMenuSections`, so each
  row has MongoDB's icon. Copy Column Name has MongoDB's icon and feature ID.
- A cell's sections come in MongoDB's order: Inspect Value where MongoDB has Edit, the two filter
  rows, Copy Value and Copy Column Name, Select Row, then Open Table. A row's menu has Select Row
  before its copies. A selection of two rows or more also has Show Diff.
- The copy row of a NULL cell says Copy NULL. The copy row of a cut cell says Copy Prefix.
- A header's menu is `headerMenu` from `resultViewer.headerActions.ts`, with the result's
  `isLive`: Copy Column Name, Pin Column, Fit Column Width, Sort Ascending, Sort Descending and
  Clear Sort. Copy Column Name copies the column's name and not its ID.
- The header's sort rows sort the loaded rows through `grid.setSort`, as a click on the header
  does. The query sort rows follow them.
- The background menu has Refresh Results, Open Table, Copy Result as JSON and Export Loaded
  Results. `Refresh Results` is the rerun of the current read with the same window.
- The edit rows show only when the result can take edits. They are on
  [postgresql-edits](postgresql-edits.md).
- A payload with no SQL result, such as a Redis value, has `createTabularMenus`: the copies,
  Inspect Value, the selection rows and the header menu. It has no rerun, filter, edit or export.
- The grid takes `GridMenus`, the menu members that it calls.

### The copies

- A copy is the exact text of the cell. Nothing goes through a JavaScript number.
- Copy Value copies `NULL` for a NULL cell and the prefix for a cut value. Bytes that are not
  UTF-8 text copy as `\x` and their hex. In `createTabularMenus` a NULL cell copies empty text, and
  such bytes copy as base64.
- A TSV copy has a header row, and NULL is an empty field. The toast says so when the copied part
  holds a NULL. A copy with cut cells says so too.
- A JSON copy is `{columns, rows, completeness}` of the copied part.

### The selection and the keyboard

- The selection is MongoDB's: rows by loaded row index in a `createDocumentSelection`. A new
  result, a page change and a sort clear it.
- A right-click inside a selection of more than one row opens the selection's menu. A right-click
  outside makes that row the selection and opens the cell's menu.
- The keyboard opens the focused cell's menu through `data-menu-key-target` and the app's
  `installMenuKey`. The `Menu` takes the focus and gives it back.
- A cell is a `gridcell` named by its value.

## Click to filter

On the result of a read, a cell's menu has Filter by This Value and Exclude This Value. A header's
menu has Sort Query Ascending and Sort Query Descending. Each changes the statement that the result
ran, and runs it again. MongoDB's Filter by This Value, which opens a new tab, is another action.

- The rows use MongoDB's words, its filter icon and its feature ID `ctx.result.filterByValue`. A
  NULL cell's rows say Filter by NULL and Exclude NULL.
- `replaceSqlText` in `sqlEditorState.ts` makes the edits one undo step, so one Ctrl+Z takes the
  change back.
- The new statement runs as a read. The run asks to discard pending grid edits, as any run does.
- A header's click still sorts the loaded rows only. The title of the badge `loaded rows sorted`
  names Sort Query when the result has a place (`LOADED_SORT_QUERY_TITLE`).

### The load

- The result menus are built at boot. The planning (`planChange`) is a module of its own that
  `loadFilterPlanner` imports one time, when the first result of a window shows.
- The split keeps `sqlCompletion`, the shape scan and the function lists off the boot path, which
  `scripts/checks/boot-budget.ts` measures.
- A menu opened before the load ends shows the rows off with "Click-to-filter is loading. Open
  the menu again." A failed load tries again at the next menu.
- The aggregate names for HAVING come from `isAggregateName` in `sqlAggregates.ts`. A test keeps
  that short list in step with the function lists.

### The statement

- The statement is the one that the result's placement recorded (`grid.place`), and not the caret's.
  This way a condition cannot land in text that the result did not run.
- The editor text must hold the statement whole, with a `;` or nothing on each side. A `LIMIT 10`
  typed on to `LIMIT 100` is no match.
- The statement must be at its place, or one time elsewhere when the user typed above it. Else
  the row says "The query changed since this result. Run it again, then filter."
- An Explain's result, a write, an older result and a script's kept grid have no place. A result
  that another window ran, or one restored after a reload, has the place that it stores.
- The planner refuses while a run is on. It refuses a statement over 64 KiB
  (`FILTER_STATEMENT_MAX`). It refuses a value over 8,192 characters (`FILTER_VALUE_MAX`).

### The shape

- `analyzeShape` is a token scan. It finds the main SELECT at bracket depth 0, its select list
  and its top-level clauses. A CTE's body is inside brackets.
- It marks a set (UNION, INTERSECT, EXCEPT) and a statement that starts with `(`, TABLE or VALUES
  as wrapped.
- It refuses an unclosed string or comment, a statement that is not a SELECT, and a single SELECT
  with no FROM. `planFilter` also refuses a clause with no body.
- `IS DISTINCT FROM`, `extract(x FROM y)`, `format(...)` and a window's ORDER BY are no clauses.
  SETTINGS and FORMAT are clauses on ClickHouse only, and only before a name.

### The edit

- `planFilter` maps a column to its select item by position, or by name when the list has a star.
  It refuses a name that two result columns share, and a star beside an item with no name.
- A last name after NOT, OR, IS, COLLATE and the like is an operand and not an alias.
- On PostgreSQL the edit writes the item's expression and not its alias, because WHERE does not
  read an alias. More than a name or one call goes in brackets.
- ClickHouse reads a name in WHERE as a select alias before a column, so the edit writes an
  aliased item as its alias there. It refuses a list whose aliases name other items' columns,
  such as `b AS a, a AS b`, because two servers read it differently.
- A qualified star's column gets its qualifier: `s.t.*` gives `s.t.name`.
- An old WHERE becomes `(old) AND new`, and one that is in brackets already gets no second pair. A
  new WHERE goes at the end of the last code token before the next clause, so a comment stays a
  comment.
- An aggregate's condition goes to HAVING. ClickHouse takes HAVING with no GROUP BY.
- A statement with a window function in an item, or with `DISTINCT ON`, wraps as
  `SELECT * FROM (...) AS q WHERE ...`. A WHERE acts before them, so it would change the other
  columns or show rows that the result did not.
- A wrap of a statement with LIMIT, OFFSET or FETCH is refused, because it would filter the
  limited rows. A ClickHouse set's LIMIT belongs to its last arm, so its wrap is not refused.
- `planSort` puts `key DIR` first in ORDER BY and drops one old item of that key. A PostgreSQL
  set sorts by the output position. A ClickHouse set is wrapped, because its ORDER BY after the
  last arm sorts that arm only.

### The value

- `filterCondition` writes the cell's exact text as the engine's literal. NULL gives IS NULL and
  IS NOT NULL. Exclude writes `<>`, which leaves the NULL rows out.
- PostgreSQL: a float is quoted, because a bare 0.1 is numeric. A backslash makes an `E''`
  string. A json, xml or geometry value compares as `expr::text`. An array of one is refused.
- ClickHouse: Int128 and wider, Float32, Decimal, UUID, IP, Enum and Time values use `CAST`. A Date
  uses `toDate`. A DateTime or DateTime64 compares as `toString(expr)`. In an hour that the clock
  repeats, one text is two instants, and the result showed both.
- SQLite: a plain number of a column that is not text is written bare, and the rest is quoted.
- ClickHouse refuses NaN, the infinities, a String shown as `\x` bytes, Array, Map, Tuple and
  JSON. A cut value and bytes that are not UTF-8 text are refused on each engine.
- The live cases run each value of the fixtures' type tables back to its own row.

### The parameter

- The condition takes a query parameter in place of the literal, and the parameter strip holds the
  cell's text (`filterParameter`). This keeps the value visible and editable.
- The left side and the refusals are the literal's. A boolean's value is `true` or `false`. A
  ClickHouse time compares as its text with a `String` placeholder.
- PostgreSQL takes the statement's next `$n`, because a statement needs each number from `$1`.
  ClickHouse takes `{column:Type}`, with `_2` and up while the draft uses the name. SQLite takes
  `:column` in the same way, or the next `?n` when the statement uses numbers (`placeholderOf`).
- The filter saves the value first, quietly, with the text that the edit makes. It then edits the
  text and runs.
- A value that the strip refuses gets the literal, so the run cannot bind an older value of the
  same name.
- NULL, a value with a line break, a number over 100, and a number that another statement of the
  draft uses get the literal too. So does a SQLite statement with a bare `?`.

## Export of the loaded result

- The result header has MongoDB's export dropdown, which the draft controller owns as
  `exportDropdown` and gives a `sqlSource`.
- With a `sqlSource`, the dropdown calls `export.exportSqlResult` with the draft, the result's
  operation, the format and the grant. It sends no rows.
- `exportSqlResult` reads the draft's own result. For a profile that keeps rows off disk, it
  reads this session's rows.
- A replaced result is `CONFLICT` with `RESULT_CHANGED_TEXT`. Withheld rows are
  `ROWS_NOT_SAVED_TEXT`. A result with a cut value is refused until the user confirms
  (`acceptCut`), because the file then holds the start of the value.
- The formats are CSV, TSV, JSON and Excel.
- CSV has the column names in column order, keeps repeated names and starts with a BOM. TSV is the
  same writer with a tab. JSON is `{columns, rows, completeness}`, the JSON view's text.
- An Excel integer or decimal is a number only up to 15 significant digits (`EXCEL_DIGITS`),
  because Excel rounds a longer one. A decimal keeps its scale as the number format.
- A cut value is its start with `cutLabel` in CSV and Excel.
- The Excel write waits for the file's `close`, as MongoDB's does.
- Each export writes one `transfer` and `export` log row from the tab. Its target is the engine's
  (`exportTarget`): a ClickHouse database, a PostgreSQL schema or a SQLite file, with the profile's
  name.
- `writeTabular` is the table writer, and a Redis console's export shares it. The dropdown takes
  that export's route, formats and words from the source's `engine`, `formats`, `unit` and
  `partial`.
- The background menu's Export Loaded Results and the command palette's Export results open this
  dropdown (`menus.exportFromCommand`), as on a MongoDB tab.
- A script's kept grid has no Export.
- The dropdown offers All rows only for a read that can run again and with no open transaction.
  That export is on [dataTransfer](dataTransfer.md).

## A table's export

- `postgresqlTableReader` reads a relation to its end with the run's steps: a lease, `BEGIN
  ISOLATION LEVEL REPEATABLE READ READ ONLY`, the transaction-local timeouts, the run's session
  label and a cursor.
- The cursor reads batches of 500 rows (`SQL_EXPORT_BATCH_ROWS`). Under a byte budget, the batch
  follows the budget, and the cursor drops the rows past it as they arrive.
- Each FETCH has a `statement_timeout` of 60 s (`SQL_EXPORT_FETCH_MS`). The read ends at its
  deadline. The export of a query has the deadline only, because a sort can hold its first rows for
  longer.
- `idle_in_transaction_session_timeout` stays at 30 s, because the export writes each batch
  before the next FETCH. A longer disk write is a stuck export.
- A column takes its category from its OID alone. A type-name query would close the open portal.
- A Stop cancels the FETCH in flight through the control client and cleans up (`settleStop`). A
  failed file write closes the portal before the ROLLBACK.
- `listTables` reads `pg_class` for Export Database: tables, partitioned tables, views,
  materialized views and foreign tables. It lists no partition and no system schema.
- The export's flow is on [dataTransfer](dataTransfer.md).

## Open Table

- Open Table is in the background menu and in a cell's menu. It shows only when each column has
  the same `source.relationOid` (`sourceRelationOid`).
- `providerTabs.sourceRelation` reads the draft's result by its operation.
  `PostgresqlCatalog.relationOf` then reads that OID's relation in the request's database with
  one catalog query.
- A target change clears the result, so the request's database is the run's.
- The window then opens the relation's Browse draft with `openProviderDraft`, which runs nothing.
  A refusal is a toast.
- A view reports its own OID, so a read of a view opens the view.

## How to change the common things

- **Add a menu row.** Add the descriptor with its `targets` to the registry in
  `providerResult.menus.ts`, its handler to the handler map, and the row to the section of the
  target's menu in `providerResult.sections.ts`. Add a case to `providerResult.menus.client.test.ts`.
- **Add a filter refusal.** Add the text beside the others in `sqlFilterEdit.ts`,
  `sqlFilterShape.ts` or `sqlFilterLiteral.ts`, and return it from the planner. The menu shows
  the row off with that text.
- **Add a filter literal for a type.** Edit `filterCondition` and `filterParameter` in
  `sqlFilterLiteral.ts` together, and add the type to `sqlFilterLiteral.client.test.ts`.
- **Import a new module into the filter planner.** Import it from `providerQuery.filterPlan.ts`
  and not from `providerQuery.filter.ts`. Then run the boot budget.
- **Add an export format.** Add it to `SqlExportFormat` and `sqlResultExportInput`, write it in
  `writeTabular`, and offer it in the export dropdown.

## Related

- [postgresql-runs](postgresql-runs.md): the map of the pages of a PostgreSQL run
- [postgresql-runs-results](postgresql-runs-results.md): the grid, the windows and the views
- [postgresql-runs-editor](postgresql-runs-editor.md): query parameters and the parameter strip
- [postgresql-edits](postgresql-edits.md): the edit rows of the menus
- [dataTransfer](dataTransfer.md): the exports' flow
