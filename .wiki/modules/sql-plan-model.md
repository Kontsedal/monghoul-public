---
title: The plan model of every engine (the model, the rules and the plan table)
type: module
covers:
  - src/shared/providers/plan/planModel.ts @0687755f83e5
  - src/shared/providers/plan/planMath.ts @21e16b1c9d4d
  - src/shared/providers/plan/planDepth.ts @dcb972697b20
  - src/shared/providers/plan/planModel.postgresql.ts @8cf316295ff9
  - src/shared/providers/plan/planModel.clickhouse.ts @722802dea90c
  - src/shared/providers/plan/planModel.sqlite.ts @52a47d622cc4
  - src/shared/providers/plan/planModel.mongodb.ts @d5eda15a2feb
  - src/shared/providers/plan/planFindings.mongodb.ts @111f446caddd
  - src/shared/providers/plan/planIndexes.mongodb.ts @8d89ccb5d905
  - src/shared/providers/plan/planDescriptions.mongodb.ts @b062abf5244b
  - src/shared/providers/mongodb/mongodbExplain.ts @8528540959dd
  - src/shared/providers/mongodb/mongodbExplainTree.ts @f64b9bbddd0a
  - src/renderer/results/views/explainView/explainView.controller.ts @90d35276785e
  - src/renderer/results/views/explainView/explainView.indexes.ts @6e90a0a9734e
  - src/renderer/results/views/explainView/explainView.history.ts @96a93283e969
  - src/renderer/results/views/explainView/components/planCandidates.tsx @66d23c726374
  - src/renderer/results/views/explainView/components/planNodePanel.tsx @1c87a43c06e7
  - src/renderer/features/mongodbQuery/queryToolbar/queryToolbar.explainMenu.ts @caf6fed74586
  - src/shared/providers/plan/planFindings.ts @d53c253311ab
  - src/shared/providers/plan/planFindings.postgresql.ts @ffc5c75f1a95
  - src/shared/providers/plan/planFindings.clickhouse.ts @cfa63e4286bb
  - src/shared/providers/plan/planFindings.sqlite.ts @a4a0c84e8afa
  - src/shared/providers/plan/planFilterColumns.postgresql.ts @5e096a638dc1
  - src/shared/providers/plan/planStatement.ts @b60ba23e7297
  - src/shared/providers/sql/sqlRelations.ts @440605d3cb6e
  - src/shared/providers/plan/planDescriptions.postgresql.ts @2524867cf1d2
  - src/shared/providers/postgresql/postgresqlPlan.ts @10d76fbcb907
  - src/shared/providers/postgresql/postgresqlPlanFields.ts @b6250f6c2348
  - src/shared/providers/sqlite/sqlitePlan.ts @ce3141d1d978
  - src/shared/providers/clickhouse/clickhousePlan.ts @51a013eaf3c6
  - src/renderer/results/views/explainView/planModel/planDocument.ts @49ee5398e675
  - src/renderer/results/views/explainView/planModel/planTable.ts @6e6ee281b80e
  - src/renderer/results/views/explainView/planModel/planFormat.ts @026018940096
  - src/renderer/results/views/explainView/planModel/planText.ts @cf4756d3547a
  - src/renderer/results/views/explainView/planModel/planStrip.ts @78be2db4a813
  - src/renderer/results/views/explainView/planModel/planCompare.ts @f044ba1601c4
  - src/renderer/results/views/explainView/components/planTreeGrid.tsx @14b8078f2761
  - src/renderer/results/views/explainView/components/planSection.tsx @800223750342
  - src/sidecar/mcp/answers/explainAnswer.ts @5219bb788150
edges:
  - {type: uses, target: postgresql-runs-result-views.md}
  - {type: related, target: postgresql-runs-route.md}
  - {type: related, target: clickhouse-reads.md}
  - {type: related, target: sqlite-queries.md}
  - {type: related, target: mcp-tools.md}
  - {type: related, target: ../pitfalls/postgresql-plan-numbers-that-do-not-compare.md}
  - {type: related, target: ../pitfalls/clickhouse-explain-analyze-and-index-counts.md}
  - {type: related, target: ../pitfalls/sqlite-plan-lines-name-the-alias-only.md}
  - {type: related, target: ../pitfalls/explain-shape-realities.md}
  - {type: related, target: plan-view-look.md}
  - {type: tested-by, target: ../../src/shared/providers/plan/__tests__/planModel.mongodb.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/plan/__tests__/planFindings.mongodb.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/plan/__tests__/planMath.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/plan/__tests__/planModel.postgresql.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/plan/__tests__/planFindings.postgresql.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/plan/__tests__/planDepth.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/views/explainView/planModel/__tests__/planTable.client.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/answers/__tests__/explainAnswer.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The plan model of every engine

This page covers the plan of a PostgreSQL, ClickHouse or SQLite statement, and MongoDB's explain,
after the server has answered. It holds the model, the rules that read the model, and the table that shows it. The
request, the options and the run are on [postgresql-runs-route](postgresql-runs-route.md). The
view's controller and the plan history are on
[postgresql-runs-result-views](postgresql-runs-result-views.md).

The trap: the model holds numbers of four engines in one shape, and each engine's numbers mean
something else. A rule or a column that reads a metric must know which engines give it, and what the
metric counts there.

## Where the code is

`src/shared/providers/plan/` has no React and no sidecar code, so the window, the sidecar and the
MCP tool read a plan with one set of code. The renderer paths below are under
`src/renderer/results/views/explainView/`.

| File | What it holds |
|---|---|
| `plan/planModel.ts` | `PlanModel`, `PlanNode`, `PlanMetrics` (every metric optional), `PlanSummary`. |
| `plan/planMath.ts` | `derivePlanMetrics`: self time, share, self cost, cost share, own buffers, estimate factor. |
| `plan/planDepth.ts` | `PLAN_DEPTH_MAX` and `capPlanDepth`. |
| `plan/planModel.<engine>.ts` | An engine's adapter: the server's plan to a `PlanModel`, with the findings. |
| `plan/planFindings.ts` | `PlanFinding`, `sortFindings`, `withSuccess`. |
| `plan/planFindings.<engine>.ts` | An engine's rules. |
| `plan/planFilterColumns.postgresql.ts` | A filter text to the columns an index can take. |
| `postgresql/postgresqlPlan.ts`, `sqlite/sqlitePlan.ts`, `clickhouse/clickhousePlan.ts` | The reader of the server's answer into the engine's own tree. |
| `planDocument.ts` | `planModelOfDocument`: the document of a result to a model. |
| `planTable.ts` | The columns, the rows, the filter and which branches start closed. |
| `planFormat.ts`, `planText.ts` | The words and numbers of the view, and the copies. |
| `planStrip.ts` | The order of the findings in the strip, and the verdict that opens it. |
| `planCompare.ts` | A plan beside an older plan. |
| `components/planTreeGrid.tsx`, `planSection.tsx` | The treegrid, its keyboard, the header and the strip. |
| `src/sidecar/mcp/answers/explainAnswer.ts` | The model as the JSON that `query_explain` answers. |

## The pieces

- An adapter takes the engine's tree and gives a `PlanModel`: a summary and one root `PlanNode`.
  It fills only the metrics its engine gives, so a missing number is absent and is not 0.
- The adapter gives each node's `totalMs` by its engine's rules. It is the time with the nodes
  under the node. `derivePlanMetrics` is the one place that subtracts and divides, so the
  engines agree. It copies the tree and does not change it.
- The adapter attaches the findings last (`postgresqlFindings`, `sqliteFindings`,
  `clickhouseFindings`, `mongodbFindings`), from the same capped tree the model came from.
- The window builds the model in `planModelOfDocument` from the result's document, so the shown
  plan, the plan history and the copies use one model. The statement, when the window knows it, goes in too: SQLite gets its words for its tables and PostgreSQL its schemas (`planStatement.ts`). A restored result and the MCP answer pass it the same way.
- The MCP answer builds the same model from the result (`planModelOfResult`), so an assistant
  and the plan view say one thing about one plan.

## The rules of self time and share

- A node's self time is its total less the totals of the nodes it holds, and at least 0.
  The nodes it holds are its children. A child whose time another node holds (`timeOwner`) is not
  one of them. The nodes whose `timeOwner` it is are. A CTE runs when a CTE Scan reads it, so the
  CTE Scan holds the CTE's time. A CTE Scan reads the CTE of its own query scope: the InitPlan of
  that name on the nearest node above it. Two subqueries can each define a CTE of one name. A node's time is at least the times it holds (`heldTimes`).
- A CTE read by two CTE Scans or more is held by the reader with the largest `totalMs`. On a tie,
  the first in plan order holds it (`ownCtes`). The CTE is materialized once. The scan that ran it
  is the one whose time holds the CTE's steps. With the first reader as the owner, a CTE of 1.8 ms
  can sit under a scan of 0.004 ms. The Time view would then draw it wider than its parent
  (`pg18-cte-two-readers.json`, captured on PostgreSQL 18).
- The share is the self time over the sum of all self times. The root's time is not the base.
  So the shares of a plan add to 100%, even when rounding makes the root's time differ from that sum.
- PostgreSQL gives the time and the rows of one loop. The total over all loops is the time of
  one loop times the loops, over the processes under a Gather. See the pitfall on the numbers.
- A plan with no time has no share of time. Each node then has a self cost, which is its cost
  less its children's cost, and at least 0. The cost share is over the sum of the self costs. The
  root's cost is not the base, because a Limit passes up less cost than its input has.
- A node that is near workers or a subplan, or whose parts gave more than it did, is
  `approximate`, and the view marks its time with `~`.
- The misestimate factor is the larger of the estimate and the actual rows over the smaller. It
  is per loop, and each count is at least 1. The rules skip the root, because no node reads its
  estimate. A wrong root estimate changes no choice of the planner. A bitmap node has no factor at all (see the pitfall).
- A finding's `weight` is the share of the node it names, or the cost share when the plan has no
  time. A rule with no such number gives 0 and the findings keep the plan's order.
- The PostgreSQL rules read their shares from `sharesOf`: of the time, else of the estimated cost,
  else of the rows read. An ANALYZE with TIMING OFF has rows and loops but no time, so its
  filtered scan is still a warning, and the success does not show beside it. The text says which
  share it is ("of the plan's estimated cost"). `pg17-filtered-timing-off.json` captures this case.

## The caps

- PostgreSQL's reader takes at most 10,000 nodes (`PLAN_NODE_LIMIT`). It is a guard that a real
  plan does not reach. The reader uses a stack, so a deep plan cannot overflow it.
- Every adapter cuts the server's plan at 200 levels (`PLAN_DEPTH_MAX`, `capPlanDepth`) and ends
  it with one "More steps" node that says how many steps it does not draw. The reason is
  recursion: the model, the math, the findings and the table walk the tree. A plan can be 10,000
  levels deep, and the readers use stacks, so the cap is the only recursion limit.
- A large plan opens with its quiet branches closed: over 40 nodes, each branch under 1% of the
  plan (`initiallyClosed`).

## The plan table

- `planColumnsOf` picks the columns from what the nodes hold. The measure is the self time when
  a node has one. It is the self cost when no node has actual rows and some node has a cost
  share. It is the granules when a node has them, and else there is none. The Est. column needs
  actual rows and an estimate. Loops shows when a node ran more than once. A run with TIMING OFF
  shows rows and loops, and no cost beside measured rows.
- A header, a width and a cell are in `planGridCells.tsx` by column key, and the grid's rows,
  header and keyboard are in `planTreeGrid.tsx`. A text copy is in `planText.ts`, which reads the
  same columns.
- The keyboard is one tab stop: the arrows, Home, End, Enter, Escape and `/` for the filter. A
  filter keeps each match with its ancestors and dims the rest.
- **The look of the plan view** has its own page: [plan-view-look](plan-view-look.md). It holds
  the colour roles, the verdict, the group rows, the hierarchy, the step panel and the narrow plan.
- **The Time view** has its own page: [plan-time-view](plan-time-view.md).
- **Action labels.** An action with a statement is a button, so its label is a short verb phrase
  (`copyLabelOf`: Copy index, Copy ANALYZE statement, Copy command). Each engine's findings pass
  `withActionLabels`, which keeps a rule's explaining sentence as `why`, said above the statement.
  `planActions.client.test.ts` walks every capture of the four engines and fails on a button label
  over 28 characters or with a full stop. `layout:check` does not catch a clipped label here,
  because the panel scrolls sideways and the overflow rule counts that as reachable. The Top N scene
  holds the case, and the panel's copy button wraps.
- **Filter steps** has no row at rest. `planSection.tsx` opens it from `/` on the grid at any size.
  On a plan of `FILTER_MIN_STEPS` (8) or more (`stepCountOf`), a search button in the header's
  action group also opens it. The button is `aria-pressed` while a filter is set. Escape clears and
  closes it and gives the focus back to the button or the grid. An empty field closes on blur, and a
  new plan (`plan.summary`) closes it.
- **How to read this plan** is a `?` button (`planLegendButton.tsx`) with a legend of rows, a term
  and its meaning (`legendRows`), from the column headings' own tips.
- Every number shows once. The readout above the table holds the plan's totals, and the table
  holds the steps. A data change says its rows to change, and not ModifyTable's 0.

## How to change the common things

- **Statements to copy.** A PostgreSQL index statement names the plan's schema, else the schema
  the statement gives, else the bare name when the statement names it bare, else no statement. A
  SQLite one names a table only from the line's `AS` or the statement. A column read through a
  `::text` cast adds a `PlanFindingAction.note` (`castNote`). An action with no statement shows as
  a line in the step panel. Why the statement needs more than the plan:
  [plan text does not name the table](../pitfalls/postgresql-plan-text-and-the-table-it-names.md).
- **Add a rule.** Write a function of a node pair in `planFindings.<engine>.ts` that returns a
  `PlanFinding` or nothing, and call it in the engine's `...Findings`. Name it `pg.`, `ch.` or
  `sq.` and a word (`mg.` on MongoDB). Put each threshold in a named constant with its reason. Set `weight` to the
  share. Give an action a statement only when the rule is sure of the table and the columns.
  Add the case and the non-case to the engine's test, such as `planFindings.postgresql.client.test.ts`
  in `src/shared/providers/plan/__tests__/`.
  A rule states what the plan measured and gives no order. A rule that needs a measure must
  check that the plan ran (`isAnalyzed` on PostgreSQL).
- **Add a column.** Add its key to `Column` and its rule to `planColumnsOf` in `planTable.ts`.
  Add its width, header and cell in `planGridCells.tsx`, and its text in `planText.ts`. Add the
  number's format to `planFormat.ts`, so the table and the copy say one thing.
- **Add a metric.** Add the optional field to `PlanMetrics`, fill it in the adapter, and compute a
  derived number only in `planMath.ts`. Add the field to the MCP answer when an assistant needs it.
- **Add an engine.** Write the reader, the adapter and the rules, and add the engine to
  `planModelOfDocument`. Add it to `planModelOfResult` in `explainAnswer.ts` when `query_explain`
  answers for it; MongoDB's is refused there, and its assistants read `.explain()` as a result.

## MongoDB

- `mongodbExplain.ts` reads the document into one tree of stages: a find's winning plan, an
  aggregate's stages under a `pipelineRoot`, each shard's plan under a `Shard` stage. Its tree
  readers are in `mongodbExplainTree.ts`. They read the classic engine's `executionStages`, the
  slot-based engine's `queryPlan` with the numbers of its operators by `planNodeId`, and the
  rejected plans, per shard for a sharded find. The shapes are on [explain-shape-realities](../pitfalls/explain-shape-realities.md).
- A sharded aggregate's root holds the merger part's stages, and `$mergeCursors` holds each shard's
  pipeline. A stage with `sequential` runs its children in order, so only those get
  the pipeline subtraction; the shards keep their own times. A stage with `namespace` (a shard, a
  `$unionWith`'s `$cursor`) names the collection of the stages under it.
- `planModel.mongodb.ts` gives one node per stage. `rowsActual` is `nReturned`, `rowsRead` the
  documents examined, `keysRead` the keys examined (a metric added for MongoDB), `memoryKb` a SORT's
  data sorted and `diskKb` a spill. The summary's mode is `estimate` for `queryPlanner` and
  `analyze` otherwise, its options the verbosity, and `rowsRead` and `keysRead` the totals with each
  `$lookup`, `$graphLookup` and `$unionWith` read added. `executionMs` is the server's elapsed time:
  a find's, or a pipeline's `$cursor`'s, which holds the stages that pull from it. A
  count's or a write's counters are Run facts (`Counted`, `Would modify`).
- A shard row and a merge row hold no time: their elapsed time is the extra Elapsed on the shard, or
  Elapsed with the merge. The merger part's rows say the server gives no numbers for them.
- Every MongoDB node with a time is `approximate`: each time is an estimate or holds one.
- An aggregate's root is `Pipeline` (`MONGODB_PIPELINE`), which `tableRootsOf` does not draw, so the
  stages are the top rows in their order with the `$cursor`'s plan under the `$cursor`. A stage's
  estimate holds the stages before it, so a later stage's `totalMs` is its estimate less the one
  before. A sub-pipeline's stages carry no time. A separate pipeline section was rejected because
  one table holds the whole query, the filter and the keyboard reach every stage, and the
  `$cursor`'s plan closes like any branch.
- `PlanModel.rejected` holds the rejected plans as small trees, with each trial's totals when the
  explain ran every candidate.
- The rules (`planFindings.mongodb.ts`, `mg.`) are insights with fixed thresholds, each on the
  node it names. A read's examined and kept documents are the node's own, so a `$group`
  over a pushed-down plan does not read as a wasteful scan. With no time, a finding weighs as the
  part of the examined documents the node did not keep.
- A COLLSCAN gets `mg.collscan` only. Its title gives what it examined and returned, so
  `mg.low-efficiency` and `mg.moderate-efficiency` skip it: one finding for one fact. It is a
  warning only under their low-yield thresholds. Its text says the cause only as far as the plan
  shows it: a `$natural` hint, a rejected plan that reads an index, or no index.
- Each shard runs its own plan, so a finding under a `Shard` stage names the shard in its title
  ("... on shard01", `onShards`). Two shards' findings would otherwise read as one in the strip.
- An index offer is a `ddl` action with the `createIndex` command in `sql` and the keys in
  `createIndex` (`PlanIndexProposal`). The proposal has the collation the command names and the
  effective collation the server wrote at `queryPlanner.collation`. The ESR builder is
  `planIndexes.mongodb.ts`, run for each plan a stage is in (`offerOf`). That is a find's, a `$cursor`'s, or
  a shard's, each with its own collection. It reads no branch of an `$or` or a `$nor`, so a filter with
  no other condition gets no offer. It keeps an `_id` sort key. It takes a `$sort` only before the
  first stage that reshapes or adds documents (`TRANSFORM_STAGES`). Two known array fields get no offer. The
  controller drops an offer that an index of the collection serves the same way
  (`explainView.indexes.ts`), reading the current collection and each other collection an offer
  names. It compares the whole effective collation, every field but `version`, and claims no
  coverage when the plan does not give it. A hidden index that would serve
  turns the offer into a `collMod` command through `db.runCommand`. An offer on the collection
  behind a view stays and names its target (`labelViewOffers`). An offer with a collation names
  its index with a hash of the collation's fields as the command names them (`collatedIndexName`).
  `fitted` gives it a name the index list does not hold. An offer on another collection carries the operation's
  collation, simple included, from `proposalOptions`. The step panel's Create index opens the `create-index` window with the keys,
  the collation and the name. A SQL
  action has no `createIndex`, so it stays a copy.
- The step panel (`planNodePanel.tsx`) says a fact one time: a step with a finding drops its
  description. `findingBody` drops each sentence of a finding that only says its title, and
  `isLongCondition` puts a condition of more than about four lines in a closed section.
- In a compare, `groupOf` names a pair only when both columns show, and a plan with no measure has
  no `measureBefore`. Below the wide tier `compareColumnsOf` keeps the compared
  numbers: it drops Share first, then Est. rows, then the Rows pair, and keeps the measure pair.
- A filter draws a match at full contrast, the rows on its path in `--plan-fg-2`
  (`PATH_TEXT`), and the other rows in `--plan-fg-3` with `--plan-bar` and
  `--plan-mark` muted (`DIMMED_TEXT`). Half opacity was rejected because it gives 2.8:1 to 3.1:1 on
  the light ground.
- `planColumnsOf(nodes, engine)` gives MongoDB `PlanColumns.mongodb`: Rows reads Returned, and
  Examined (with the examined-to-returned ratio over 1) and Keys show. Loops never show.
- The plan history of a MongoDB query tab is `explainView.history.ts`, the SQL tab's
  `createPlanHistory` over the tab's explain documents. The result viewer builds it with the first
  Explain view and keeps it, because a Run disposes the Explain view's member.
- Explain's menu (`queryToolbar.explainMenu.ts`) gives the verbosity: Query planner, Execution
  stats (the default) or All plans, kept in the window's key-value store.

## Not built

- The misestimate rule weighs a node by the share of its branch, or of the Nested Loop it drives. It
  does not weigh the effect of a wrong estimate on the rest of the plan.

## Related

- [postgresql-runs-route](postgresql-runs-route.md): the Explain request, the options and the run
- [postgresql-runs-result-views](postgresql-runs-result-views.md): the controller and the history
- [clickhouse-reads](clickhouse-reads.md) and [sqlite-queries](sqlite-queries.md): each engine's Explain
- [mcp-tools](mcp-tools.md): `query_explain`
