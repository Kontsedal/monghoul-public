/**
 * Stage 9, `m07-mcp-tools-to-review`: the saved AI Access switches move to the v2 tool names. It
 * adds `mcp_settings.tools_to_review` and rewrites the singleton row in the same transaction,
 * before settings are first read on the first launch of the v2 catalog.
 * - `blocked_tools`: each v1 name becomes the v2 tools carrying it. A v2 tool whose v1 sources are
 *   all off is off; mixed sources mean off and marked in `tools_to_review`, so a merge never
 *   switches on a tool the user had off. Names that are not v1 tools stay.
 * - `tool_policy.toolOverrides`: each v1 key moves to its v2 tools. A merged tool keeps an override
 *   only when all sources agree (none included); otherwise `ask` if any source's effective decision
 *   is `ask`, else no override. Nothing loosens; tiers stay.
 * - `blocked_categories` is untouched (16 category IDs).
 * The map and the v1 categories, risks and sides are a frozen copy (a landed stage may not change).
 * A run over v2 names changes nothing. Details name counts only.
 */
import type { Database } from 'bun:sqlite';
import type { MigrationStage } from './stage';

type Risk = 'read' | 'write' | 'destructive';
type Touches = 'monghoul' | 'database';
type Decision = 'allow' | 'ask';
type Tier = 'workspace' | 'appDelete' | 'database';

interface V1Tool {
  v2: readonly string[];
  category: string;
  risk: Risk;
  touches: Touches;
}

/** The 82 v1 tools at 1.14.1, frozen, with the v2 tools that carry each. */
const V1_TOOLS: Readonly<Record<string, V1Tool>> = {
  list_connections: {
    v2: ['profile_list'],
    category: 'essentials',
    risk: 'read',
    touches: 'monghoul'
  },
  sync_databases: {
    v2: ['resource_list'],
    category: 'essentials',
    risk: 'read',
    touches: 'database'
  },
  sync_collections: {
    v2: ['resource_list'],
    category: 'essentials',
    risk: 'read',
    touches: 'database'
  },
  execute_query: {
    v2: ['query_execute'],
    category: 'essentials',
    risk: 'destructive',
    touches: 'database'
  },
  get_tab_result: {
    v2: ['operation_get', 'result_get'],
    category: 'essentials',
    risk: 'read',
    touches: 'monghoul'
  },
  create_query_tab: {
    v2: ['workspace_open'],
    category: 'essentials',
    risk: 'write',
    touches: 'monghoul'
  },
  get_workspace: {
    v2: ['workspace_get'],
    category: 'essentials',
    risk: 'read',
    touches: 'monghoul'
  },
  update_tab_code: {
    v2: ['workspace_update'],
    category: 'essentials',
    risk: 'write',
    touches: 'monghoul'
  },
  activate_tab: {
    v2: ['tab_activate'],
    category: 'essentials',
    risk: 'write',
    touches: 'monghoul'
  },
  show_toast: { v2: ['toast_show'], category: 'essentials', risk: 'write', touches: 'monghoul' },
  discover_tools: { v2: ['discover_tools'], category: 'meta', risk: 'read', touches: 'monghoul' },
  enable_tools: { v2: ['enable_tools'], category: 'meta', risk: 'write', touches: 'monghoul' },
  disable_tools: { v2: ['disable_tools'], category: 'meta', risk: 'write', touches: 'monghoul' },
  check_approval: { v2: ['operation_get'], category: 'meta', risk: 'read', touches: 'monghoul' },
  sync_indexes: {
    v2: ['mongodb_index_list'],
    category: 'schema',
    risk: 'read',
    touches: 'database'
  },
  analyze_schema: {
    v2: ['mongodb_schema_analyze'],
    category: 'schema',
    risk: 'read',
    touches: 'database'
  },
  get_database_map: {
    v2: ['mongodb_map_get'],
    category: 'schema',
    risk: 'read',
    touches: 'monghoul'
  },
  scan_database_map: {
    v2: ['mongodb_map_scan'],
    category: 'schema',
    risk: 'read',
    touches: 'database'
  },
  open_database_map: {
    v2: ['mongodb_map_open'],
    category: 'schema',
    risk: 'write',
    touches: 'monghoul'
  },
  find_join_path: {
    v2: ['mongodb_map_join_path'],
    category: 'schema',
    risk: 'read',
    touches: 'monghoul'
  },
  get_database_findings: {
    v2: ['mongodb_map_findings'],
    category: 'schema',
    risk: 'read',
    touches: 'monghoul'
  },
  set_relationship_verdict: {
    v2: ['mongodb_map_set_verdict'],
    category: 'schema',
    risk: 'write',
    touches: 'monghoul'
  },
  calculate_db_size: {
    v2: ['mongodb_database_stats'],
    category: 'schema',
    risk: 'read',
    touches: 'database'
  },
  calculate_collection_stats: {
    v2: ['mongodb_collection_stats'],
    category: 'schema',
    risk: 'read',
    touches: 'database'
  },
  search_tabs: { v2: ['tab_search'], category: 'tabs', risk: 'read', touches: 'monghoul' },
  restore_tab: { v2: ['tab_restore'], category: 'tabs', risk: 'write', touches: 'monghoul' },
  create_markdown_tab: {
    v2: ['tab_open_markdown'],
    category: 'tabs',
    risk: 'write',
    touches: 'monghoul'
  },
  get_tab: { v2: ['tab_get'], category: 'tabs', risk: 'read', touches: 'monghoul' },
  set_editor_split_size: {
    v2: ['tab_set_split'],
    category: 'tabs',
    risk: 'write',
    touches: 'monghoul'
  },
  set_result_fullscreen: {
    v2: ['tab_set_fullscreen'],
    category: 'tabs',
    risk: 'write',
    touches: 'monghoul'
  },
  remove_tab: { v2: ['tab_close'], category: 'tabs', risk: 'write', touches: 'monghoul' },
  clone_tab: { v2: ['tab_clone'], category: 'tabs', risk: 'write', touches: 'monghoul' },
  reorder_tabs: { v2: ['tab_reorder'], category: 'tabs', risk: 'write', touches: 'monghoul' },
  split_and_move_tab: {
    v2: ['panel_split'],
    category: 'panels',
    risk: 'write',
    touches: 'monghoul'
  },
  split_panel: { v2: ['panel_split'], category: 'panels', risk: 'write', touches: 'monghoul' },
  move_tab_to_panel: {
    v2: ['panel_move_tab'],
    category: 'panels',
    risk: 'write',
    touches: 'monghoul'
  },
  remove_panel: { v2: ['panel_remove'], category: 'panels', risk: 'write', touches: 'monghoul' },
  resize_panels: { v2: ['panel_resize'], category: 'panels', risk: 'write', touches: 'monghoul' },
  get_detached_windows: {
    v2: ['window_list'],
    category: 'windows',
    risk: 'read',
    touches: 'monghoul'
  },
  detach_tab: { v2: ['window_detach'], category: 'windows', risk: 'write', touches: 'monghoul' },
  reattach_tab: {
    v2: ['window_reattach'],
    category: 'windows',
    risk: 'write',
    touches: 'monghoul'
  },
  update_window_bounds: {
    v2: ['window_set_bounds'],
    category: 'windows',
    risk: 'write',
    touches: 'monghoul'
  },
  save_chart_config: { v2: ['chart_set'], category: 'charts', risk: 'write', touches: 'monghoul' },
  test_connection: {
    v2: ['profile_test'],
    category: 'connections-admin',
    risk: 'write',
    touches: 'database'
  },
  add_connection: {
    v2: ['profile_create'],
    category: 'connections-admin',
    risk: 'write',
    touches: 'database'
  },
  delete_connection: {
    v2: ['profile_delete'],
    category: 'connections-admin',
    risk: 'destructive',
    touches: 'database'
  },
  list_pinned_collections: {
    v2: ['pin_list'],
    category: 'pinned',
    risk: 'read',
    touches: 'monghoul'
  },
  pin_collection: { v2: ['pin_set'], category: 'pinned', risk: 'write', touches: 'monghoul' },
  unpin_collection: { v2: ['pin_set'], category: 'pinned', risk: 'write', touches: 'monghoul' },
  list_favorite_queries: {
    v2: ['favorite_list'],
    category: 'favorites',
    risk: 'read',
    touches: 'monghoul'
  },
  save_favorite_query: {
    v2: ['favorite_save'],
    category: 'favorites',
    risk: 'write',
    touches: 'monghoul'
  },
  remove_favorite_query: {
    v2: ['favorite_remove'],
    category: 'favorites',
    risk: 'destructive',
    touches: 'monghoul'
  },
  list_operation_logs: {
    v2: ['activity_list'],
    category: 'logs',
    risk: 'read',
    touches: 'monghoul'
  },
  clear_operation_logs: {
    v2: ['activity_clear'],
    category: 'logs',
    risk: 'destructive',
    touches: 'monghoul'
  },
  get_log_response_storage_config: {
    v2: ['activity_capture_get'],
    category: 'logs',
    risk: 'read',
    touches: 'monghoul'
  },
  set_log_response_storage_config: {
    v2: ['activity_capture_set'],
    category: 'logs',
    risk: 'write',
    touches: 'monghoul'
  },
  list_running_tasks: {
    v2: ['operation_list'],
    category: 'tasks',
    risk: 'read',
    touches: 'database'
  },
  cancel_task: {
    v2: ['operation_cancel'],
    category: 'tasks',
    risk: 'destructive',
    touches: 'database'
  },
  get_task_progress: {
    v2: ['operation_list'],
    category: 'tasks',
    risk: 'read',
    touches: 'database'
  },
  clone_collection: {
    v2: ['mongodb_collection_copy'],
    category: 'clone-data',
    risk: 'destructive',
    touches: 'database'
  },
  clone_database: {
    v2: ['mongodb_database_copy'],
    category: 'clone-data',
    risk: 'destructive',
    touches: 'database'
  },
  list_themes: { v2: ['theme_list'], category: 'themes', risk: 'read', touches: 'monghoul' },
  set_active_theme: {
    v2: ['theme_activate'],
    category: 'themes',
    risk: 'write',
    touches: 'monghoul'
  },
  get_active_theme: { v2: ['theme_get'], category: 'themes', risk: 'read', touches: 'monghoul' },
  get_theme_schema: {
    v2: ['theme_schema_get'],
    category: 'themes',
    risk: 'read',
    touches: 'monghoul'
  },
  create_theme: { v2: ['theme_create'], category: 'themes', risk: 'write', touches: 'monghoul' },
  update_theme: { v2: ['theme_update'], category: 'themes', risk: 'write', touches: 'monghoul' },
  delete_theme: {
    v2: ['theme_delete'],
    category: 'themes',
    risk: 'destructive',
    touches: 'monghoul'
  },
  navigate_to_collection: {
    v2: ['sidebar_reveal'],
    category: 'sidebar',
    risk: 'write',
    touches: 'monghoul'
  },
  navigate_to_database: {
    v2: ['sidebar_reveal'],
    category: 'sidebar',
    risk: 'write',
    touches: 'monghoul'
  },
  navigate_to_connection: {
    v2: ['sidebar_reveal'],
    category: 'sidebar',
    risk: 'write',
    touches: 'monghoul'
  },
  expand_in_sidebar: {
    v2: ['sidebar_set_expanded'],
    category: 'sidebar',
    risk: 'write',
    touches: 'monghoul'
  },
  collapse_in_sidebar: {
    v2: ['sidebar_set_expanded'],
    category: 'sidebar',
    risk: 'write',
    touches: 'monghoul'
  },
  toggle_sidebar: {
    v2: ['sidebar_set_visible'],
    category: 'sidebar',
    risk: 'write',
    touches: 'monghoul'
  },
  list_sidebar_tree: {
    v2: ['sidebar_tree_get'],
    category: 'sidebar',
    risk: 'read',
    touches: 'monghoul'
  },
  create_sidebar_folder: {
    v2: ['sidebar_folder_create'],
    category: 'sidebar',
    risk: 'write',
    touches: 'monghoul'
  },
  rename_sidebar_folder: {
    v2: ['sidebar_folder_rename'],
    category: 'sidebar',
    risk: 'write',
    touches: 'monghoul'
  },
  remove_sidebar_node: {
    v2: ['sidebar_node_remove'],
    category: 'sidebar',
    risk: 'destructive',
    touches: 'monghoul'
  },
  move_sidebar_node: {
    v2: ['sidebar_node_move'],
    category: 'sidebar',
    risk: 'write',
    touches: 'monghoul'
  },
  reorder_sidebar_nodes: {
    v2: ['sidebar_node_reorder'],
    category: 'sidebar',
    risk: 'write',
    touches: 'monghoul'
  },
  toggle_sidebar_folder_collapsed: {
    v2: ['sidebar_folder_set_collapsed'],
    category: 'sidebar',
    risk: 'write',
    touches: 'monghoul'
  },
  get_replica_set_status: {
    v2: ['mongodb_replica_status'],
    category: 'replica',
    risk: 'read',
    touches: 'database'
  }
};

/** v2 tool -> its v1 sources, in the v1 order. */
const SOURCES: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, string[]>();
  for (const [v1, tool] of Object.entries(V1_TOOLS)) {
    for (const v2 of tool.v2) map.set(v2, [...(map.get(v2) ?? []), v1]);
  }
  return map;
})();

const isV1 = (name: string): boolean => Object.hasOwn(V1_TOOLS, name);

/** The frozen `permissionTier` of 1.14.1: a read is never gated. */
function tierOf(tool: V1Tool): Tier | null {
  if (tool.risk === 'read') return null;
  if (tool.touches === 'database') return 'database';
  return tool.risk === 'destructive' ? 'appDelete' : 'workspace';
}

const asDecision = (value: unknown): Decision | undefined =>
  value === 'allow' || value === 'ask' ? value : undefined;

/** The stored tiers, in the current or the 1.10.0 shape, else the legacy review-mode switch. */
function tiersOf(policy: Record<string, unknown>, reviewMode: boolean): Record<Tier, Decision> {
  const workspace = asDecision(policy['workspace']);
  const appDelete = asDecision(policy['appDelete']);
  const database = asDecision(policy['database']);
  if (workspace && appDelete && database) return { workspace, appDelete, database };
  const write = asDecision(policy['write']);
  const destructive = asDecision(policy['destructive']);
  if (write && destructive) {
    return { workspace: write, appDelete: destructive, database: destructive };
  }
  const permanent: Decision = reviewMode ? 'ask' : 'allow';
  return { workspace: 'allow', appDelete: permanent, database: permanent };
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export interface StoredSwitches {
  /** `blocked_tools` as parsed JSON, or anything else a damaged row holds. */
  blockedTools: unknown;
  /** `tool_policy` as parsed JSON. */
  toolPolicy: unknown;
  reviewModeEnabled: boolean;
}

export interface RewrittenSwitches {
  blockedTools: string[];
  /** The policy to store, or `undefined` to leave the stored value as it is. */
  toolPolicy: Record<string, unknown> | undefined;
  toolsToReview: string[];
  counts: { blockedV1: number; marked: number; overrides: number };
}

/** The rewrite on parsed values. Pure, so the cases drive it directly. */
export function rewriteSwitches(stored: StoredSwitches): RewrittenSwitches {
  const listed = Array.isArray(stored.blockedTools)
    ? stored.blockedTools.filter((name): name is string => typeof name === 'string' && name !== '')
    : [];
  const blockedV1 = new Set(listed.filter(isV1));
  const blockedTools = listed.filter((name) => !isV1(name));
  const toolsToReview: string[] = [];
  for (const [v2, sources] of SOURCES) {
    const off = sources.filter((source) => blockedV1.has(source)).length;
    if (off === 0) continue;
    if (!blockedTools.includes(v2)) blockedTools.push(v2);
    if (off < sources.length) toolsToReview.push(v2);
  }

  const policy = asRecord(stored.toolPolicy);
  const overrides = asRecord(policy?.['toolOverrides']);
  let toolPolicy: Record<string, unknown> | undefined;
  let movedOverrides = 0;
  if (policy && overrides && Object.keys(overrides).some(isV1)) {
    const tiers = tiersOf(policy, stored.reviewModeEnabled);
    const next: Record<string, Decision> = {};
    for (const [name, value] of Object.entries(overrides)) {
      const decision = asDecision(value);
      if (!isV1(name) && decision) next[name] = decision;
    }
    for (const [v2, sources] of SOURCES) {
      const own = sources.map((source) => asDecision(overrides[source]));
      if (own.every((decision) => decision === undefined)) continue;
      movedOverrides += 1;
      if (own.every((decision) => decision === own[0])) {
        if (own[0]) next[v2] = own[0];
        continue;
      }
      const asks = sources.some((source, i) => {
        const tier = tierOf(V1_TOOLS[source] as V1Tool);
        const effective = own[i] ?? (tier === null ? 'allow' : tiers[tier]);
        return effective === 'ask';
      });
      if (asks) next[v2] = 'ask';
    }
    toolPolicy = { ...policy, toolOverrides: next };
  }

  return {
    blockedTools,
    toolPolicy,
    toolsToReview,
    counts: { blockedV1: blockedV1.size, marked: toolsToReview.length, overrides: movedOverrides }
  };
}

function parse(text: unknown): unknown {
  if (typeof text !== 'string') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

interface SettingsRow {
  id: number;
  blocked_tools: unknown;
  tool_policy: unknown;
  review_mode_enabled: unknown;
}

export const mcpToolsToReviewStage: MigrationStage = {
  // Stored in every user database (`migration_ledger.stage_id`). Never change it.
  id: 'm07-mcp-tools-to-review',
  rebuilds: () => [],
  drops: { columns: [], tables: [] },
  apply(sqlite: Database) {
    sqlite.exec('ALTER TABLE mcp_settings ADD COLUMN tools_to_review TEXT');
    const rows = sqlite
      .query('SELECT id, blocked_tools, tool_policy, review_mode_enabled FROM mcp_settings')
      .all() as SettingsRow[];
    const totals = { blockedV1: 0, marked: 0, overrides: 0 };
    for (const row of rows) {
      const result = rewriteSwitches({
        blockedTools: parse(row.blocked_tools),
        toolPolicy: parse(row.tool_policy),
        reviewModeEnabled: Number(row.review_mode_enabled) === 1
      });
      totals.blockedV1 += result.counts.blockedV1;
      totals.marked += result.counts.marked;
      totals.overrides += result.counts.overrides;
      if (result.counts.blockedV1 === 0 && result.toolPolicy === undefined) continue;
      sqlite
        .query(
          'UPDATE mcp_settings SET blocked_tools = ?, tools_to_review = ?, tool_policy = COALESCE(?, tool_policy) WHERE id = ?'
        )
        .run(
          JSON.stringify(result.blockedTools),
          JSON.stringify(result.toolsToReview),
          result.toolPolicy === undefined ? null : JSON.stringify(result.toolPolicy),
          row.id
        );
    }
    return { rows: rows.length, ...totals };
  }
};
