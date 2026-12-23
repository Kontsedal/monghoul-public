/**
 * Where a tool's effect lands: inside Monghoul, or on a database server. One of three maps over the
 * same tools: `toolCategories.ts` (context cost), `toolRisk.ts` (can it be undone) and this one
 * (whose data it is). Crossing this map with `TOOL_RISK` gives `permissionTier`, one row each in
 * the Permissions section, so a user can gate destructive tools that leave Monghoul without also
 * gating `theme_delete`.
 *
 * `database` means the call can reach a server: it queries one, copies between two, dials one, or
 * stops work running against one. Everything else is `monghoul`. The awkward ones:
 *
 * - `profile_delete` is `database`: it destroys the credentials that reach the server.
 * - `profile_create` and `profile_test` are `database`: they dial, and store credentials for, a
 *   host the caller composed.
 * - `operation_cancel` is `database`: the task runs against a server and is half done.
 * - `activity_clear` is `monghoul`, and still `destructive`.
 *
 * `toolTouches.unit.test.ts` checks that this map and `TOOL_RISK` cover the same set.
 */

import type { MCPPermissionTier, MCPToolTouches } from '@shared/mcp/mcpApprovals';
import { permissionTier } from '@shared/mcp/mcpApprovals';
import { isToolName, type ToolName } from './toolNames';
import { riskOf } from './toolRisk';

export const TOOL_TOUCHES: Record<ToolName, MCPToolTouches> = {
  // essentials — the split that makes this map necessary rather than derivable from the category.
  server_info: 'monghoul',
  // Answered from the catalog cache; it reaches no server.
  resource_describe: 'monghoul',
  profile_list: 'monghoul',
  resource_list: 'database',
  query_execute: 'database',
  // It plans, or runs a read, on the server.
  query_explain: 'database',
  result_get: 'monghoul',
  workspace_open: 'monghoul',
  workspace_get: 'monghoul',
  workspace_update: 'monghoul',
  tab_activate: 'monghoul',
  toast_show: 'monghoul',

  // meta — about the session's own tool surface, nothing else.
  discover_tools: 'monghoul',
  enable_tools: 'monghoul',
  disable_tools: 'monghoul',
  operation_get: 'monghoul',

  // schema — every one of these asks the server something.
  mongodb_index_list: 'database',
  mongodb_schema_analyze: 'database',
  // The cached map, from SQLite. It never starts a scan.
  mongodb_map_get: 'monghoul',
  mongodb_map_scan: 'database',
  mongodb_map_open: 'monghoul',
  mongodb_map_join_path: 'monghoul',
  mongodb_map_findings: 'monghoul',
  // An `add` looks a few values up once, the way Add relationship does, and writes only the map.
  mongodb_map_set_verdict: 'monghoul',
  // A PostgreSQL map is read from the catalog on each call, so its reads touch the server.
  postgresql_map_get: 'database',
  postgresql_map_scan: 'database',
  postgresql_map_open: 'monghoul',
  postgresql_map_join_path: 'database',
  postgresql_map_findings: 'database',
  postgresql_map_set_verdict: 'monghoul',
  clickhouse_map_get: 'database',
  clickhouse_map_scan: 'database',
  clickhouse_map_open: 'monghoul',
  clickhouse_map_join_path: 'database',
  clickhouse_map_findings: 'database',
  clickhouse_map_set_verdict: 'monghoul',
  sqlite_map_get: 'database',
  sqlite_map_scan: 'database',
  sqlite_map_open: 'monghoul',
  sqlite_map_join_path: 'database',
  sqlite_map_findings: 'database',
  sqlite_map_set_verdict: 'monghoul',
  mongodb_database_stats: 'database',
  mongodb_collection_stats: 'database',
  redis_scan_keys: 'database',
  redis_read_key: 'database',

  // tabs
  tab_search: 'monghoul',
  tab_restore: 'monghoul',
  tab_open_markdown: 'monghoul',
  tab_get: 'monghoul',
  tab_set_split: 'monghoul',
  tab_set_fullscreen: 'monghoul',
  tab_close: 'monghoul',
  tab_clone: 'monghoul',
  tab_reorder: 'monghoul',

  // panels
  panel_split: 'monghoul',
  panel_move_tab: 'monghoul',
  panel_remove: 'monghoul',
  panel_resize: 'monghoul',

  // windows
  window_list: 'monghoul',
  window_detach: 'monghoul',
  window_reattach: 'monghoul',
  window_set_bounds: 'monghoul',

  // charts
  chart_set: 'monghoul',

  // connections-admin — see the header for why all three are `database`.
  profile_test: 'database',
  profile_create: 'database',
  profile_delete: 'database',

  // pinned — a sidebar shortcut; the collection is not touched.
  pin_list: 'monghoul',
  pin_set: 'monghoul',

  // favorites — query TEXT the user saved, stored locally. Nothing runs.
  favorite_list: 'monghoul',
  favorite_save: 'monghoul',
  favorite_remove: 'monghoul',

  // logs — Monghoul's own record of what ran, not the server's.
  activity_list: 'monghoul',
  activity_clear: 'monghoul',
  activity_capture_get: 'monghoul',
  activity_capture_set: 'monghoul',

  // tasks — imports, exports and clones, all of them against a server.
  operation_list: 'database',
  operation_cancel: 'database',

  // clone-data
  mongodb_collection_copy: 'database',
  mongodb_database_copy: 'database',

  // themes
  theme_list: 'monghoul',
  theme_activate: 'monghoul',
  theme_get: 'monghoul',
  theme_schema_get: 'monghoul',
  theme_create: 'monghoul',
  theme_update: 'monghoul',
  theme_delete: 'monghoul',

  // sidebar — organisation and navigation. No database is read or written.
  sidebar_reveal: 'monghoul',
  sidebar_set_expanded: 'monghoul',
  sidebar_set_visible: 'monghoul',
  sidebar_tree_get: 'monghoul',
  sidebar_folder_create: 'monghoul',
  sidebar_folder_rename: 'monghoul',
  sidebar_node_remove: 'monghoul',
  sidebar_node_move: 'monghoul',
  sidebar_node_reorder: 'monghoul',
  sidebar_folder_set_collapsed: 'monghoul',

  // replica
  mongodb_replica_status: 'database'
};

/**
 * Fails CLOSED — a tool nobody placed is treated as reaching a server, which puts it in the
 * strictest row. Same direction as `riskOf`, and for the same reason: the cost of the wrong guess
 * is a gate the user thought they had.
 */
export function touchesOf(toolName: string): MCPToolTouches {
  return isToolName(toolName) ? TOOL_TOUCHES[toolName] : 'database';
}

/** Which Permissions row governs `toolName`, or `null` for a read. The gate calls this. */
export function tierOf(toolName: string): MCPPermissionTier | null {
  return permissionTier(riskOf(toolName), touchesOf(toolName));
}
