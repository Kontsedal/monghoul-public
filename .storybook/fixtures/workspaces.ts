/**
 * The handful of workspaces the catalog reuses.
 *
 * Each is a whole app state rather than a tab: what is open, which panel holds it, which one is
 * in front, and what the active tab last ran. Stories name one of these and then say what is
 * different — which keeps a story about a theme from also having to describe a
 * workspace, and keeps forty stories showing the SAME workspace, so a difference between two
 * screenshots is a difference in the thing under test.
 */

import { CUSTOMERS, DAILY_METRICS, EVENTS, ORDERS } from './documents';
import {
  clusterMonitorTab,
  collscan,
  databaseMapTab,
  failed,
  ixscan,
  jsonViewerTab,
  markdownTab,
  panel,
  providerQueryTab,
  queryTab,
  result,
  running,
  userManagementTab,
  workspace
} from './workspace';

const ORDERS_QUERY = "db.orders.find({ status: { $ne: 'cancelled' } }).sort({ placedAt: -1 })";

export {
  BUILDER,
  BUILDER_EMPTY,
  BUILDER_FROM_FIND,
  BUILDER_JOINED,
  BUILDER_LONG,
  BUILDER_LOOKUP_PIPELINE,
  LOOKUP_BUILDER
} from './workspacesBuilder';
/*
 * The chart workspaces live in their own module since this file crossed the 800-line cap, and are
 * re-exported here so every story keeps importing them from where it always did.
 */
export { CHART_GRID, CHART_VIEW, DECIMAL_CHART } from './workspacesCharts';
/** The MongoDB Explain workspaces, in their own module for the same reason. */
export {
  AGGREGATION_EXPLAIN_PLAN,
  COLLATED_EXPLAIN_PLAN,
  COLLSCAN_EXPLAIN_PLAN,
  HIDDEN_INDEX_PLAN,
  ID_LIMIT_EXPLAIN_PLAN,
  IN_MEMORY_SORT_PLAN,
  INDEXED_EXPLAIN_PLAN,
  LOOKUP_SCAN_PLAN,
  QUERY_PLANNER_PLAN,
  REJECTED_PLANS_PLAN,
  SHARDED_AGGREGATE_PLAN,
  SHARDED_EXPLAIN_PLAN
} from './workspacesExplain';

/**
 * Three tabs in one panel, the first one showing a finished query.
 *
 * The second and third are not decoration: a single-tab strip hides overflow, the active-tab
 * indicator and the per-connection colour dot, and those are three of the things a screenshot of
 * the workspace is for.
 */
export const DEFAULT_WORKSPACE = workspace([
  panel('panel-main', [
    queryTab({
      title: 'orders · find',
      code: ORDERS_QUERY,
      dbName: 'shop',
      result: result(ORDERS, { explainStats: ixscan('placedAt_-1', ORDERS.length) })
    }),
    queryTab({
      title: 'revenue by day',
      code: 'db.daily_metrics.find({}).sort({ day: 1 })',
      dbName: 'analytics',
      viewType: 'chart',
      result: result(DAILY_METRICS, { explainStats: collscan(DAILY_METRICS.length, 3_650) })
    }),
    markdownTab({
      title: 'Incident runbook',
      content:
        '# Incident runbook\n\n## Replica lag\n\n1. Check `rs.status()` for a secondary behind the primary.\n2. If lag is climbing, look at the oplog window.\n\n> A secondary more than 60s behind is paged.\n'
    })
  ])
]);

export const ACTIVE_TAB_ID = DEFAULT_WORKSPACE.tabs[0]?.id ?? '';

// ── Per-view variants of the same query ─────────────────────────────────

function ordersIn(
  viewType: 'tree' | 'table' | 'raw' | 'chart' | 'advanced_explain',
  editable = false
) {
  return workspace([
    panel('panel-main', [
      queryTab({
        title: 'orders · find',
        code: ORDERS_QUERY,
        dbName: 'shop',
        viewType,
        result: result(ORDERS, {
          explainStats: ixscan('placedAt_-1', ORDERS.length),
          // A run of one collection names it, and its values then edit (the anchored editor S5).
          ...(editable ? { collectionName: 'orders' } : {})
        })
      })
    ])
  ]);
}

/** The orders in the table and in the tree, as a run of `orders` stores them: they edit. */
export const ORDERS_TABLE_EDITABLE = ordersIn('table', true);
export const ORDERS_TREE_EDITABLE = ordersIn('tree', true);

/** The customers in the tree, as a run of `customers` stores them: `marketingOptIn` is a Boolean. */
export const CUSTOMERS_TREE_EDITABLE = workspace([
  panel('panel-main', [
    queryTab({
      title: 'customers · find',
      code: 'db.customers.find({})',
      dbName: 'shop',
      viewType: 'tree',
      result: result(CUSTOMERS, {
        explainStats: collscan(CUSTOMERS.length, CUSTOMERS.length),
        collectionName: 'customers'
      })
    })
  ])
]);

export const TREE_VIEW = ordersIn('tree');

/**
 * A query tab a newer version of Monghoul saved: the decoder hands
 * over its code, no connection and the flag, and the tab shows the read-only notice.
 */
export const NEWER_VERSION_TAB = workspace([
  panel('panel-main', [
    queryTab({
      title: 'orders · find',
      code: ORDERS_QUERY,
      connectionId: '',
      dbName: '',
      payloadUnavailable: true
    })
  ])
]);
export const TABLE_VIEW = ordersIn('table');
export const RAW_VIEW = ordersIn('raw');

/**
 * The hero shot: a real pipeline, its result, and a completion open inside it, because it is the
 * one picture most visitors see. The completion opens inside the `$group` stage on `$customer.`:
 * that field is not on `orders`, it exists because the `$lookup` above added it, and the editor
 * knows. The story types the last fragment so the caret is mid-expression. `editorSplitSize` is 46,
 * so the six-line pipeline and the five result rows both fit.
 */
export const HERO = workspace([
  panel('panel-main', [
    queryTab({
      title: 'orders · shipped to DE',
      code: [
        'db.orders.find({',
        "  status: { $ne: 'cancelled' },",
        "  placedAt: { $gte: ISODate('2026-08-01') },",
        "  'shipping.country': 'DE'",
        '}).sort({ placedAt: -1 })'
      ].join(String.fromCharCode(10)),
      dbName: 'shop',
      viewType: 'table',
      editorSplitSize: 40,
      /*
       * The index the badge names has to be one this query could have used.
       *
       * This query sorts by `placedAt` under a filter on `status` and `shipping.country`, which
       * `_id_` cannot serve, and the site's hero image is the app's loudest claim about being able
       * to read a plan. `placedAt_-1` is a real index on this collection
       * (`fixtures/connections.ts`).
       */
      result: result(ORDERS, {
        explainStats: {
          docsExamined: ORDERS.length,
          keysExamined: ORDERS.length,
          nReturned: ORDERS.length,
          executionTimeMs: 14,
          planSummary: 'IXSCAN',
          indexName: 'placedAt_-1'
        }
      })
    })
  ])
]);

/** Enough rows that the table virtualises and the chart has something to aggregate. */
export const EVENTS_TABLE = workspace([
  panel('panel-main', [
    queryTab({
      title: 'events · last 6 days',
      code: "db.events.find({ ts: { $gte: ISODate('2026-08-24') } }).sort({ ts: -1 })",
      dbName: 'analytics',
      viewType: 'table',
      result: result(EVENTS, {
        hasMore: true,
        resultLimit: 60,
        explainStats: {
          docsExamined: 184_200,
          keysExamined: 184_200,
          nReturned: 60,
          executionTimeMs: 402,
          planSummary: 'IXSCAN',
          indexName: 'ts_-1'
        }
      })
    })
  ])
]);

// ── States a query tab can be in ────────────────────────────────────────

export const EMPTY_RESULT = workspace([
  panel('panel-main', [
    queryTab({
      title: 'orders · find',
      code: "db.orders.find({ status: 'returned' })",
      dbName: 'shop',
      result: result([], {
        explainStats: {
          docsExamined: 1_847_291,
          keysExamined: 0,
          nReturned: 0,
          executionTimeMs: 2_104,
          planSummary: 'COLLSCAN'
        }
      })
    })
  ])
]);

export const RUNNING_QUERY = workspace([
  panel('panel-main', [
    queryTab({
      title: 'events · aggregate',
      code: "db.events.aggregate([\n  { $match: { name: 'purchase' } },\n  { $group: { _id: '$country', revenue: { $sum: '$revenue' } } },\n  { $sort: { revenue: -1 } }\n])",
      dbName: 'analytics',
      result: running()
    })
  ])
]);

export const FAILED_QUERY = workspace([
  panel('panel-main', [
    queryTab({
      title: 'orders · find',
      code: "db.orders.find({ placedAt: { $gte: ISODate('not a date') } })",
      dbName: 'shop',
      result: failed(
        'MongoServerError: Invalid date string "not a date" — ISODate expects an ISO-8601 value'
      )
    })
  ])
]);

/**
 * A run and a failure with the result in tab fullscreen: the state fills the
 * tab's overlay with a band that leaves fullscreen, where the overlay was blank.
 */
export const RUNNING_QUERY_FULLSCREEN = workspace([
  panel('panel-main', [
    queryTab({
      title: 'events · aggregate',
      code: "db.events.aggregate([\n  { $match: { name: 'purchase' } }\n])",
      dbName: 'analytics',
      resultFullscreen: 'tab',
      result: running()
    })
  ])
]);

/**
 * A run stopped after it sent a write: the result says the write may be saved and what to do, in
 * the words `endedOutcome` (`abortReasons.ts`) gives a stopped run.
 */
export const STOPPED_WRITE_QUERY = workspace([
  panel('panel-main', [
    queryTab({
      title: 'orders · updateMany',
      code: "db.orders.updateMany({ status: 'pending' }, { $set: { status: 'cancelled' } })",
      dbName: 'shop',
      result: failed(
        'Operation cancelled. It sent a write first, so some changes may be saved. Check the database before you run it again.'
      )
    })
  ])
]);

export const FAILED_QUERY_FULLSCREEN = workspace([
  panel('panel-main', [
    queryTab({
      title: 'orders · find',
      code: "db.orders.find({ placedAt: { $gte: ISODate('not a date') } })",
      dbName: 'shop',
      resultFullscreen: 'tab',
      result: failed('MongoServerError: Invalid date string "not a date"')
    })
  ])
]);

/**
 * An EMPTY editor, for the scenes that type into it.
 *
 * A scene's `typeInEditor` inserts at the caret, and the caret starts at the top of the document
 * — so typing into a tab that already has code splices the new text into the middle of the old,
 * producing a syntax error and a completion list built from the words on screen rather than from
 * the schema.
 */
export const BLANK_EDITOR = workspace([
  panel('panel-main', [queryTab({ title: 'new query', code: '', dbName: 'shop' })])
]);

/** A query over `audit_log`, which has no stored schema, for the editor's schema strip. */
export const SCHEMALESS_QUERY = workspace([
  panel('panel-main', [
    queryTab({ title: 'audit_log · find', code: 'db.audit_log.find({})', dbName: 'shop' })
  ])
]);

/** A tab that has never been run: the editor has code, the result pane has its empty state. */
export const NEVER_RUN = workspace([
  panel('panel-main', [
    queryTab({
      title: 'new query',
      code: "db.collection('orders')\n  .find({})\n  .limit(100)",
      dbName: 'shop'
    })
  ])
]);

/**
 * The same table with its persisted state set: a pinned column and a sort.
 *
 * `EVENTS_TABLE` is the default table, and a default table proves nothing about pinning. The site
 * captioned its table screenshot "virtualized, with column pinning and inline edit" over a picture
 * that showed none of the three, which is the failure the caption rule exists to catch.
 *
 * `country` is pinned rather than `_id`: a pinned `_id` looks like a row number, and the frozen
 * edge is only legible when the column beside it scrolls under it.
 */
export const EVENTS_TABLE_PINNED = workspace([
  panel('panel-main', [
    queryTab({
      title: 'events · last 6 days',
      code: "db.events.find({ ts: { $gte: ISODate('2026-08-24') } }).sort({ ts: -1 })",
      dbName: 'analytics',
      viewType: 'table',
      editorSplitSize: 22,
      tableConfig: {
        pinnedColumns: ['country'],
        sortColumn: 'durationMs',
        sortDirection: 'desc'
      },
      result: result(EVENTS, {
        // Set, unlike the other fixtures: `isEditable` is gated on it, so without it the inline
        // editor cannot be opened from this scene at all. See `result()` in `workspace.ts`.
        collectionName: 'events',
        hasMore: true,
        resultLimit: 60,
        explainStats: {
          docsExamined: 184_200,
          keysExamined: 184_200,
          nReturned: 60,
          executionTimeMs: 402,
          planSummary: 'IXSCAN',
          indexName: 'ts_-1'
        }
      })
    })
  ])
]);

/** Two panels side by side — the arrangement someone uses to compare two collections. */
export const SPLIT_HORIZONTAL = workspace(
  [
    panel('panel-left', [
      queryTab({
        title: 'orders · find',
        code: ORDERS_QUERY,
        dbName: 'shop',
        result: result(ORDERS, { explainStats: ixscan('placedAt_-1', ORDERS.length) })
      })
    ]),
    panel('panel-right', [
      queryTab({
        title: 'events · find',
        code: "db.events.find({ name: 'purchase' })",
        dbName: 'analytics',
        viewType: 'table',
        result: result(EVENTS.slice(0, 20), {
          explainStats: ixscan('name_1_ts_-1', 20)
        })
      })
    ])
  ],
  { direction: 'horizontal', sizes: [52, 48] }
);

/** Stacked, and with named panels — the name shows in the strip only when one is set. */
export const SPLIT_VERTICAL = workspace(
  [
    panel(
      'panel-top',
      [
        queryTab({
          title: 'orders · find',
          code: ORDERS_QUERY,
          dbName: 'shop',
          result: result(ORDERS, { explainStats: ixscan('placedAt_-1', ORDERS.length) })
        })
      ],
      { name: 'Writes' }
    ),
    panel(
      'panel-bottom',
      [
        queryTab({
          title: 'daily_metrics · find',
          code: 'db.daily_metrics.find({}).sort({ day: -1 })',
          dbName: 'analytics',
          viewType: 'table',
          result: result(DAILY_METRICS, { explainStats: collscan(DAILY_METRICS.length, 3_650) })
        })
      ],
      { name: 'Reads' }
    )
  ],
  { direction: 'vertical', sizes: [55, 45] }
);

/** Enough tabs that the strip overflows and its scroll affordance appears. */
export const MANY_TABS = workspace([
  panel('panel-main', [
    queryTab({
      title: 'orders · find',
      code: ORDERS_QUERY,
      dbName: 'shop',
      result: result(ORDERS, { explainStats: ixscan('placedAt_-1', ORDERS.length) })
    }),
    queryTab({
      title: 'customers · gold tier',
      code: "db.customers.find({ tier: 'gold' })",
      dbName: 'shop',
      // Three connections in the first tabs, so the strip shows what the colours are for.
      connectionId: 'conn-staging'
    }),
    queryTab({
      title: 'products · out of stock',
      code: 'db.products.find({ stock: 0 })',
      dbName: 'shop',
      connectionId: 'conn-local'
    }),
    queryTab({
      title: 'events · purchases',
      code: "db.events.find({ name: 'purchase' })",
      dbName: 'analytics'
    }),
    queryTab({
      title: 'daily_metrics · august',
      code: 'db.daily_metrics.find({})',
      dbName: 'analytics'
    }),
    queryTab({
      title: 'orders · refunds',
      code: "db.orders.find({ status: 'refunded' })",
      dbName: 'shop',
      connectionId: 'conn-staging'
    }),
    queryTab({
      // Opened by an assistant — the strip marks these with a badge.
      title: 'events · session length',
      code: "db.events.aggregate([{ $group: { _id: '$device', avg: { $avg: '$durationMs' } } }])",
      dbName: 'analytics',
      origin: 'mcp'
    }),
    markdownTab({ title: 'Incident runbook', content: '# Incident runbook\n' }),
    clusterMonitorTab(),
    userManagementTab()
  ])
]);

/**
 * What a workspace looks like after an MCP client has been working in it: two tabs of the user's
 * own and three the assistant opened, which is what the tab strip's AI badge and the context
 * menu's "Close 3 AI Tabs" are both about.
 *
 * `id` is pinned on the tab the story right-clicks. Every other fixture takes `nextId('tab')`,
 * which is fine while nothing addresses a tab by name — a scene selector does, and a counter that
 * shifts when a fixture above it gains a tab would silently point the right-click at whatever
 * landed on that number instead.
 */
export const AI_TABS = workspace([
  panel('panel-main', [
    queryTab({
      id: 'tab-mine',
      title: 'orders · find',
      code: ORDERS_QUERY,
      dbName: 'shop',
      result: result(ORDERS, { explainStats: ixscan('placedAt_-1', ORDERS.length) })
    }),
    markdownTab({ title: 'Incident runbook', content: '# Incident runbook\n' }),
    queryTab({
      title: 'events · by device',
      code: "db.events.aggregate([{ $group: { _id: '$device', n: { $sum: 1 } } }])",
      dbName: 'analytics',
      origin: 'mcp'
    }),
    queryTab({
      title: 'orders · refund rate',
      code: "db.orders.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }])",
      dbName: 'shop',
      origin: 'mcp'
    }),
    queryTab({
      title: 'daily_metrics · spike',
      code: 'db.daily_metrics.find({ revenue: { $gt: 10000 } })',
      dbName: 'analytics',
      origin: 'mcp'
    })
  ])
]);

/**
 * A query an assistant asked to run, waiting for the user's review: the tab the
 * review scenes pin their approval to by `id`.
 */
export const MCP_QUERY_REVIEW = workspace([
  panel('panel-main', [
    queryTab({
      id: 'tab-mcp-review',
      title: 'MCP Query (Review)',
      code: "db.orders.updateMany({ status: 'pending' }, { $set: { status: 'cancelled' } })",
      dbName: 'shop',
      origin: 'mcp',
      active: true
    })
  ])
]);

export const CLUSTER_MONITOR = workspace([panel('panel-main', [clusterMonitorTab()])]);
export const USER_MANAGEMENT = workspace([panel('panel-main', [userManagementTab()])]);
export const DATABASE_MAP = workspace([panel('panel-main', [databaseMapTab()])]);
/**
 * The map and a query tab in one panel, the map first. A story opens the map, then switches to the
 * query: nothing of the map may show through, which React Flow's nodes can do.
 */
export const DATABASE_MAP_AND_A_QUERY = workspace([
  panel('panel-main', [
    databaseMapTab({ id: 'tab-map' }),
    queryTab({ id: 'tab-orders', title: 'orders · find', code: ORDERS_QUERY, dbName: 'shop' })
  ])
]);
export const DATABASE_MAP_EMPTY = workspace([
  panel('panel-main', [databaseMapTab({ title: 'Map: archive', dbName: 'archive' })])
]);

/**
 * The orders query in the table, with the collection its result came from, which is what a
 * result's reference links are keyed on. The sidecar sets it on every collection query.
 */
export const ORDERS_TABLE_ON_SHOP = workspace([
  panel('panel-main', [
    queryTab({
      title: 'orders · find',
      code: ORDERS_QUERY,
      dbName: 'shop',
      viewType: 'table',
      result: result(ORDERS, {
        collectionName: 'orders',
        explainStats: ixscan('placedAt_-1', ORDERS.length)
      })
    })
  ])
]);

/** The same result in the tree view, where a reference field links as a table cell does. */
export const ORDERS_TREE_ON_SHOP = workspace([
  panel('panel-main', [
    queryTab({
      title: 'orders · find',
      code: ORDERS_QUERY,
      dbName: 'shop',
      viewType: 'tree',
      result: result(ORDERS, {
        collectionName: 'orders',
        explainStats: ixscan('placedAt_-1', ORDERS.length)
      })
    })
  ])
]);

export const MARKDOWN = workspace([
  panel('panel-main', [
    markdownTab({
      title: 'Incident runbook',
      sourceLabel: 'saved query · Incident runbook',
      content: [
        '# Incident runbook',
        '',
        'What to do when the shop cluster is unhappy.',
        '',
        '## 1. Replica lag',
        '',
        'Check `rs.status()`. A secondary more than 60 seconds behind is a page.',
        '',
        '```js',
        'db.adminCommand({ replSetGetStatus: 1 })',
        '```',
        '',
        '## 2. Slow orders',
        '',
        '| Symptom | Likely cause |',
        '| --- | --- |',
        '| `COLLSCAN` on `orders` | the `status_1` index was dropped |',
        '| Queue depth climbing | a long-running `getmore` — check current ops |',
        '',
        '- [x] Confirm the index exists',
        '- [ ] Re-run the backfill',
        ''
      ].join('\n')
    })
  ])
]);

export const JSON_VIEWER = workspace([
  panel('panel-main', [
    jsonViewerTab({
      title: 'explain · orders',
      content: JSON.stringify(
        {
          queryPlanner: {
            namespace: 'shop.orders',
            winningPlan: {
              stage: 'FETCH',
              inputStage: { stage: 'IXSCAN', indexName: 'status_1', direction: 'forward' }
            },
            rejectedPlans: []
          },
          executionStats: {
            executionSuccess: true,
            nReturned: 42,
            executionTimeMillis: 14,
            totalKeysExamined: 42,
            totalDocsExamined: 42
          }
        },
        null,
        2
      )
    })
  ])
]);

/** Nothing open at all — the panel's own empty state, not the app's first run. */
export const NO_TABS = workspace([panel('panel-main', [])]);

/**
 * A PostgreSQL draft from Browse on `sales.orders`: the toolbar with the
 * connection, the database, the schema and the draft state, over the SQL editor.
 */
export const POSTGRESQL_DRAFT = workspace([
  panel('panel-main', [
    providerQueryTab({
      title: 'orders',
      active: true,
      originResource: {
        version: 1,
        providerId: 'postgresql',
        kind: 'table',
        database: 'warehouse',
        schema: 'sales',
        name: 'orders'
      },
      text: [
        'SELECT "id", "customer_id", "status", "total", "placed_at"',
        'FROM "sales"."orders"',
        'WHERE "status" <> \'cancelled\'',
        'ORDER BY "placed_at" DESC'
      ].join('\n')
    })
  ])
]);
