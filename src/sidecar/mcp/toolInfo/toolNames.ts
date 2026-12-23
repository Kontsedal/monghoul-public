/**
 * The name of every MCP tool this build registers, as one closed list.
 *
 * The registries beside it (`toolCategories.ts`, `toolRisk.ts`, `toolTouches.ts`, the summaries,
 * the presenters, the subjects and the name sets) are typed against `ToolName`. So a tool that one
 * of them misses, or a name no tool has, fails the typecheck.
 *
 * `toolBlocks.unit.test.ts` holds that the server registers exactly this list.
 */
export const TOOL_NAMES = [
  // essentials
  'server_info',
  'profile_list',
  'resource_list',
  'resource_describe',
  'query_execute',
  'query_explain',
  'operation_get',
  'result_get',
  'workspace_open',
  'workspace_update',
  'workspace_get',
  'tab_activate',
  'toast_show',

  // meta
  'discover_tools',
  'enable_tools',
  'disable_tools',

  // schema
  'mongodb_index_list',
  'mongodb_schema_analyze',
  'mongodb_database_stats',
  'mongodb_collection_stats',
  'mongodb_map_get',
  'mongodb_map_scan',
  'mongodb_map_open',
  'mongodb_map_join_path',
  'mongodb_map_findings',
  'mongodb_map_set_verdict',
  'postgresql_map_get',
  'postgresql_map_scan',
  'postgresql_map_open',
  'postgresql_map_join_path',
  'postgresql_map_findings',
  'postgresql_map_set_verdict',
  'clickhouse_map_get',
  'clickhouse_map_scan',
  'clickhouse_map_open',
  'clickhouse_map_join_path',
  'clickhouse_map_findings',
  'clickhouse_map_set_verdict',
  'sqlite_map_get',
  'sqlite_map_scan',
  'sqlite_map_open',
  'sqlite_map_join_path',
  'sqlite_map_findings',
  'sqlite_map_set_verdict',

  // redis: key reads
  'redis_scan_keys',
  'redis_read_key',

  // tabs
  'tab_search',
  'tab_restore',
  'tab_open_markdown',
  'tab_get',
  'tab_set_split',
  'tab_set_fullscreen',
  'tab_close',
  'tab_clone',
  'tab_reorder',

  // panels
  'panel_split',
  'panel_move_tab',
  'panel_remove',
  'panel_resize',

  // windows
  'window_list',
  'window_detach',
  'window_reattach',
  'window_set_bounds',

  // charts
  'chart_set',

  // connections-admin
  'profile_test',
  'profile_create',
  'profile_delete',

  // pinned
  'pin_list',
  'pin_set',

  // favorites
  'favorite_list',
  'favorite_save',
  'favorite_remove',

  // logs
  'activity_list',
  'activity_clear',
  'activity_capture_get',
  'activity_capture_set',

  // tasks
  'operation_list',
  'operation_cancel',

  // clone-data
  'mongodb_collection_copy',
  'mongodb_database_copy',

  // themes
  'theme_list',
  'theme_activate',
  'theme_get',
  'theme_schema_get',
  'theme_create',
  'theme_update',
  'theme_delete',

  // sidebar
  'sidebar_reveal',
  'sidebar_set_expanded',
  'sidebar_set_visible',
  'sidebar_tree_get',
  'sidebar_folder_create',
  'sidebar_folder_rename',
  'sidebar_node_remove',
  'sidebar_node_move',
  'sidebar_node_reorder',
  'sidebar_folder_set_collapsed',

  // replica
  'mongodb_replica_status'
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

const NAMES: ReadonlySet<string> = new Set(TOOL_NAMES);

/** Whether `name` is a tool of this build. A stored or client-sent name is a plain string. */
export function isToolName(name: string): name is ToolName {
  return NAMES.has(name);
}
