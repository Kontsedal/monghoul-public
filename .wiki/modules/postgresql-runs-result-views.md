---
title: The other views of a SQL result (JSON cells, the plan view, the chart)
type: module
covers:
  - src/renderer/features/sqlQuery/json/providerJson.ts @9cf6adc70b15
  - src/renderer/features/sqlQuery/json/providerQuery.expansion.ts @6bcee7352a6d
  - src/renderer/features/sqlQuery/json/providerQuery.nodeMenu.ts @e35fcebdbfee
  - src/renderer/features/sqlQuery/json/providerJsonPanel.tsx @1f587c358cc0
  - src/renderer/results/views/tableView/nestedDataViewer.tsx @4b143695cd80
  - src/renderer/results/grid/expandedGridRow.tsx @1c57b2e592df
  - src/renderer/results/grid/complexCellHover.tsx @d9846780dc7c
  - src/shared/providers/postgresql/postgresqlPlan.ts @10d76fbcb907
  - src/renderer/features/sqlQuery/plan/providerQuery.plan.ts @5fc140289c69
  - src/renderer/results/views/explainView/planModel/explainView.postgresql.ts @e48dc78775b5
  - src/renderer/results/views/explainView/components/planTreeGrid.tsx @14b8078f2761
  - src/renderer/results/views/explainView/planModel/planTable.ts @6e6ee281b80e
  - src/renderer/results/views/explainView/explainView.planView.ts @f5f9eb093df6
  - src/renderer/results/views/explainView/planModel/planCompare.ts @f044ba1601c4
  - src/renderer/results/views/explainView/planModel/planDocument.ts @49ee5398e675
  - src/renderer/features/sqlQuery/plan/providerQuery.planHistory.ts @0afc3d0e3623
  - src/renderer/results/views/explainView/components/planHistoryMenu.tsx @8e83f17cb42f
  - src/renderer/features/sqlQuery/resultArea/providerQuery.chart.ts @c5921f5e755d
  - src/shared/providers/sql/sqlChart.ts @bc2a959d0715
edges:
  - {type: uses, target: postgresql-runs-results.md}
  - {type: related, target: postgresql-result.md}
  - {type: related, target: postgresql-edits.md}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/json/__tests__/providerJson.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/json/__tests__/providerQuery.expansion.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/json/__tests__/providerQuery.nodeMenu.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/plan/__tests__/providerQuery.plan.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/plan/__tests__/providerQuery.planHistory.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/views/explainView/planModel/__tests__/planCompare.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/postgresql/__tests__/postgresqlPlan.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/resultArea/__tests__/providerQuery.chart.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/sql/__tests__/sqlChart.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The other views of a SQL result

This page covers the views of a SQL result that are not the plain grid. They are a JSON cell that
expands into a tree, the plan view of an Explain, and the chart. The grid itself is on
[postgresql-runs-results](postgresql-runs-results.md). Read it before you change how one of these
views reads a SQL result.

The trap: each view is MongoDB's own component over SQL data. `readSqlJson` and
`sqlChartDocuments` write MongoDB's Extended JSON forms, so a plain object such as
`{"$ref": ...}` needs its mark, or the viewer reads it as a type.

## Where the code is

| File | What it holds |
|---|---|
| `features/sqlQuery/json/providerJson.ts` | `readSqlJson`, `peekJsonTree` and `MAX_DEPTH`. |
| `features/sqlQuery/json/providerQuery.expansion.ts` | `createJsonExpansion`: the open panels. |
| `features/sqlQuery/json/providerQuery.nodeMenu.ts` | `createJsonNodeMenu`. |
| `features/sqlQuery/json/providerJsonPanel.tsx` | The open tree of a JSON cell. |
| `src/shared/providers/postgresql/postgresqlPlan.ts` | `readPostgresqlPlan` and the plan's scan for the badge. |
| `src/shared/providers/postgresql/postgresqlExplain.ts` | The Explain prefixes and `isPostgresqlPlanShape`. |
| `features/sqlQuery/plan/providerQuery.plan.ts` | `createProviderPlan`. |
| `results/views/explainView/planModel/explainView.postgresql.ts` | The plan's document and the scan badge's stats. |
| `results/views/explainView/planModel/planDocument.ts` | `planModelOfDocument`: the plan model of a document. |
| `results/views/explainView/planModel/planCompare.ts` | `comparePlans`: a plan beside an older plan. |
| `features/sqlQuery/plan/providerQuery.planHistory.ts` | `createPlanHistory`: the tab's last five plans. |
| `features/sqlQuery/resultArea/providerQuery.chart.ts` | `createProviderChart` and `draftChartInputs`. |
| `src/shared/providers/sql/sqlChart.ts` | `sqlChartDocuments` and `sqlChartColumnTypes`. |

The renderer paths in the table are under `src/renderer/`.

## JSON cells

- A `json` or `jsonb` cell is MongoDB's nested value. `readSqlJson` reads the cell's exact text
  and runs no SQL.
- A number that a JavaScript number writes back as other text keeps its digits as `$numberLong`
  or `$numberDecimal`. MongoDB's viewer draws that as the text.
- Four values do not expand, and the cell's title says why. They are a key two times in one object,
  a value deeper than 512 levels (`MAX_DEPTH`), a cut value, and a text that is not JSON.
- A one-key object whose key starts with `$`, such as `{"$ref": ...}`, is an object and not an
  Extended JSON type. `readSqlJson` marks it with `markPlainJson`, and `isExtendedJSONType`
  answers false for a marked object.
- A lookup's peek reads its `json` and `jsonb` columns with the same reader (`peekJsonTree`).
- An object or an array draws MongoDB's preview (`HighlightCellValue`). A scalar draws MongoDB's
  look of the value. Keys that are integers come first.
- `createJsonExpansion` opens one panel a row. `entries` puts the panel under its row for the
  virtualizer. A new page, a sort, a new page size and a new result close each panel.
- A click, Enter or Space opens `NestedDataViewer` in `ExpandedGridRow`. F2 still inspects. A
  double-click on a cell that expands does nothing, as on a MongoDB tab.
- A cell that the grid draft changed shows its staged text. `createJsonExpansion` reads it through
  `useStaged`, which the controller binds to `edit.stagedOf`. A staged NULL or DEFAULT has no tree.
- The tree gives each node its segments, such as `['items', 2, 'sku']` (`NestedNodeRef`). The
  dotted path cannot name a node, because a key can be `a.b` or `[0]`.
- A double-click on a leaf calls `onEditNode`. It opens the anchored editor on the node's row, or
  warns why the value cannot be edited. The rules are on [postgresql-edits](postgresql-edits.md).
- A right-click opens `createJsonNodeMenu`: Edit Value, Unset Field, Copy Value, Copy Key, Copy
  Path, Select Row and Insert Row, in MongoDB's sections. Edit Value, Unset Field and Insert Row
  show only on a result that can take edits.
- Edit Value and Unset Field are off with the node edit's reason. Unset Field is off on the value
  itself and on an array item. Copy Value copies the node's exact text.
- A ClickHouse JSON, Map or Tuple column cannot be edited, so its node rows are off with the
  engine's reason.
- `ExpandedGridRow` and `useComplexCellHover` are in `results/grid/`. MongoDB's table view uses
  the same two.

## The plan view

An Explain result opens on MongoDB's Explain view, which draws the plan as a tree-table. How each
part looks is on [plan-view-look](plan-view-look.md), and the plan model is on
[sql-plan-model](sql-plan-model.md).

### What Explain sends

- By default, Explain sends `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ` before a read and `EXPLAIN
  (FORMAT JSON) ` before a data change, because ANALYZE would run the write. The two requests and
  `postgresqlExplainPrefix` are in `postgresqlExplain.ts`, so the server and the window read one
  definition.
- The window cannot classify a statement. The run's answer and its result carry the Explain request
  (`SqlExplainRequest`, `{ mode, options }`), and the window rebuilds the prefix from it
  (`explainPrefixOf`). Do not read the request from the prefix's length.
- A choice in the Explain menu sends `uiState:providerState`, and each window reads the connection's
  provider state again (`serverPush.uiState.ts`).

### From the result to the plan model

- A plan is a result of one row of one `json` column `QUERY PLAN` that holds `[{"Plan": ...}]`
  (`readPostgresqlPlan`). Therefore a typed `EXPLAIN (FORMAT JSON)` shows the plan too. A cut plan
  and a text plan keep their Table and JSON views.
- `createProviderPlan` tests the result with its engine's `planShape` (`sqlClientAdapters.ts`). A
  result of that shape loads the plan's chunk (`providerQuery.planMember.ts`), whose reader
  (`sqlPlanReaders.ts`) reads the plan. See
  [boot-critical-path](../decisions/boot-critical-path.md), "The plan and the chart load on first
  use".
- A pick of Table or JSON holds for that result only, so the tab's stored view stays the view of row
  results.
- `postgresqlPlanFields.ts` reads each node's fields (buffers, sort, hash, workers, removed rows).
  It also reads the root's: planning buffers, JIT, triggers and settings. `planModel.postgresql.ts` gives the
  engine-neutral `PlanModel`, and `planMath.ts` its self times, shares and own buffers. The model,
  the math and the findings of each engine are in `src/shared/providers/plan/`, so the sidecar reads
  a plan with the same code as the window.
- With ANALYZE, the reader also reads each node's actual rows, loops, times and removed rows, and
  the root's `Execution Time` and `Planning Time`. PostgreSQL gives the numbers of one loop, so
  `actualRowsOf` multiplies by the loops.
- An estimate's cost share is a node's self cost over the sum of the self costs. A node whose input
  costs more than it, such as a Limit, is approximate (`planMath.ts`).
- The nodes under a Gather divide their time by the loops of its first child. Those are the
  processes that took part, with the leader only when `parallel_leader_participation` is on.
- A CTE Scan reads the CTE of its own query scope, so two subqueries that define `x` keep their own
  timing owner.
- Each adapter cuts a plan at `PLAN_DEPTH_MAX` levels (`planDepth.ts`). A "More steps" node ends
  each branch that goes deeper, and says how many steps it does not draw.

### The names of tables

- A row shows how a read finds its rows after its name (`PlanNode.access`). SQLite's model gives it
  from the step's fields: `USING INTEGER PRIMARY KEY (rowid=?)`, `orders_by_day, covering
  (placed_at>?)`.
- The statement's words for its tables come from `planStatement.ts` over the shared scanner
  `sqlRelations.ts`, so the view, the history and the MCP answer read one rule. `SCAN o` reads `SCAN
  orders o`, and the findings name the table.
- An index statement names a table only when its identity is confirmed. For SQLite that is the plan
  line's `AS`, or the statement's word for it. The file's table list alone confirms nothing.
- For PostgreSQL it is the plan's `Schema`, else the schema the statement gives the relation. The
  bare name counts only when the statement names it bare (`postgresqlRelationSchema`).
- A plan of another session reads the draft's text of the same revision (`PlanSource.names`).

### The table

- The controller's `planView` (`explainView.planView.ts`) holds the selection, the closed rows, the
  filter and the open findings strip, keyed by the plan model. `planSection.tsx` draws the header,
  the readout, the findings strip, the filter and `planTreeGrid.tsx`. MongoDB's explain draws in the
  same section ([sql-plan-model](sql-plan-model.md), "MongoDB").
- `planTable.ts` gives the columns and the rows. A timed plan shows "Self time, ms" and Share, a
  6 px bar with its percent. A wide table with room adds "Total, ms". A plan with no time shows the
  planner's self cost and its share. A ClickHouse read shows its granules, and SQLite has no
  measure. Est. rows and Loops show only when the plan has them.
- The rows are 28 px high, with the step's name in sans and its identifiers and numbers in mono. No
  line stands under a heading or a readout label (`InfoTip underline="none"`).
- A plan over 40 nodes (`LARGE_PLAN_NODES`) starts with each branch under 1% of the plan closed.
- The node column grows to 28rem and a last track takes the room left, so the numbers stay near the
  names in a wide box.
- The grid's keys act only while the grid itself holds the focus, because the step panel can sit
  inside the grid.

### The header, the badge and the copies

- `planFormat.ts` gives the readout with each number one time, the header's sentence
  (`modeSentence`), the candidate line beside an index statement (`candidateNote`) and the cell
  formats.
- The readout says Execution for the run's time. A data change plan says its rows to change, never
  ModifyTable's 0. A ClickHouse EXPLAIN ANALYZE readout has Execution, Rows read and Peak memory
  (`ClickhouseDraftPlanAnalyze`).
- `modeSentence` says the mode and what ran: "Analyze with buffers. The query ran in a read-only
  transaction to measure it." The read-only words show only for a PostgreSQL read the app's Explain
  sent. The copies keep the server's words (`modeWords`).
- With TIMING OFF the sentence says "Row counts only", and the table shows rows and loops in place
  of a measure (`planColumnsOf`, `timingNote`).
- `planStrip.ts` gives the model's findings in the strip's order: a warning first, then a note, then
  a success, and the larger share first in each. `planVerdictOf` gives the strip's line. With a
  warning it shows the first finding with Show step, and counts the rest by kind, such as "2 more
  problems and 1 note". With none it names the step of the most time or cost.
- The result header's scan badge takes `postgresqlExplainStats`, in the Table and JSON views. While
  the Explain view shows the plan, the bar draws no badge. The popover shows its `estimate` in place
  of counts. A plan that reads a table in full and one through an index says `Seq and index scans`,
  and not `Seq Scan`.
- The Copy menu gives the plan as text and as Markdown (`planText.ts`) and the server's raw answer.
  `createProviderPlan` gives the raw answer and, when this window ran the result, the statement
  (`source`).

### The step panel

- `planNodePanel.tsx` shows the title and its identifiers, two to four key numbers, the conditions,
  and the findings with their statements, notes and Copy. Closed disclosures hold the rest: Planner
  numbers, Buffers and I/O, and the engine's fields. The panel is a size container, so its key
  numbers stack under 260 px.
- It is 340 px wide and sits beside the table when the plan box is 1,100 px wide or more
  (`SIDE_PX`). From 520 px (`PLAN_MIDDLE_PX`) to that width it sits under the selected row. Below
  that it takes the table's place.
- In that narrow place the panel takes the focus when it opens. Back to plan gives the focus back to
  the grid and scrolls the selected row into view.
- A column read through a `::text` cast gives its index statement a `note` of the column type it
  holds for. The panel shows the note under the statement. An action with no statement shows as a
  line, in the panel and in the copies.

### The findings

- The findings of a SQL plan are its plan model's. PostgreSQL's rules are in
  `planFindings.postgresql.ts`, and each threshold is a named constant there.
- A **filtered scan** (`pg.filtered-scan`) is a Seq Scan of EXPLAIN ANALYZE that read more than
  10,000 rows. Its filter removed 90% or more of them, and it holds 10% or more of the plan. A
  share is of the time, or of the estimated cost when the run timed no step. The badge takes the
  caution tone.
- `pg.misestimate` does not fire on the root, because no node reads the root's estimate. The input
  of a Limit root keeps the rule, because the Limit's cost reads that estimate. A step that a Limit
  stopped early gets none (`stoppedEarlyOf`), because it ran part of its rows. BitmapAnd, BitmapOr
  and Bitmap Index Scan get none, because their rows do not compare with the estimate.
- Lossy heap blocks are a finding only when the recheck removed more rows than it kept and the node
  holds 10% or more. With no exact block the text says that BRIN gives whole blocks by design, and
  it names no setting (`pg17-brin-default.json`).
- The other PostgreSQL rules are these:
  - An index scan whose filter removed most rows.
  - A row estimate off by 10 times.
  - An inner side that ran 1,000 times or more.
  - A sort, hash or bitmap that did not fit in memory.
  - Heap fetches.
  - Fewer workers than planned.
  - A sort under a Limit.
  - Blocks from outside PostgreSQL's shared buffers.
  - JIT time.

  One success shows when no finding is a warning.
- A finding gives a `CREATE INDEX` only when the condition parses into simple `column op value`
  terms joined by AND (`planFilterColumns.postgresql.ts`).
- The scenes are `PostgresqlDraftPlan` (ANALYZE with a node selected),
  `PostgresqlDraftPlanEstimate`, `PostgresqlDraftPlanWrite`, `PostgresqlDraftPlanParallel`,
  `PostgresqlDraftPlanSpill` and `PostgresqlDraftPlanLarge`.

## The plan history and the compare

- `createPlanHistory` keeps the last five plans of the tab in memory (`PLAN_HISTORY_MAX`), each with
  its time, request, document, source and model. It lives in `createProviderPlan`, per tab, so a
  switch to Table or JSON keeps it. A plan result joins one time by its operation, a typed EXPLAIN
  too. A statement that is known later fills its entry.
- The header's menu (`planHistoryMenu.tsx`) reads `Plan 3 of 5 · 14:02 · 10.4 ms` and shows from two
  plans. Show picks an older plan, which the view draws in the latest's place with a line and "Show
  the latest". A new plan takes the view back to the latest.
- Compare with picks a baseline. `comparePlans` matches the nodes by kind, relation, alias and
  index: at the same path first, then anywhere. Two of one identity left on a side match nothing.
  Two statements compare by their exact text, the ends trimmed.
- The table puts Previous and then Current under the measure's heading and, in the wide and middle
  tiers, under Rows. A cell says `4.61`, and the copies say "self previous 4.61 ms, current 1.20
  ms". A node with no match is marked "new", and a row whose numbers did not change is quiet.
- A baseline node with no match is a gone row, with its name struck through and numbers under
  Previous only. It stands above the new step that reads the same table (`replaced`), else under
  its old parent (`goneParent`). Its row ID is `gone-<id>`, and the keyboard skips it.
- A compare moves the table's tiers up, because Previous needs room. The narrow compare draws its
  measure pair at 3.75rem each. A table under 300 px (`TINY_COMPARE_PX`) keeps the Current measure
  only, because the pair would leave too little room for the step's name.
- The readout reads `10.4 ms → 2.31 ms, 4.5× faster`. The change in words (`changeWordsOf`) uses the
  thresholds of the change colours. The verdict of a compare with no problem says it
  (`compareVerdictOf`). A note says when the mode, the options or the statement differ.
- The copies hold the previous numbers, the Gone line and the notes while a compare is on.
- The scenes are `PostgresqlPlanHistory`, `PostgresqlPlanCompare`, `PostgresqlPlanOlder` and
  `SqliteDraftPlanStatement`. The pushes of the later runs come through `system.onTaskEvent`
  (`.storybook/fixtures/workspacesPlanHistory.ts`).

## The chart

- The draft's Chart view is MongoDB's chart view, on [chart-view](chart-view.md).
  `createProviderChart` makes one document a loaded row with `sqlChartDocuments`, and builds
  `chartViewController` while the view is Chart.
- `createProviderChart` also declares the column types on the documents
  (`declareChartColumnTypes`, from `sqlChartColumnTypes`). An integer, a decimal and a float are
  numbers, a date and a timestamp are dates, a boolean is a boolean, and every other category is
  text. The chart's profile takes a declared type as given, so a text column of digits stays text
  and a number column does not become epoch dates.
- A document's keys are the column names. A repeated name, a name with a dot, an empty name,
  `__type` and `__proto__` take the column ID, as `id (c1)`. A dot in the name becomes `_`, because
  the chart splits a field at a dot.
- A safe integer and a finite float are numbers. Another integer stays `$numberLong`, a decimal
  stays `$numberDecimal`, and a cut value is null.
- `markSqlChartDocuments` makes MongoDB's rounding note (`chartRoundingNote.ts`) say "numeric
  values".
- The configuration saves in the draft's `chart` through `providerTabs.updateView`.
- The model takes its view, configuration, save and documents as inputs. `draftChartInputs`
  gives a draft's, and a Redis console's chart is the same model over its own state. A Redis
  console passes its own documents and declares no types, so the profile reads its values.

## How to change the common things

- **Change a plan rule.** Edit its constant in `planFindings.postgresql.ts`, and the cases in
  `planFindings.postgresql.client.test.ts`.
- **Add a column to the plan table.** Add it to `PlanColumns` in `planTable.ts`, to
  `gridColumnsOf` and `Cell` in `planTreeGrid.tsx`, and to the line of `planText.ts`, so a copy
  says what the table says.
- **Add a row to the node menu.** Add the descriptor and its handler in
  `providerQuery.nodeMenu.ts`, in one of MongoDB's sections, and a case to
  `providerQuery.nodeMenu.client.test.ts`.
- **Change how a column becomes a chart field.** Edit `sqlChartDocuments` in `sqlChart.ts`. Keep
  a name with a dot on the column ID, because the chart splits a field at a dot.

## Related

- [postgresql-runs](postgresql-runs.md): the map of the pages of a PostgreSQL run
- [postgresql-runs-results](postgresql-runs-results.md): the result shell, the grid, the windows
- [postgresql-runs-result-actions](postgresql-runs-result-actions.md): the menus and the exports
- [postgresql-runs-route](postgresql-runs-route.md): the route that adds the Explain prefix
- [postgresql-edits](postgresql-edits.md): node edits of a JSON cell
- [database-map](database-map.md): the lookup's peek
- [chart-view](chart-view.md): the chart editor, the suggestions and the chart kinds
