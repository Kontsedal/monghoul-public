/**
 * The query tab in each state a query can leave it in, as the whole window: the faults here are
 * relationships between toolbar, header, plan badge and views.
 */

import type { Meta, StoryObj } from '@storybook/react';
import { SINGLE_ORDER } from '../../../.storybook/fixtures';
import { CONNECTIONS, PRODUCTION, profileRoutesOf } from '../../../.storybook/fixtures/connections';
import { schemasFor } from '../../../.storybook/fixtures/schemas';
import {
  AGGREGATION_EXPLAIN_PLAN,
  BLANK_EDITOR,
  BUILDER,
  BUILDER_EMPTY,
  BUILDER_FROM_FIND,
  BUILDER_LONG,
  BUILDER_LOOKUP_PIPELINE,
  CHART_VIEW,
  COLLATED_EXPLAIN_PLAN,
  COLLSCAN_EXPLAIN_PLAN,
  CUSTOMERS_TREE_EDITABLE,
  DECIMAL_CHART,
  EMPTY_RESULT,
  EVENTS_TABLE,
  FAILED_QUERY,
  FAILED_QUERY_FULLSCREEN,
  HIDDEN_INDEX_PLAN,
  ID_LIMIT_EXPLAIN_PLAN,
  IN_MEMORY_SORT_PLAN,
  INDEXED_EXPLAIN_PLAN,
  LOOKUP_SCAN_PLAN,
  NEVER_RUN,
  NEWER_VERSION_TAB,
  ORDERS_TABLE_EDITABLE,
  ORDERS_TREE_EDITABLE,
  QUERY_PLANNER_PLAN,
  RAW_VIEW,
  REJECTED_PLANS_PLAN,
  RUNNING_QUERY,
  RUNNING_QUERY_FULLSCREEN,
  SCHEMALESS_QUERY,
  SHARDED_AGGREGATE_PLAN,
  SHARDED_EXPLAIN_PLAN,
  STOPPED_WRITE_QUERY,
  TABLE_VIEW,
  TREE_VIEW
} from '../../../.storybook/fixtures/workspaces';
import {
  CHART_BARS_WITH_LINE,
  CHART_BOXPLOT,
  CHART_DUAL,
  CHART_EMPTY_RESULT,
  CHART_HEATMAP,
  CHART_HEATMAP_WEEKDAY_HOUR,
  CHART_HISTOGRAM,
  CHART_MANY_CATEGORIES,
  CHART_NO_SUGGESTION,
  CHART_ONE_ROW,
  CHART_PERCENT_STACKED,
  CHART_SCATTER,
  CHART_SINGLE_NUMBER,
  CHART_SUGGESTED,
  CHART_SUGGESTED_NARROW
} from '../../../.storybook/fixtures/workspacesCharts';
import { mongodbPlanHistoryPushes } from '../../../.storybook/fixtures/workspacesExplain';
import { NEVER_RESOLVE } from '../../../.storybook/mocks/trpc';
import {
  click,
  doubleClick,
  fill,
  modal,
  press,
  rightClick,
  type SceneStep,
  scrollTo,
  select,
  suggest,
  typeInEditor,
  wait,
  waitFor
} from '../../../.storybook/scene';
import { fullscreen, scene } from '../../../.storybook/story';

const meta: Meta = { title: 'Query Tab', ...fullscreen };
export default meta;

/**
 * Tree view: the type column must show ObjectId, Decimal128, Date, Null and Array, never String.
 */
export const TreeView: StoryObj = scene({ workspace: TREE_VIEW });

/** The schema strip under the editor, offering Analyze for an unanalyzed collection. */
export const SchemaStrip: StoryObj = scene({
  workspace: SCHEMALESS_QUERY,
  world: {
    'uiState.getAutoSchemaAnalysis': false,
    'connectionTree.getDbSchemas': (input: { dbName: string }) => [
      ...schemasFor(input.dbName),
      { collectionName: 'audit_log', schema: { fields: [], sampleSize: 0, analyzedAt: '0' } }
    ]
  }
});

/** Table view over the same five documents — same data, column-major. */
export const TableView: StoryObj = scene({ workspace: TABLE_VIEW });

// Value edits in the anchored editor's layer.

/** A cell of the orders table: row `row` (1-based) and its column. */
const tableCell = (column: string, row: number) =>
  `[role="rowgroup"] [aria-rowindex="${row + 1}"] [data-column="${column}"]`;
/** The field of the open edit, in the layer over the cell. */
const EDIT_FIELD = '[data-testid="anchored-editor"] [data-testid="edit-value"]';

/** A String cell's editor with its type chip. */
export const TableEdit: StoryObj = scene({
  workspace: ORDERS_TABLE_EDITABLE,
  steps: [doubleClick(tableCell('orderNumber', 2)), wait(300)]
});

/** A String the schema analysis knows the values of: they drop under the cell. */
export const TableEditEnum: StoryObj = scene({
  workspace: ORDERS_TABLE_EDITABLE,
  steps: [scrollTo(tableCell('status', 2)), doubleClick(tableCell('status', 2)), wait(300)]
});

/** A Date: the calendar drops under the cell, with the zone and the clock. */
export const TableEditDate: StoryObj = scene({
  workspace: ORDERS_TABLE_EDITABLE,
  steps: [scrollTo(tableCell('placedAt', 2)), doubleClick(tableCell('placedAt', 2)), wait(300)]
});

/** A Decimal128 refused in place: the reason under the field, and Save off. */
export const TableEditRefused: StoryObj = scene({
  workspace: ORDERS_TABLE_EDITABLE,
  steps: [
    scrollTo(tableCell('total', 2)),
    doubleClick(tableCell('total', 2)),
    fill(EDIT_FIELD, '12,50'),
    wait(300)
  ]
});

/** A nested value edited on its node's row in the expanded panel. */
export const TableEditNested: StoryObj = scene({
  workspace: ORDERS_TABLE_EDITABLE,
  steps: [
    scrollTo(tableCell('shipping', 2)),
    click(tableCell('shipping', 2)),
    wait(300),
    doubleClick('[data-expanded-for="1"] [data-node-path="shipping.city"] button'),
    wait(300)
  ]
});

/** The tree: the field over the row's value, Cancel and Save. */
export const TreeEdit: StoryObj = scene({
  workspace: ORDERS_TREE_EDITABLE,
  steps: [doubleClick('[data-testid="tree-row"][data-path="doc[0].status"]'), wait(300)]
});

/** A Boolean in the tree; the first wait lets the editor take its mount focus first. */
export const TreeEditBoolean: StoryObj = scene({
  workspace: CUSTOMERS_TREE_EDITABLE,
  steps: [
    wait(1000),
    doubleClick('[data-testid="tree-row"][data-path="doc[0].marketingOptIn"]'),
    wait(300)
  ]
});

// Staged edits (Stage edits on).

/** Production with Stage edits on and no protection, so an apply asks no confirm. */
const STAGING_WORLD = profileRoutesOf(
  CONNECTIONS.map((connection) =>
    connection.id === PRODUCTION.id
      ? { ...connection, stageEdits: true, writeProtection: { enabled: false } }
      : connection
  )
);

/** One staged edit: the editor over the cell or the row, a new value, and Enter stages it. */
const stageValue = (anchor: string, value: string): SceneStep[] => [
  doubleClick(anchor),
  wait(200),
  fill(EDIT_FIELD, value),
  press(EDIT_FIELD, 'Enter'),
  wait(200)
];

/** Two staged edits and a staged delete in the table: rows 2 and 3, and row 4 deleted. */
const stageInTable: SceneStep[] = [
  ...stageValue(tableCell('orderNumber', 2), 'SO-2026-900001'),
  ...stageValue(tableCell('currency', 3), 'GBP'),
  rightClick(tableCell('orderNumber', 4)),
  wait(200),
  click('button[aria-label="Delete Document"]'),
  wait(300)
];

/** Two staged edits and a staged delete, counted in the band. */
export const StagedEdits: StoryObj = scene({
  workspace: ORDERS_TABLE_EDITABLE,
  world: STAGING_WORLD,
  steps: stageInTable
});

/** The tree with a staged edit: the field is tinted, and the band counts one change. */
export const StagedEditsTree: StoryObj = scene({
  workspace: ORDERS_TREE_EDITABLE,
  world: STAGING_WORLD,
  steps: [
    ...stageValue('[data-testid="tree-row"][data-path="doc[0].orderNumber"]', 'SO-2026-900001')
  ]
});

/** The review of the staged changes; each change is written on its own. */
export const StagedEditsReview: StoryObj = scene({
  workspace: ORDERS_TABLE_EDITABLE,
  world: STAGING_WORLD,
  steps: [...stageInTable, click('[data-testid="draft-review"]'), wait(400)]
});

/** An apply that ended in part: applied, conflicted and unknown changes. */
export const StagedEditsPartialOutcome: StoryObj = scene({
  workspace: ORDERS_TABLE_EDITABLE,
  world: {
    ...STAGING_WORLD,
    'tab.executeGenerated': {
      success: true,
      result: { done: [1, 0], error: 'connection reset by peer', name: 'MongoNetworkError' }
    }
  },
  steps: [
    ...stageInTable,
    // A draft with a delete opens the review, which replaces the delete confirm.
    click('[data-testid="draft-apply"]'),
    wait(300),
    click('[data-testid="review-apply"]'),
    wait(400)
  ]
});

/** A tab a newer version saved: the notice, the code read-only and Copy query. */
export const SavedByNewerVersion: StoryObj = scene({ workspace: NEWER_VERSION_TAB });

/** Sixty rows with a capped result, so the "more documents exist" notice and paging are live. */
export const TableViewLarge: StoryObj = scene({ workspace: EVENTS_TABLE });

/** Raw Extended JSON, syntax-highlighted. */
export const JsonView: StoryObj = scene({ workspace: RAW_VIEW });

/** An area chart built from a month of daily totals, saved: its title, its line in words, Export and Edit. */
export const ChartView: StoryObj = scene({ workspace: CHART_VIEW });

/** The same chart after Edit: the editor with the saved chart as its draft, and Cancel. */
export const ChartEditing: StoryObj = scene({
  workspace: CHART_VIEW,
  steps: [click('[data-testid="chart-edit"]'), wait(300)]
});

/** A fresh Chart view drawing the first suggestion. */
export const ChartSuggested: StoryObj = scene({ workspace: CHART_SUGGESTED, steps: [wait(300)] });

/** The X picker: fields grouped by role, each with one fact. */
export const ChartFieldPicker: StoryObj = scene({
  workspace: CHART_SUGGESTED,
  steps: [click('[data-testid="chart-field-x"] [role="combobox"]'), wait(300)]
});

/** More options over two values on two axes. */
export const ChartEditorOptions: StoryObj = scene({
  workspace: CHART_DUAL,
  steps: [
    click('[data-testid="chart-edit"]'),
    click('[data-testid="chart-more-options"] summary'),
    wait(300)
  ]
});

/** A result with nothing to suggest: empty pickers, and the chart area says what to pick first. */
export const ChartNoSuggestion: StoryObj = scene({
  workspace: CHART_NO_SUGGESTION,
  steps: [wait(300)]
});

/** A category X with 260 values and no limit: one quiet line says what to do. */
export const ChartWarning: StoryObj = scene({
  workspace: CHART_MANY_CATEGORIES,
  steps: [click('[data-testid="chart-edit"]'), wait(300)]
});

/** A scatter of revenue against visitors in the editor: no sort, a trend line in More options. */
export const ChartScatter: StoryObj = scene({
  workspace: CHART_SCATTER,
  steps: [
    click('[data-testid="chart-edit"]'),
    click('[data-testid="chart-more-options"] summary'),
    wait(300)
  ]
});

/** A query that matched nothing, on the Chart view. */
export const ChartEmptyResult: StoryObj = scene({ workspace: CHART_EMPTY_RESULT });

/** The editor in a panel under 720px: the suggestions as a row of chips, the strip wrapped. */
export const ChartSuggestedNarrow: StoryObj = scene({
  workspace: CHART_SUGGESTED_NARROW,
  steps: [wait(300)]
});

/** Three totals of August as big numbers, each with a trend line per day. */
export const ChartSingleNumber: StoryObj = scene({ workspace: CHART_SINGLE_NUMBER });

/** How the durations of sixty events spread, in bins the chart picks. */
export const ChartHistogram: StoryObj = scene({ workspace: CHART_HISTOGRAM });

/** The average duration in each cell of country by event name. */
export const ChartHeatmap: StoryObj = scene({ workspace: CHART_HEATMAP });

/** The events by weekday and hour of their time, in local time. */
export const ChartHeatmapWeekdayHour: StoryObj = scene({ workspace: CHART_HEATMAP_WEEKDAY_HOUR });

/** The spread of the durations per country, as boxes. */
export const ChartBoxPlot: StoryObj = scene({ workspace: CHART_BOXPLOT });

/** Each channel's share of the revenue per week, as a 100% stacked area. */
export const ChartPercentStacked: StoryObj = scene({ workspace: CHART_PERCENT_STACKED });

/** Orders as bars and the conversion rate as a line on the right axis. */
export const ChartBarsWithLine: StoryObj = scene({ workspace: CHART_BARS_WITH_LINE });

/** The editor open on a heatmap, with More options open: the rows, the cells, the labels. */
export const ChartEditingHeatmap: StoryObj = scene({
  workspace: CHART_HEATMAP,
  steps: [
    click('[data-testid="chart-edit"]'),
    click('[data-testid="chart-more-options"] summary'),
    wait(300)
  ]
});

/** The editor open on a histogram: "Values of" one field, and the bins in More options. */
export const ChartEditingHistogram: StoryObj = scene({
  workspace: CHART_HISTOGRAM,
  steps: [
    click('[data-testid="chart-edit"]'),
    click('[data-testid="chart-more-options"] summary'),
    wait(300)
  ]
});

/** A result of one row: the single number is the first suggestion, drawn at once. */
export const ChartOneRow: StoryObj = scene({ workspace: CHART_ONE_ROW, steps: [wait(300)] });

/**
 * A chart over a Decimal128 column: relaxed EJSON keeps it wrapped, and the axis must read in
 * thousands.
 */
export const ChartOfDecimalField: StoryObj = scene({ workspace: DECIMAL_CHART });

// MongoDB explains draw in the plan view every engine shares.

/** An index read well, with the rejected plan closed under the table. */
export const ExplainIndexed: StoryObj = scene({ workspace: INDEXED_EXPLAIN_PLAN });

/** A find by `_id` with a limit: "<1 ms" and one check. */
export const ExplainIdLimit: StoryObj = scene({ workspace: ID_LIMIT_EXPLAIN_PLAN });

/** A COLLSCAN of 1.8 million documents returning forty, offering the index. */
export const ExplainCollectionScan: StoryObj = scene({
  workspace: COLLSCAN_EXPLAIN_PLAN,
  steps: [click('[data-plan-node="0"]'), wait(200)]
});

/** The same plan in Monghoul Light: the step panel's sticky header paints the light ground. */
export const ExplainCollectionScanLight: StoryObj = scene({
  themeId: 'monghoul-light',
  workspace: COLLSCAN_EXPLAIN_PLAN,
  steps: [click('[data-plan-node="0"]'), wait(200)]
});

/** The history menu of a MongoDB tab. */
export const ExplainPlanHistory: StoryObj = scene({
  workspace: COLLSCAN_EXPLAIN_PLAN,
  world: { 'system.onTaskEvent': mongodbPlanHistoryPushes },
  steps: [
    waitFor('[data-testid="plan-history-menu"]'),
    wait(900),
    click('[data-testid="plan-history-menu"]'),
    wait(200)
  ]
});

/** An aggregate: stages on top, the `$cursor`'s plan under it. */
export const ExplainAggregation: StoryObj = scene({ workspace: AGGREGATION_EXPLAIN_PLAN });

/** A filter: unmatched steps muted, still 4.5:1 in both themes. */
export const ExplainFiltered: StoryObj = scene({
  workspace: AGGREGATION_EXPLAIN_PLAN,
  // The filter has no row at rest: `/` on the grid opens it.
  steps: [
    press('[data-testid="plan-tree"]', '/'),
    wait(100),
    fill('[aria-label="Filter the plan"]', 'IXSCAN'),
    wait(300)
  ]
});

/** A collection scan whose index exists but is hidden: the step offers to unhide it. */
export const ExplainHiddenIndex: StoryObj = scene({
  workspace: HIDDEN_INDEX_PLAN,
  steps: [click('[data-plan-node="0"]'), wait(300)]
});

/** The index offer of a query with a collation, in Create index. */
export const ExplainCollationCreateIndex: StoryObj = scene({
  workspace: COLLATED_EXPLAIN_PLAN,
  steps: [
    click('[data-plan-node="0"]'),
    wait(200),
    click('[data-testid="plan-create-index"]'),
    wait(400)
  ]
});

/** A SORT of 96,310 documents in memory, its step selected, with the index that gives the order. */
export const ExplainInMemorySort: StoryObj = scene({
  workspace: IN_MEMORY_SORT_PLAN,
  steps: [click('[data-plan-node="0"]'), wait(200)]
});

/** The scan and in-memory sort in the Time view. */
export const ExplainCollectionScanTime: StoryObj = scene({
  workspace: COLLSCAN_EXPLAIN_PLAN,
  steps: [click('input[aria-label="Time"]'), wait(200)]
});

export const ExplainInMemorySortTime: StoryObj = scene({
  workspace: IN_MEMORY_SORT_PLAN,
  steps: [click('input[aria-label="Time"]'), wait(200)]
});

/** `allPlansExecution`: the rejected plan opened, with the numbers of its trial. */
export const ExplainRejectedPlans: StoryObj = scene({
  workspace: REJECTED_PLANS_PLAN,
  steps: [click('[data-testid="plan-rejected"] summary'), wait(200)]
});

/** The index scan of an indexed find selected: the panel shows its index bounds. */
export const ExplainIndexBounds: StoryObj = scene({
  workspace: INDEXED_EXPLAIN_PLAN,
  steps: [click('[data-plan-node="0.0"]'), wait(200)]
});

/** "How to read this plan" open. */
export const ExplainLegend: StoryObj = scene({
  workspace: COLLSCAN_EXPLAIN_PLAN,
  steps: [click('[data-testid="plan-legend"]'), wait(300)]
});

/** The aggregation in the Time view: the whole pipeline, its stages by their time. */
export const ExplainAggregationTime: StoryObj = scene({
  workspace: AGGREGATION_EXPLAIN_PLAN,
  steps: [click('input[aria-label="Time"]'), wait(200)]
});

/** The legend over the Time view. */
export const ExplainAggregationTimeLegend: StoryObj = scene({
  workspace: AGGREGATION_EXPLAIN_PLAN,
  steps: [
    click('input[aria-label="Time"]'),
    wait(200),
    click('[data-testid="plan-legend"]'),
    wait(300)
  ]
});

/** The sharded aggregate in the Time view: one band for each shard, on one scale. */
export const ExplainShardedAggregateTime: StoryObj = scene({
  workspace: SHARDED_AGGREGATE_PLAN,
  steps: [click('input[aria-label="Time"]'), wait(200)]
});

/** `queryPlanner`: the planner's plan with no measure, because nothing ran. */
export const ExplainQueryPlanner: StoryObj = scene({ workspace: QUERY_PLANNER_PLAN });

/** A sharded find: the merge, and each shard's scan under it. */
export const ExplainSharded: StoryObj = scene({ workspace: SHARDED_EXPLAIN_PLAN });

/** A sharded `$group`: merger stages on top, each shard's work under `$mergeCursors`. */
export const ExplainShardedAggregate: StoryObj = scene({ workspace: SHARDED_AGGREGATE_PLAN });

/** A `$lookup` that scans `orders` for each customer, its step selected with the index it needs. */
export const ExplainLookupScan: StoryObj = scene({
  workspace: LOOKUP_SCAN_PLAN,
  steps: [click('[data-plan-node="0.1"]'), wait(200)]
});

/** Explain's menu on a MongoDB tab: the three verbosities, Execution stats chosen. */
export const ExplainMenu: StoryObj = scene({
  workspace: INDEXED_EXPLAIN_PLAN,
  steps: [click('[data-testid="query-explain-menu"]'), wait(200)]
});

/** A tab that has code but has never been run. */
export const NeverRun: StoryObj = scene({ workspace: NEVER_RUN });

/** Mid-execution: the toolbar offers Stop, and the result pane reports elapsed time. */
export const Running: StoryObj = scene({ workspace: RUNNING_QUERY });

/** The server refused it. The message is the server's, rendered where the results would be. */
export const QueryFailed: StoryObj = scene({ workspace: FAILED_QUERY });

/** A write stopped after it went out: the result says it may be saved and what to do. */
export const StoppedWrite: StoryObj = scene({ workspace: STOPPED_WRITE_QUERY });

/** A run with the result in tab fullscreen: the spinner fills the tab, under an exit band. */
export const RunningFullscreen: StoryObj = scene({ workspace: RUNNING_QUERY_FULLSCREEN });

/** A failure with the result in tab fullscreen: the error fills the tab, under an exit band. */
export const QueryFailedFullscreen: StoryObj = scene({ workspace: FAILED_QUERY_FULLSCREEN });

/** A query that matched nothing: not an error, with a COLLSCAN badge. */
export const NoMatches: StoryObj = scene({ workspace: EMPTY_RESULT });

/** The aggregation builder with four stages, one collapsed and one disabled. */
export const AggregationBuilder: StoryObj = scene({ workspace: BUILDER });

/** The empty builder: one Add Stage, and the quick starts with the stages each one adds. */
export const AggregationBuilderEmpty: StoryObj = scene({ workspace: BUILDER_EMPTY });

/** The builder on a new collection tab: its `find()` reads as `$sort` and `$limit`, no notice. */
export const AggregationBuilderFromFind: StoryObj = scene({ workspace: BUILDER_FROM_FIND });

/** Twenty events, as a preview with the output cap on sees them. */
const PREVIEW_EVENTS = Array.from({ length: 20 }, (_, i) => ({
  _id: { $oid: `66c91000e4b0a9f3d1c4e0${String(i).padStart(2, '0')}` },
  name: 'purchase',
  country: ['DE', 'US', 'FR', 'GB'][i % 4],
  revenue: 20 + i
}));

/** Run to here on `$match`, capped at 20. */
export const AggregationBuilderPreview: StoryObj = scene({
  workspace: BUILDER,
  world: {
    'tab.executePreview': () => ({ success: true, result: PREVIEW_EVENTS })
  },
  steps: [click('[data-testid="agg-stage-run-to-here-0"]')]
});

/** The stage picker by category. */
export const AggregationBuilderStagePicker: StoryObj = scene({
  workspace: BUILDER,
  steps: [click('[data-testid="agg-add-stage-btn"]')]
});

/** How many previews the rerun scene has answered: the first one, and no later one. */
let rerunPreviews = 0;

/**
 * A preview rerunning: the old documents stay under Running again, and Stop replaces Run to here.
 */
export const AggregationBuilderPreviewRerun: StoryObj = scene({
  workspace: BUILDER,
  world: {
    // The mock link keeps a function's `NEVER_RESOLVE` pending too; its type names only the
    // plain sentinel, so the answer is cast.
    'tab.executePreview': () =>
      (rerunPreviews++ === 0 ? { success: true, result: PREVIEW_EVENTS } : NEVER_RESOLVE) as never
  },
  steps: [
    click('[data-testid="agg-stage-run-to-here-0"]'),
    wait(300),
    click('[data-testid="stage-preview-doc-0"]'),
    click('[data-testid="agg-stage-run-to-here-0"]')
  ]
});

/** How many previews the narrow bar scene has answered: the first one, and no later one. */
let narrowBarPreviews = 0;

/** The preview bar at its longest; shoot at `--width 480`. */
export const AggregationBuilderPreviewBarNarrow: StoryObj = scene({
  workspace: BUILDER,
  world: {
    'tab.executePreview': () =>
      (narrowBarPreviews++ === 0
        ? { success: true, result: PREVIEW_EVENTS }
        : NEVER_RESOLVE) as never
  },
  steps: [
    click('[data-testid="agg-stage-run-to-here-0"]'),
    wait(300),
    click('[data-testid="agg-stage-run-to-here-0"]')
  ]
});

/** Fifteen collapsed stages on one screen: two skipped, one with a syntax error, one Wrong type. */
export const AggregationBuilderLong: StoryObj = scene({ workspace: BUILDER_LONG });

/** A pipeline `$lookup` under its Lookup Helper, which keeps `let` and `pipeline` and says so. */
export const AggregationBuilderLookupPipeline: StoryObj = scene({
  workspace: BUILDER_LOOKUP_PIPELINE
});

/** The generated code beside the stages, in its resizable column. */
export const AggregationBuilderCodePanel: StoryObj = scene({
  workspace: BUILDER,
  steps: [click('[data-testid="agg-code-toggle"]')]
});

/** The Preview settings popover: the output cap and automatic refresh. */
export const AggregationBuilderPreviewSettings: StoryObj = scene({
  workspace: BUILDER,
  steps: [click('[data-testid="agg-preview-settings"]')]
});

/**
 * Completion at the top of a filter: the paths come from `getDbSchemas`, so empty means a broken
 * read.
 */
export const Autocomplete: StoryObj = scene({
  workspace: BLANK_EDITOR,
  steps: [typeInEditor("db.collection('orders').find({ "), suggest()]
});

/** The `db.orders` shorthand and a quoted dotted prefix narrowing to `shipping`'s fields. */
export const AutocompleteNestedField: StoryObj = scene({
  workspace: BLANK_EDITOR,
  steps: [typeInEditor('db.orders.find({ "shipping.'), suggest()]
});

/** A selection Run: the toolbar says `Run selection`. */
export const RunSelection: StoryObj = scene({
  workspace: BLANK_EDITOR,
  steps: [
    typeInEditor('db.orders.find()\ndb.customers.find()'),
    select([2, 1], [2, Number.POSITIVE_INFINITY]),
    wait(200)
  ]
});

/** The table's find bar, paired with the tree's: sizes and colours must match. */
export const TableFindBar: StoryObj = scene({
  workspace: TABLE_VIEW,
  steps: [
    click('[data-testid="result-search-btn"]'),
    fill('[data-testid="result-search-input"]', 'SO-2026')
  ]
});

/** The tree's find bar over the same documents — same control, other view. */
export const TreeFindBar: StoryObj = scene({
  workspace: TREE_VIEW,
  steps: [
    click('[data-testid="result-search-btn"]'),
    fill('[data-testid="result-search-input"]', 'SO-2026')
  ]
});

/** The find bar with a match active (`.tv-cell--match.tv-cell--focused`). */
export const TableFindBarActiveMatch: StoryObj = scene({
  workspace: TABLE_VIEW,
  steps: [
    click('[data-testid="result-search-btn"]'),
    fill('[data-testid="result-search-input"]', 'SO-2026'),
    click('[title="Next match (Enter)"]')
  ]
});

/** The same step in the tree, which has its own `--current-match` rule. */
export const TreeFindBarActiveMatch: StoryObj = scene({
  workspace: TREE_VIEW,
  steps: [
    click('[data-testid="result-search-btn"]'),
    fill('[data-testid="result-search-input"]', 'SO-2026'),
    click('[title="Next match (Enter)"]')
  ]
});

/** The tree's cell menu, the app's longest: about 410px with no scrollbar. */
export const TreeCellMenu: StoryObj = scene({
  // An editable result: a read-only one has a five-item menu.
  workspace: ORDERS_TREE_EDITABLE,
  steps: [rightClick('[data-testid="tree-row"][data-path="doc[0].status"]')]
});

/** Two documents selected in the tree. */
export const TreeSelection: StoryObj = scene({
  workspace: ORDERS_TREE_EDITABLE,
  steps: [
    rightClick('[data-testid="tree-row"][data-path="doc[0]"]'),
    click('[data-testid="menu-item-select-document"] button'),
    click('[aria-label="Select document 2"]'),
    wait(200)
  ]
});

/** The date helper in SINGLE mode. */
export const DateHelperSingle: StoryObj = scene({
  workspace: TABLE_VIEW,
  steps: [
    click('[data-testid="date-helper-btn"]'),
    click('[data-testid="date-helper-mode-single"]')
  ]
});

/** The same popover on RANGE — two calendars, and a span under the expression. */
export const DateHelperRange: StoryObj = scene({
  workspace: TABLE_VIEW,
  steps: [click('[data-testid="date-helper-btn"]')]
});

/** The result pane filling the tab. */
export const ResultFullscreen: StoryObj = scene({
  workspace: TABLE_VIEW,
  steps: [click('[data-testid="result-fullscreen-btn"]'), click('[data-testid="menu-item-tab"]')]
});

/** The export menu of a result capped at 60 rows; the focus ring is a scripted click's. */
export const ExportMenu: StoryObj = scene({
  workspace: EVENTS_TABLE,
  steps: [click('[data-testid="result-export-btn"]')]
});

/** The same menu on the "All matching" scope, which re-runs the query without its limits. */
export const ExportMenuAllMatching: StoryObj = scene({
  workspace: EVENTS_TABLE,
  steps: [click('[data-testid="result-export-btn"]'), click('[data-testid="export-scope-all"]')]
});

/** A column header menu; the table is sorted by `status`, so Sort Ascending is off. */
export const TableHeaderMenu: StoryObj = scene({
  workspace: TABLE_VIEW,
  steps: [
    click('[data-testid="table-sort-status"]'),
    rightClick('[data-testid="table-header-status"]'),
    wait(200)
  ]
});

/** The result's own menu from a right-click on the table's empty area. */
export const TableResultMenu: StoryObj = scene({
  workspace: TABLE_VIEW,
  steps: [rightClick('[data-testid="table-scroll"]'), wait(200)]
});

/** Its Export Loaded Results opens the header's export menu on Loaded, with TSV. */
export const TableResultMenuExport: StoryObj = scene({
  workspace: TABLE_VIEW,
  steps: [
    rightClick('[data-testid="table-scroll"]'),
    wait(200),
    click('button[aria-label="Export Loaded Results"]'),
    wait(300)
  ]
});

/** Comparing two documents field by field. */
export const DocumentDiff: StoryObj = scene({
  workspace: TABLE_VIEW,
  steps: [
    modal('document-diff', {
      documents: [
        SINGLE_ORDER,
        {
          ...SINGLE_ORDER,
          status: 'delivered',
          shippedAt: { $date: '2026-08-29T18:40:02.771Z' },
          tags: ['priority'],
          shipping: {
            country: 'DE',
            city: 'Leipzig',
            postalCode: '04109',
            method: 'dhl-standard'
          }
        }
      ]
    })
  ]
});

/** Export Collection from a query tab: it exports the collection, not the result. */
export const ExportResult: StoryObj = scene({
  workspace: TABLE_VIEW,
  steps: [
    modal('export-collection', {
      connectionId: 'conn-prod',
      dbName: 'shop',
      collectionName: 'orders'
    })
  ]
});
