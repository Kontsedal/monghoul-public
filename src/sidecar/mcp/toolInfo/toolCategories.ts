/**
 * The category NAMES live in `@shared/mcp/mcpCategories` because the renderer's switchboard writes a
 * block list against them. The map below — which tool is in which category — stays here: it
 * changes whenever a tool is registered, and a renderer copy would be a second source of truth.
 */
import type { ToolCategory } from '@shared/mcp/mcpCategories';
import type { ToolName } from './toolNames';

export type { ToolCategory };

// Every tool of `TOOL_NAMES` has a row; the type makes a missing or an unknown name an error.
// Tools in `essentials` and `meta` are always visible; everything else starts
// disabled and must be turned on via the `enable_tools` meta-tool.
export const TOOL_CATEGORIES: Record<ToolName, ToolCategory> = {
  // essentials — the bare minimum to query Mongo and surface results.
  // What this server is, and what one resource is.
  server_info: 'essentials',
  resource_describe: 'essentials',
  profile_list: 'essentials',
  resource_list: 'essentials',
  query_execute: 'essentials',
  query_explain: 'essentials',
  result_get: 'essentials',
  workspace_open: 'essentials',
  workspace_get: 'essentials',
  workspace_update: 'essentials',
  tab_activate: 'essentials',
  toast_show: 'essentials',

  // meta — discovery / enable / disable controls.
  discover_tools: 'meta',
  enable_tools: 'meta',
  disable_tools: 'meta',
  // `operation_get` carries the v1 `check_approval` (a `meta` tool) and `get_tab_result`'s
  // pending part, and sits in `essentials`. Both groups are unblockable.
  operation_get: 'essentials',

  // schema
  mongodb_index_list: 'schema',
  mongodb_schema_analyze: 'schema',
  mongodb_map_get: 'schema',
  mongodb_map_scan: 'schema',
  mongodb_map_open: 'schema',
  mongodb_map_join_path: 'schema',
  mongodb_map_findings: 'schema',
  mongodb_map_set_verdict: 'schema',
  // PostgreSQL's map tools share the MongoDB tools' group.
  postgresql_map_get: 'schema',
  postgresql_map_scan: 'schema',
  postgresql_map_open: 'schema',
  postgresql_map_join_path: 'schema',
  postgresql_map_findings: 'schema',
  postgresql_map_set_verdict: 'schema',
  clickhouse_map_get: 'schema',
  clickhouse_map_scan: 'schema',
  clickhouse_map_open: 'schema',
  clickhouse_map_join_path: 'schema',
  clickhouse_map_findings: 'schema',
  clickhouse_map_set_verdict: 'schema',
  sqlite_map_get: 'schema',
  sqlite_map_scan: 'schema',
  sqlite_map_open: 'schema',
  sqlite_map_join_path: 'schema',
  sqlite_map_findings: 'schema',
  sqlite_map_set_verdict: 'schema',

  mongodb_database_stats: 'schema',
  mongodb_collection_stats: 'schema',

  // redis
  redis_scan_keys: 'redis',
  redis_read_key: 'redis',

  // tabs
  tab_search: 'tabs',
  tab_restore: 'tabs',
  tab_open_markdown: 'tabs',
  tab_get: 'tabs',
  tab_set_split: 'tabs',
  tab_set_fullscreen: 'tabs',
  tab_close: 'tabs',
  tab_clone: 'tabs',
  tab_reorder: 'tabs',

  // panels
  panel_split: 'panels',
  panel_move_tab: 'panels',
  panel_remove: 'panels',
  panel_resize: 'panels',

  // windows
  window_list: 'windows',
  window_detach: 'windows',
  window_reattach: 'windows',
  window_set_bounds: 'windows',

  // charts
  chart_set: 'charts',

  // connections-admin
  profile_test: 'connections-admin',
  profile_create: 'connections-admin',
  profile_delete: 'connections-admin',

  // pinned
  pin_list: 'pinned',
  pin_set: 'pinned',

  // favorites
  favorite_list: 'favorites',
  favorite_save: 'favorites',
  favorite_remove: 'favorites',

  // logs
  activity_list: 'logs',
  activity_clear: 'logs',
  activity_capture_get: 'logs',
  activity_capture_set: 'logs',

  // tasks
  operation_list: 'tasks',
  operation_cancel: 'tasks',

  // clone-data
  mongodb_collection_copy: 'clone-data',
  mongodb_database_copy: 'clone-data',

  // themes
  theme_list: 'themes',
  theme_activate: 'themes',
  theme_get: 'themes',
  theme_schema_get: 'themes',
  theme_create: 'themes',
  theme_update: 'themes',
  theme_delete: 'themes',

  // sidebar
  sidebar_reveal: 'sidebar',
  sidebar_set_expanded: 'sidebar',
  sidebar_set_visible: 'sidebar',
  sidebar_tree_get: 'sidebar',
  sidebar_folder_create: 'sidebar',
  sidebar_folder_rename: 'sidebar',
  sidebar_node_remove: 'sidebar',
  sidebar_node_move: 'sidebar',
  sidebar_node_reorder: 'sidebar',
  sidebar_folder_set_collapsed: 'sidebar',

  // replica
  mongodb_replica_status: 'replica'
};

export const CATEGORY_NOTES: Partial<Record<ToolCategory, string>> = {
  redis:
    'Read the keys of a Redis database. `resource_list` lists the databases (indexes as text); `redis_scan_keys` scans keys a batch at a time with SCAN, never KEYS; `redis_read_key` reads one key and a page of its value. A key is `key` (UTF-8 text) or `keyBase64`.',
  schema:
    'Inspect collection schema, db sizes, and stats. Useful before writing queries against unfamiliar data. `mongodb_index_list` refreshes the cached index list.',
  tabs: `One task = one tab. \`query_execute\` opens its own tab for each query; \`workspace_update\` changes an open tab's code for the user to read and run.
\`tab_clone\` to branch, \`tab_close\` to clean up, \`tab_search\` to find existing work.
After \`chart_set\`, call \`tab_set_fullscreen({"tabId": "TAB_ID", "mode": "tab"})\` to give the chart maximum space.`,
  panels: `\`panel_split\` for side-by-side comparison; with \`tabId\` it moves that tab into the new panel. \`panel_move_tab\` moves a tab later.
\`panel_resize\` to give one panel more room; \`panel_remove\` collapses an empty one.`,
  windows: 'Detach tabs into separate OS windows for multi-monitor workflows.',
  charts: `After a query returns an array:
1. \`chart_set\`: choose the chart type and map the fields (dot notation: \`"_id"\`, \`"total"\`).
2. Also enable the \`tabs\` category and call \`tab_set_fullscreen({"tabId": "TAB_ID", "mode": "tab"})\` to give the chart maximum space.

Types: \`bar\`, \`hbar\` (horizontal, good for Top N), \`line\`, \`pie\`, \`scatter\`, \`area\`, \`stackedBar\`, \`stackedArea\`, \`kpi\` (big numbers), \`histogram\` (bins of the numeric \`xAxisField\`), \`heatmap\` (X by \`yCategoryField\`, or \`heatmapMode: "weekday-hour"\`), \`boxplot\` (spread per X category).
Aggregation: \`sum\`, \`count\`, \`avg\`, \`min\`, \`max\`, \`none\`.

Patterns:
- **Top N**: \`chart_set({"tabId": "TAB_ID", "chartType": "hbar", "xAxisField": "_id", "yAxisField": "total", "aggregation": "none", "sortBy": {"field": "total", "direction": "desc"}, "dataLimit": 10})\`
- **Time series**: \`chart_set({"tabId": "TAB_ID", "chartType": "line", "xAxisField": "createdAt", "yAxisField": "total", "aggregation": "sum", "dateAggregation": {"field": "createdAt", "interval": "day"}})\`
- **Distribution**: \`chart_set({"tabId": "TAB_ID", "chartType": "pie", "xAxisField": "status", "aggregation": "count"})\`
- **Single number**: \`chart_set({"tabId": "TAB_ID", "chartType": "kpi", "xAxisField": "", "yAxisFields": ["total"], "aggregation": "sum"})\`
- **Comparison**: \`chart_set({"tabId": "TAB_ID", "chartType": "bar", "xAxisField": "_id", "yAxisFields": ["revenue", "orders"], "aggregation": "none", "dualAxis": {"rightAxisIndices": [1]}})\`: \`dualAxis\` when the scales differ`,
  'connections-admin':
    'Add, test, or delete saved MongoDB connections. The user usually creates these manually — only use when explicitly asked.',
  pinned:
    'Pin collections to the sidebar for quick access, or unpin them: `pin_set` with `pinned`. `pin_list` first to see what is already pinned.',
  favorites:
    'Save reusable query snippets the user can launch later. `favorite_save` accepts an optional chartConfig.',
  logs: "Read the app's operation log: the queries and other operations that ran, from the app and from assistants. `activity_capture_set` controls how much response data is kept. Your own tool calls are in the user's AI activity trail, which no tool reads.",
  tasks:
    'Operations the app runs in the background (export, import, copy, generate, queries). Poll `operation_list`, or name one with its `operationId`; use `operation_cancel` to stop one.',
  'clone-data':
    'Copy collections or whole databases between MongoDB servers. Runs as a background task — poll progress via the `tasks` category.',
  themes:
    'Manage editor themes. `theme_list` for the catalog; `theme_schema_get` returns the full color/palette schema before creating or updating a theme.',
  sidebar: `Navigate the sidebar (\`sidebar_reveal\`, \`sidebar_set_expanded\`) and organize it into folders (\`sidebar_folder_create\`, \`sidebar_node_move\`).
\`sidebar_tree_get\` shows the current organization.`,
  replica: 'Inspect MongoDB replica set status, member health, and election info.'
};

export function deriveToolSummary(description: string | undefined): string {
  if (!description) return '';
  const firstSentence = description.split(/(?<=[.!?])\s+/)[0] ?? description;
  return firstSentence.length > 110 ? `${firstSentence.slice(0, 107)}...` : firstSentence;
}
