---
title: A SQL result in the tab (the result shell, the grid and the windows of a read)
type: module
covers:
  - src/renderer/features/sqlQuery/resultArea/providerResultArea.tsx @58a691840c39
  - src/renderer/features/sqlQuery/resultArea/providerReadResult.tsx @9584716f8c13
  - src/renderer/features/sqlQuery/resultArea/providerResultFrame.tsx @7e52c98677b3
  - src/renderer/features/sqlQuery/grid/providerResultGrid.tsx @e52cdc0d86a8
  - src/renderer/features/sqlQuery/grid/useGridSignals.ts @640e33a48686
  - src/renderer/features/sqlQuery/grid/useGridColumns.ts @8e34ab391213
  - src/renderer/features/sqlQuery/grid/useGridRowSelection.ts @b6afc32c0fb7
  - src/renderer/features/sqlQuery/grid/useGridVirtualRows.ts @5b5109f403ee
  - src/renderer/features/sqlQuery/grid/useGridSearch.ts @668922479c79
  - src/renderer/features/sqlQuery/grid/useGridColumnSizing.ts @1cb8ac583010
  - src/renderer/features/sqlQuery/grid/useGridMenu.ts @34937286f51a
  - src/renderer/features/sqlQuery/grid/providerGridRow.tsx @ccec488220ce
  - src/renderer/features/sqlQuery/grid/providerCell.tsx @d35724eeecc4
  - src/renderer/features/sqlQuery/resultArea/providerResultParts.tsx @23157c61d294
  - src/renderer/features/sqlQuery/resultArea/providerRowPreview.tsx @72180b724161
  - src/renderer/features/sqlQuery/resultArea/providerWriteCard.tsx @1dbfcc9e83c4
  - src/renderer/results/grid/previewDrawer.tsx @3ff0185e1d66
  - src/renderer/results/grid/useRowHeaderStop.ts @7047d3a764b1
  - src/renderer/results/components/header/resultWindowBar.tsx @fad4c69a5ed6
  - src/renderer/results/views/tableView/tableHeaderRow.tsx @4c8a782c421e
  - src/renderer/results/views/tableView/columnAutoFit.tsx @e22c2f81f872
  - src/renderer/features/sqlQuery/grid/providerGrid.ts @750bb5d902a2
  - src/renderer/features/sqlQuery/grid/providerQuery.grid.ts @e0ae8a3b026b
  - src/renderer/features/sqlQuery/grid/columns/providerQuery.gridColumns.ts @3d7154cd5812
  - src/renderer/features/sqlQuery/grid/find/providerQuery.gridFind.ts @974d033a14c0
  - src/renderer/features/sqlQuery/grid/window/providerQuery.gridWindow.ts @7985c2cf92d2
  - src/renderer/features/sqlQuery/grid/providerQuery.window.ts @aac16b87762e
  - src/renderer/features/sqlQuery/grid/providerQuery.windowFocus.ts @465a1a494e15
  - src/renderer/features/sqlQuery/grid/providerQuery.count.ts @4ba5d895f392
  - src/renderer/features/sqlQuery/grid/providerQuery.rowsPerFetch.ts @3d284183b7d2
  - src/renderer/features/sqlQuery/grid/providerQuery.layout.ts @baa1363ddc34
  - src/renderer/workspace/providers/sql/sqlColumnLook.ts @4ca5360efc78
  - src/renderer/features/modals/query/postgresqlValueInspector/postgresqlValueInspector.controller.ts @6246318cc599
  - src/sidecar/providers/clickhouse/run/clickhouseReadWindow.ts @97a8504500dc
edges:
  - {type: uses, target: postgresql-reads.md}
  - {type: related, target: postgresql-result.md}
  - {type: related, target: postgresql-edits.md}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/grid/__tests__/providerGrid.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/grid/__tests__/providerQuery.window.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/grid/__tests__/providerQuery.count.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/grid/__tests__/providerQuery.storedPlace.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/grid/__tests__/providerQuery.windowFocus.client.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/requestDigest.offset.unit.test.ts}
last_verified: 2026-12-23
confidence: high
---

# A SQL result in the tab

This page covers what a SQL draft shows after a run: the result shell, the grid and the windows of
a read. JSON cells, the plan view and the chart are on
[postgresql-runs-result-views](postgresql-runs-result-views.md). The menus, click to filter and
the exports are on [postgresql-runs-result-actions](postgresql-runs-result-actions.md). Edits of
a cell are on [postgresql-edits](postgresql-edits.md). Read it before you change the result area,
the grid or the paging.

The trap: the result area is the MongoDB result viewer's parts over row arrays, and a Redis value
uses the same grid. A change to a shared part changes the view of each engine.

## Where the code is

| File | What it holds |
|---|---|
| `features/sqlQuery/resultArea/providerResultArea.tsx` | The result area: the spinner, the error, the read, the script's view. |
| `features/sqlQuery/resultArea/providerReadResult.tsx` | `ReadResult`: the header, the badges, the pager, the grid or another view. |
| `features/sqlQuery/resultArea/providerResultFrame.tsx` | `StateFrame`, `Badge` and `Running`. |
| `features/sqlQuery/grid/providerResultGrid.tsx` | `TabularGrid` and its SQL adapter `ProviderResultGrid`: the hooks below, the virtual items and the shell. |
| `features/sqlQuery/grid/useGridSignals.ts` | The grid's reads of the grid controller, the draft and the reference links. |
| `features/sqlQuery/grid/useGridColumns.ts` | The column geometry and the row maps the memoized rows take, each memoized. |
| `features/sqlQuery/grid/useGridRowSelection.ts` | The row selection by MongoDB's gestures. |
| `features/sqlQuery/grid/useGridVirtualRows.ts` | The virtual list, the row under edit kept drawn, the row numbers' Tab stop. |
| `features/sqlQuery/grid/useGridSearch.ts` | The find bar's moves between matches and the focused match's place. |
| `features/sqlQuery/grid/useGridColumnSizing.ts` | Resize, Fit Column Width, the header drag and the one fit per result. |
| `features/sqlQuery/grid/useGridMenu.ts` | The one context menu and a key cell's reference row. |
| `features/sqlQuery/grid/providerGridRow.tsx` | `SqlGridRow`, the memoized row. |
| `features/sqlQuery/grid/providerCell.tsx` | The SQL cell: the type color, the date format, the JSON preview. |
| `features/sqlQuery/resultArea/providerResultParts.tsx` | The JSON view, the pagination bar. |
| `features/sqlQuery/grid/providerGrid.ts` | The pure rules: sort, search, `headerLabels`, `pagerOf`, `rawText`. |
| `features/sqlQuery/grid/providerQuery.grid.ts` | `createProviderGrid`: the grid's state, from the modules below. |
| `features/sqlQuery/grid/columns/providerQuery.gridColumns.ts` | The widths, the pins and the order of the columns, and their save. |
| `features/sqlQuery/grid/find/providerQuery.gridFind.ts` | The find bar and what it matches. |
| `features/sqlQuery/grid/window/providerQuery.gridWindow.ts` | The reruns: the next and previous rows, Rows per fetch, Refresh. |
| `features/sqlQuery/grid/providerQuery.window.ts` | The last good window and `windowRequest`. |
| `features/sqlQuery/grid/providerQuery.count.ts` | Count rows. |
| `features/sqlQuery/grid/providerQuery.layout.ts` | The dragged editor height and the preview drawer. |
| `features/sqlQuery/grid/providerQuery.windowFocus.ts` | The focus after a window read. |
| `workspace/providers/sql/sqlColumnLook.ts` | The column look of each engine. |

The renderer paths in the table are under `src/renderer/`.

## The result shell

- `providerResultArea.tsx` draws the MongoDB result viewer's shell: `ResultFrame`,
  `ResultRunning` and `ResultMessage` of `results/components/resultFrame.tsx`.
- A run shows the spinner with the elapsed seconds (`Running`), and not the last result.
- A read is `ReadResult`. An error is `ErrorBody` in `providerResultError.tsx`: the MongoDB
  `InlineError` panel, with the code and the SQLSTATE as its badge.
- A command write is `WriteCard`. A restored write whose returned rows stayed off disk is a
  `WriteCard` too. A withheld read says `NOT_SAVED_TEXT`.
- The header is the MongoDB `ResultHeader` with the noun `rows`. A write with returned rows uses
  `rows returned`.
- The badges are `loaded rows sorted`, `size limit`, `cut values`, the affected count of a write,
  the notices, `Refreshing` and `Previous result`. `Previous result` also names the rows it holds.
- Fullscreen is the grid's `fullscreen`: this window's choice at once, and the stored
  `resultFullscreen` after any change of it. The draft view holds the overlay that a tab
  fullscreen fills.
- A grid with no tab record, such as a Redis value's, keeps its fullscreen in the window and saves
  none.
- A state with no rows to frame goes through `StateFrame`: a run, an error, nothing run, a write
  card, or no rows. `StateFrame` draws the shared `ResultStateFrame`, which in fullscreen fills the
  tab or the window and has a band to leave it.
- `StateFrame` takes the grid and not the draft, so a Redis console's result uses it too.
- In window fullscreen, the header and the pagination bar take the window's width for their
  compact mode (`useWindowIsSmall`), and not the panel's width.
- In tab fullscreen the separator under the editor is gone. On the way out, the editor goes back
  to the dragged height or fits its code again.
- `providerQuery.layout.ts` keeps the dragged height as `editorSplitSize`. It saves 500 ms after
  the last drag step (`SPLIT_SAVE_DEBOUNCE_MS`) and on dispose.
- Ctrl+I or Cmd+I (`result.togglePreview`) opens the preview drawer of the focused row. It is
  MongoDB's drawer frame `previewDrawer.tsx` at the right of the grid. `providerRowPreview.tsx`
  lists each column's name, type and exact value in ordinal order.

## The grid

- The grid draws a `TabularPayload`. `TabularGrid` takes the payload, its key and a column look
  (`ColumnLookOf`). The key is the `operationId`. A new key resets the focus, the menu and the fit.
- `ProviderResultGrid` is the SQL adapter: the result's rows, its operation and the engine's
  column look. A table with no engine takes `neutralColumnLook`, so a cell draws by its category.
- `createProviderGrid` takes an optional `tabular`, a payload with its key as one object, so a
  payload cannot come with no key. With `result` null it has no rerun and no Refresh. With no
  `runs` it sends no run.
- The copies, the exports, the chart documents and the JSON view read a `TabularSource` through
  `asTabular`. A `TabularSource` is a result or a payload.
- The grid is the MongoDB table's grid over row arrays: `ResultGridShell`, `GridRow` with the SQL
  cell in its slot and `TableHeaderRow`. It uses `useGridKeyboard` through `useProviderGridKeys.ts`,
  the find bar, `useRowSelectionGestures` with `SelectionBar`, and `useTableColumnSizing`.
- A header has a one-line label with the type as a suffix. The type and a reference mark give way
  before the name, and a fit measures the name only (`HEADER_DETAIL_ATTR`).
- `SqlGridRow` is memoized on each prop. The virtualizer draws the grid again when the drawn rows
  change, and with no memo a wide grid would miss frames as it scrolls.
- `SqlGridRow` reads the edit marks untracked through `edit.markOf`. For this reason the grid passes
  a `marks` token that changes with the draft, the facts, the conflict and the held apply.
- The row number is the place in the shown order, counted from the window's first row. The value
  inspector names the same number.
- A read with no rows draws its column row above the empty block and offers the JSON view.
- The JSON view is `rawText` in `JSONViewer`: `{columns, rows, completeness}`.

### How a cell draws

- A cell takes the theme's type color of its type (`sqlTypeColor`): the token of the same MongoDB
  type, `long` for bigint, `uuid` for uuid, and PostgreSQL's own `interval` and `other`.
- The column's look comes from the engine's client adapter (`sqlColumnLookOf`,
  `workspace/providers/sql/sqlColumnLook.ts`). PostgreSQL reads the type OID. ClickHouse reads the type
  text and the column's zone.
- A `timestamptz` cell is an instant. It draws in the app's date display format with its relative
  suffix, as a MongoDB date does.
- A `date` and a zone-free `timestamp` follow the same format where it needs no zone
  (`formatCalendarText`). ISO writes the wall clock with the `T` and each digit. Local reads its
  parts as UTC. Relative and Unix keep the server's text.
- A column of instants does not take that form. Its null instant keeps the server's text. An
  example is a ClickHouse DateTime in the repeated hour of a daylight-saving change.
- The title, the copy and the export keep the exact text of the cell.

### Sort and search

- `providerGrid.ts` sorts `integer` and `decimal` by their decimal text, with no JavaScript
  number. It sorts `float` by number and the rest in UTF-16 text order.
- NULL is last, and a cut number comes after the complete ones, in both directions.
- A header's click sorts the loaded rows only. On a cut result, the header then has the badge
  `loaded rows sorted`.
- The search ignores case, and NULL matches nothing. A `date` or zone-free `timestamp` column
  matches the text its cells draw (`drawnOf`), so each match is one that the cell highlights.
- The find bar waits 250 ms after a key (`SEARCH_DEBOUNCE_MS`). The rows that do not match are
  `dimmed` and not hidden. `pageMatches` and `findPageWithMatch` drive Enter across pages.
- The find bar's counter counts each loaded row: `matchesBefore` adds the earlier pages.
- Enter in the find bar reads the newest `navigateSearchMatch` through a ref. Therefore Enter less
  than 250 ms after a key goes to the first match.
- A page change by hand, a sort and a new page size clear the search and the selection.

### Keys, widths and pins

- Tab leaves the grid past its first or last cell. A header's sort button keeps its own keys.
- The row numbers' selection buttons are one Tab stop (`useRowHeaderStop`): the last one that had
  the focus while its row is drawn, else the first row in view. Up and Down move between them.
- A double-click, F2 or Enter opens the editor on an editable cell. On another cell, `editOrWarn`
  shows the warning "This value cannot be edited" with the reason.
- Saved widths, pins and the column order apply only for the same `columnSignatureKey`. The table
  state stores it, and the route and the decoder accept it as 16 hex digits.
- Pinned columns come first and stay at the left. A result of other columns drops this window's
  pins and a width save that waits.
- A number column with no width of its own widens one time a result to its longest number, and
  does not narrow (`autoFitColumn` with `growOnly`). A cut number would hide its size. A column of
  instants fits its drawn date one time a result, and it can narrow.
- Inspect Value opens the registry modal `postgresql-value-inspector`. It names a repeated column
  with the header's `#n` from `headerLabels`.
- The inspector's Size is `sqlValueBytes`. A PostgreSQL `bytea` arrives as `\x` and its hex, so
  its size is the bytes that the text stands for, also for a cut value.

## Windows of a read

A read shows one window: up to `resultLimit` rows from `SqlResult.rowOffset`. An absent
`rowOffset` means 0. Next rows and Previous rows run the statement at the result's place again
with another first row. Each is an ordinary run with its own operation, stored result, edit
snapshot and log row.

- **PostgreSQL** declares the cursor `monghoul_page_<operation>` over the exact text in the run's
  savepoint (`pagedCursor`, `postgresqlReads.ts`). It moves past the offset on the server and
  fetches `limit + 1` rows, with what the MOVE left of the deadline.
- A read in the tab's open transaction does the same in its read-only savepoint (`runInSession`).
  PostgreSQL has no cursor over SHOW, so the route refuses a later window of SHOW there
  (`SHOW_SESSION_PAGE_TEXT`). Outside a transaction, SHOW slices its rows in memory.
- **ClickHouse** sends the `offset` setting for a SELECT or SHOW whose text sets no `offset`
  (`offsetBySetting`, `clickhouseReadWindow.ts`). Another read, a `readonly = 1` user and a
  refused setting skip the rows on the client, up to 1,000,000 (`SQL_PAGE_SKIP_MAX_ROWS`).
- **SQLite**'s host steps past the rows.
- A write, an Explain and a script take no window. The route refuses them before a review token
  or a transaction (`ONLY_READS_PAGE_TEXT`, `EXPLAIN_NO_PAGE_TEXT`).
- The execution digest's last slot and the submission digest carry the offset only above 0.
  Therefore a first window keeps the digest that an older build made.
  `requestDigest.offset.unit.test.ts` pins this.

### The grid's part

- `pagerOf` gives the window's first row, its rows, and whether rows come before or after it.
- `nextRows`, `previousRows` and `setRowsPerFetch` read a window through `runs.execute`, which
  asks about pending grid changes first. Only a window that runs ends the grid's sort and keeps
  the new size, so a Cancel at that question changes nothing.
- Rows per fetch is 1,000, 5,000 or 10,000 (`ROWS_PER_FETCH`), and the tab keeps it. The bar adds
  the profile's own cap when it is none of the three.
- Rows per fetch is the user's choice and not the shown window's size, because Previous rows can
  read a shorter window.
- Refresh Results, Retry, Reload rows and the read after a commit read the same window
  (`windowRequest`).
- A click on a window button does nothing until the rerun of the last click ends
  (`rerunSending`). The tab's run state is set only after the flush and the profile read, so two
  quick clicks would send two runs.
- The place of a rerun is this window's run, which `runs.placed` holds. Else it is the place that
  the stored result names (`storedPlaceOf`).
- A read stores `statement` and `requestRevision`. A result after
  a reload, or from another window, so keeps its window bar while the text is at its revision.
- An Explain's plan and a script's kept grid have no pager.

### The window bar

- The shared `ResultHeader` takes a `pager` and draws `ResultWindowBar`. MongoDB keeps its Load
  more bar.
- Count rows (`providerTabs.countRows`, `providerQuery.count.ts`) counts the statement as a read
  of its own. The bar then says "of N (counted 14:02)" for each window of that statement and
  revision, and the button says Count again.
- The count reads outside the tab's open transaction, so the bar offers no Count rows while one
  is open.
- The text's title says that rows can move between windows without an ORDER BY on a unique key.
- When the panel is small, the buttons say Previous, Next and Count.
- The bar's button loses the focus when the result unmounts under the Running panel.
  `providerQuery.windowFocus.ts` keeps the intent to put it back. The intent is good only for a
  bar that mounts while its tab is the current tab, and `take` checks the tab again.
- The bar stays during the read after a commit, with its buttons off.

### A failed window

- `providerQuery.window.ts` keeps the last good window of the same statement and revision in this
  window's memory. The error shows in a strip above it.
- A timeout, an error, a lost connection and a Stop all keep the window. The strip names the rows
  that did not load and the rows that stay.
- `storedPlaceOf` takes the kept window's place while the stored result is that failed window, so
  the pager, Refresh Results and Count rows stay.
- After a restart the stored error shows alone.

## How to change the common things

- **Add a badge to the header.** Add it to `ReadBadges` in `providerReadResult.tsx` with a `title`
  and a `data-testid`.
- **Change the Rows per fetch choices.** Edit `ROWS_PER_FETCH` in `providerGrid.ts`. The list
  drops a value over `SQL_RESULT_CAP.max`.
- **Change how a type draws.** Edit the engine's look in `workspace/providers/sql/sqlColumnLook.ts`. Keep
  the exact text for the title, the copy and the export.
- **Change the client skip bound of ClickHouse.** Edit `SQL_PAGE_SKIP_MAX_ROWS` in
  `src/shared/providers/sql/sqlLimits.ts`. `CLIENT_SKIP_TEXT` reads the number from it.
- **Add a grid behavior for one engine.** Give it through the column look or the adapter. Do not
  add a second grid, because the engines share one.

## Not built

- MCP's `limits.offset` for a later window.
- Keyset paging. It is not planned.

## Related

- [postgresql-runs](postgresql-runs.md): the map of the pages of a PostgreSQL run
- [postgresql-runs-result-views](postgresql-runs-result-views.md): JSON cells, the plan, the chart
- [postgresql-runs-result-actions](postgresql-runs-result-actions.md): the menus and the exports
- [postgresql-runs-route](postgresql-runs-route.md): the route, Run, Stop and Explain
- [postgresql-result](postgresql-result.md): the shape of `SqlResult`
- [postgresql-edits](postgresql-edits.md): edits in the cell and node edits of a JSON cell
- [postgresql-reads](postgresql-reads.md): the read that fills a window
