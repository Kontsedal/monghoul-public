/**
 * What each MCP tool can cost if the AI is wrong, which differs from what it can reach
 * (`mcpScopeGuard.ts`) and from its context cost (`toolCategories.ts`).
 *
 * - **read**: observes only. Never gated: the scope already bounds it, and approving a
 *   `profile_list` teaches people to click Approve without reading.
 * - **write**: changes something a user can see and put back (tabs, panels, windows, sidebar
 *   organization, favourites, themes, navigation, toasts).
 * - **destructive**: destroys data, stops work in flight, or hands over arbitrary execution; undo
 *   is not a click.
 *
 * Every tool in `TOOL_NAMES` has a row (the type holds it); `toolRisk.unit.test.ts` boots the real
 * server to prove it.
 */

import type { MCPRiskClass } from '@shared/mcp/mcpApprovals';
import { isToolName, type ToolName } from './toolNames';

export const TOOL_RISK: Record<ToolName, MCPRiskClass> = {
  // essentials
  server_info: 'read',
  // Identity, kind and capabilities from what is cached; it executes no object.
  resource_describe: 'read',
  profile_list: 'read',
  resource_list: 'read',
  // Arbitrary code against a live connection. Its worst case is not "a query" — it is a
  // `dropDatabase()`, and no argument inspection can bound that in advance.
  query_execute: 'destructive',
  // A SQL plan. An estimate runs nothing; an analyze runs a read, and a data change is never run.
  // It gates its analyze itself, as `query_execute` gates a read (`explainTool.ts`).
  query_explain: 'read',
  result_get: 'read',
  workspace_open: 'write',
  workspace_get: 'read',
  workspace_update: 'write',
  tab_activate: 'write',
  toast_show: 'write',

  // meta
  discover_tools: 'read',
  // Not reads, despite listing tools being the shape of them: they MUTATE which tools this
  // session exposes, which is the model changing its own reach. `write` rather than
  // `destructive` because it is per-session and reversible in a call, and because `write`
  // defaults to `allow` — nothing starts prompting, but a user who moves Writes to Ask now
  // gets asked about the one call that widens the surface. The user's own block list
  // (`shared/mcp/mcpCategories.ts`) is what bounds it absolutely.
  enable_tools: 'write',
  disable_tools: 'write',
  // Reads an approval's state and hands back a result the user already agreed to. Gating the tool
  // that reports a decision behind another decision is a loop.
  operation_get: 'read',

  // schema
  mongodb_index_list: 'read',
  mongodb_schema_analyze: 'read',
  mongodb_map_get: 'read',
  // Samples every collection and looks values up: reads only, like mongodb_schema_analyze.
  mongodb_map_scan: 'read',
  mongodb_map_open: 'write',
  // Text only: the pipeline is written out and never run.
  mongodb_map_join_path: 'read',
  mongodb_map_findings: 'read',
  // Writes Monghoul's own map, never the database.
  mongodb_map_set_verdict: 'write',
  // PostgreSQL's map tools take the MongoDB tools' risk: the catalog and a Scan
  // only read, and a verdict writes Monghoul's own map.
  postgresql_map_get: 'read',
  postgresql_map_scan: 'read',
  postgresql_map_open: 'write',
  postgresql_map_join_path: 'read',
  postgresql_map_findings: 'read',
  postgresql_map_set_verdict: 'write',
  clickhouse_map_get: 'read',
  clickhouse_map_scan: 'read',
  clickhouse_map_open: 'write',
  clickhouse_map_join_path: 'read',
  clickhouse_map_findings: 'read',
  clickhouse_map_set_verdict: 'write',
  sqlite_map_get: 'read',
  sqlite_map_scan: 'read',
  sqlite_map_open: 'write',
  sqlite_map_join_path: 'read',
  sqlite_map_findings: 'read',
  sqlite_map_set_verdict: 'write',
  mongodb_database_stats: 'read',
  mongodb_collection_stats: 'read',
  // Redis's reads are never gated; the scope is their bound.
  redis_scan_keys: 'read',
  redis_read_key: 'read',

  // tabs
  tab_search: 'read',
  tab_restore: 'write',
  tab_open_markdown: 'write',
  tab_get: 'read',
  tab_set_split: 'write',
  tab_set_fullscreen: 'write',
  // A closed tab is not a destroyed one — `tab_restore` brings it back with its code.
  tab_close: 'write',
  tab_clone: 'write',
  tab_reorder: 'write',

  // panels
  panel_split: 'write',
  panel_move_tab: 'write',
  // Layout only: the panel's tabs move, they are not closed with it.
  panel_remove: 'write',
  panel_resize: 'write',

  // windows
  window_list: 'read',
  window_detach: 'write',
  window_reattach: 'write',
  window_set_bounds: 'write',

  // charts
  chart_set: 'write',

  // connections-admin
  // Not a read: it DIALS a URI the caller composed, so a model that has been talked into it can
  // make the app reach an arbitrary host. Nothing is destroyed, hence `write` and not more.
  profile_test: 'write',
  profile_create: 'write',
  profile_delete: 'destructive',

  // pinned
  pin_list: 'read',
  pin_set: 'write',

  // favorites
  favorite_list: 'read',
  favorite_save: 'write',
  // A saved query the user wrote, with no undo anywhere in the product.
  favorite_remove: 'destructive',

  // logs
  activity_list: 'read',
  activity_clear: 'destructive',
  activity_capture_get: 'read',
  activity_capture_set: 'write',

  // tasks
  operation_list: 'read',
  // Stops work already in flight — a half-finished import or clone is not a state the app can
  // put back.
  operation_cancel: 'destructive',

  // clone-data
  mongodb_collection_copy: 'destructive',
  mongodb_database_copy: 'destructive',

  // themes
  theme_list: 'read',
  theme_activate: 'write',
  theme_get: 'read',
  theme_schema_get: 'read',
  theme_create: 'write',
  theme_update: 'write',
  theme_delete: 'destructive',

  // sidebar
  sidebar_reveal: 'write',
  sidebar_set_expanded: 'write',
  sidebar_set_visible: 'write',
  sidebar_tree_get: 'read',
  sidebar_folder_create: 'write',
  sidebar_folder_rename: 'write',
  // Destructive because the node itself is gone with no undo, NOT because of a cascade: the
  // repository re-parents a folder's children to the root before deleting it
  // (`sidebarTreeRepository.ts`), precisely so the CASCADE does not take the item nodes. The
  // organisation is destroyed; what was organised is not.
  sidebar_node_remove: 'destructive',
  sidebar_node_move: 'write',
  sidebar_node_reorder: 'write',
  sidebar_folder_set_collapsed: 'write',

  // replica
  mongodb_replica_status: 'read'
};

/**
 * Fails CLOSED — an unclassified tool is treated as `destructive`.
 *
 * This is the OPPOSITE of `TOOL_CATEGORIES`, where a tool nobody categorised stays enabled. The
 * two defaults are asymmetric on purpose: a missed category costs an AI client some context,
 * while a missed risk class costs the user a gate they thought they had. The drift test makes
 * either omission loud, so the fallback is a safety net rather than a policy.
 */
export function riskOf(toolName: string): MCPRiskClass {
  return isToolName(toolName) ? TOOL_RISK[toolName] : 'destructive';
}
