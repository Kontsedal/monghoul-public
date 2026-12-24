/**
 * The v1 MCP tool names and the v2 tools that carry each one. A merged v2 tool lists every v1 tool it carries; `get_tab_result` is carried by
 * two (`operation_get` for its pending part, `result_get` for the result), so a switch saved on it
 * keeps its reach on both.
 *
 * Shared, because two readers need it: the sidecar's settings normalizer, which reads a v1 name
 * that reaches the stored lists as blocked and marked for review, and the AI Access settings,
 * which name the v1 tools a marked v2 tool now carries. The migration stage that rewrites the
 * saved switches keeps its own frozen copy, because a landed stage may not change.
 */
export const V1_TOOL_MAP: Readonly<Record<string, readonly string[]>> = {
  list_connections: ['profile_list'],
  sync_databases: ['resource_list'],
  sync_collections: ['resource_list'],
  execute_query: ['query_execute'],
  get_tab_result: ['operation_get', 'result_get'],
  create_query_tab: ['workspace_open'],
  get_workspace: ['workspace_get'],
  update_tab_code: ['workspace_update'],
  activate_tab: ['tab_activate'],
  show_toast: ['toast_show'],
  discover_tools: ['discover_tools'],
  enable_tools: ['enable_tools'],
  disable_tools: ['disable_tools'],
  check_approval: ['operation_get'],
  sync_indexes: ['mongodb_index_list'],
  analyze_schema: ['mongodb_schema_analyze'],
  get_database_map: ['mongodb_map_get'],
  scan_database_map: ['mongodb_map_scan'],
  open_database_map: ['mongodb_map_open'],
  find_join_path: ['mongodb_map_join_path'],
  get_database_findings: ['mongodb_map_findings'],
  set_relationship_verdict: ['mongodb_map_set_verdict'],
  calculate_db_size: ['mongodb_database_stats'],
  calculate_collection_stats: ['mongodb_collection_stats'],
  search_tabs: ['tab_search'],
  restore_tab: ['tab_restore'],
  create_markdown_tab: ['tab_open_markdown'],
  get_tab: ['tab_get'],
  set_editor_split_size: ['tab_set_split'],
  set_result_fullscreen: ['tab_set_fullscreen'],
  remove_tab: ['tab_close'],
  clone_tab: ['tab_clone'],
  reorder_tabs: ['tab_reorder'],
  split_and_move_tab: ['panel_split'],
  split_panel: ['panel_split'],
  move_tab_to_panel: ['panel_move_tab'],
  remove_panel: ['panel_remove'],
  resize_panels: ['panel_resize'],
  get_detached_windows: ['window_list'],
  detach_tab: ['window_detach'],
  reattach_tab: ['window_reattach'],
  update_window_bounds: ['window_set_bounds'],
  save_chart_config: ['chart_set'],
  test_connection: ['profile_test'],
  add_connection: ['profile_create'],
  delete_connection: ['profile_delete'],
  list_pinned_collections: ['pin_list'],
  pin_collection: ['pin_set'],
  unpin_collection: ['pin_set'],
  list_favorite_queries: ['favorite_list'],
  save_favorite_query: ['favorite_save'],
  remove_favorite_query: ['favorite_remove'],
  list_operation_logs: ['activity_list'],
  clear_operation_logs: ['activity_clear'],
  get_log_response_storage_config: ['activity_capture_get'],
  set_log_response_storage_config: ['activity_capture_set'],
  list_running_tasks: ['operation_list'],
  cancel_task: ['operation_cancel'],
  get_task_progress: ['operation_list'],
  clone_collection: ['mongodb_collection_copy'],
  clone_database: ['mongodb_database_copy'],
  list_themes: ['theme_list'],
  set_active_theme: ['theme_activate'],
  get_active_theme: ['theme_get'],
  get_theme_schema: ['theme_schema_get'],
  create_theme: ['theme_create'],
  update_theme: ['theme_update'],
  delete_theme: ['theme_delete'],
  navigate_to_collection: ['sidebar_reveal'],
  navigate_to_database: ['sidebar_reveal'],
  navigate_to_connection: ['sidebar_reveal'],
  expand_in_sidebar: ['sidebar_set_expanded'],
  collapse_in_sidebar: ['sidebar_set_expanded'],
  toggle_sidebar: ['sidebar_set_visible'],
  list_sidebar_tree: ['sidebar_tree_get'],
  create_sidebar_folder: ['sidebar_folder_create'],
  rename_sidebar_folder: ['sidebar_folder_rename'],
  remove_sidebar_node: ['sidebar_node_remove'],
  move_sidebar_node: ['sidebar_node_move'],
  reorder_sidebar_nodes: ['sidebar_node_reorder'],
  toggle_sidebar_folder_collapsed: ['sidebar_folder_set_collapsed'],
  get_replica_set_status: ['mongodb_replica_status']
};

/** The v2 tools that carry a v1 name, or `undefined` for a name that is not a v1 tool. */
export function v2ToolsOf(name: string): readonly string[] | undefined {
  return Object.hasOwn(V1_TOOL_MAP, name) ? V1_TOOL_MAP[name] : undefined;
}

/**
 * The site's guide for MCP clients that move from the 1.x tool names to 2.0. The app wiki's `guides/mcp-v2-migration.md` is its source copy.
 */
export const MCP_MIGRATION_GUIDE_URL = 'https://monghoul.com/docs/reference/mcp-2-migration/';

/**
 * The answer to a call of a 1.x tool name that 2.0 removed, or `undefined` for any other name.
 * It names the 2.0 tools that carry the name and the guide,
 * and runs nothing: no alias, no translation. The three names both versions share are not
 * removed.
 */
export function retiredToolGuidance(name: string): string | undefined {
  const carriers = v2ToolsOf(name);
  if (carriers === undefined || carriers.includes(name)) return undefined;
  const use = carriers.map((tool) => `"${tool}"`).join(' or ');
  return `"${name}" is a Monghoul 1.x tool name, and Monghoul 2.0 runs nothing under it. Call ${use} instead; its arguments changed too. server_info's renamedTools maps every 1.x name, and the migration guide is at ${MCP_MIGRATION_GUIDE_URL}`;
}

/** The v1 tools a v2 tool carries, in the v1 order. Empty for a tool new in v2. */
export function v1SourcesOf(v2Name: string): string[] {
  return Object.keys(V1_TOOL_MAP).filter((v1) => V1_TOOL_MAP[v1]?.includes(v2Name));
}

/**
 * Every name a tool is recorded under: a v2 tool with the v1 tools it
 * carries, and a v1 name with its v2 tools and their other sources. The activity rows keep the
 * name they were written with, so the AI Activity filter matches a tool by its family. A name the
 * map does not know is its own family.
 */
export function toolFamily(name: string): string[] {
  const v2Tools = v2ToolsOf(name) ?? [name];
  const family = new Set<string>([name]);
  for (const tool of v2Tools) {
    family.add(tool);
    for (const source of v1SourcesOf(tool)) family.add(source);
  }
  return [...family];
}

/**
 * The name the AI Activity filter offers for a recorded one: a v1 name reads as the v2
 * tool that carries it (the last, for `get_tab_result`, whose result half is `result_get`); any
 * other name as it is.
 */
export function currentToolName(name: string): string {
  const v2Tools = v2ToolsOf(name);
  if (!v2Tools || (v2Tools.length === 1 && v2Tools[0] === name)) return name;
  return v2Tools.at(-1) ?? name;
}

/**
 * The stored switch lists as the v2 catalog reads them. The migration
 * stage rewrote them once; a v1 name that still reaches them (an older renderer writing back what
 * it read, or a row the stage could not parse) is read as its v2 tools, switched off and marked for
 * review, so it never switches a tool on. A mark is kept only on a tool that is switched off.
 */
export function normalizeToolSwitches(
  blockedTools: readonly string[],
  toolsToReview: unknown
): { blockedTools: string[]; toolsToReview: string[] } {
  const blocked: string[] = [];
  const marked = new Set<string>(
    Array.isArray(toolsToReview)
      ? toolsToReview.filter((name): name is string => typeof name === 'string' && name !== '')
      : []
  );
  for (const name of blockedTools) {
    const v2 = v2ToolsOf(name);
    // The three meta tools kept their names: a switch on one is not a v1 name.
    const renamed = v2 !== undefined && !(v2.length === 1 && v2[0] === name);
    for (const tool of v2 ?? [name]) {
      if (!blocked.includes(tool)) blocked.push(tool);
      if (renamed) marked.add(tool);
    }
  }
  return {
    blockedTools: blocked,
    toolsToReview: [...marked].filter((tool) => blocked.includes(tool))
  };
}
