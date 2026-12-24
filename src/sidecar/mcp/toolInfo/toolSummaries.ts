/**
 * One line per tool, for the switchboard's opened groups. A tool that can raise an approval reuses
 * its presenter's title from `toolPresenters.ts`, so one tool never has two drifting descriptions.
 * The reads have no presenter, so their lines are below.
 *
 * Not the tool's own MCP description: that is prompt text for a model (it names other tools and
 * gives usage guidance), and reading it would mean building an MCP server inside a tRPC query,
 * pulling the SDK into the router's graph (`.wiki/decisions/boot-critical-path.md`).
 */

import { v2ToolsOf } from '@shared/mcp/mcpToolNames';
import { isToolName, type ToolName } from './toolNames';
import { presentTool, type ToolPresenterInput } from './toolPresenters';

/**
 * The reads. Written for someone deciding whether an assistant should have the group, so each
 * says what it can SEE — the whole question about a tool that changes nothing.
 */
const READ_SUMMARIES: Partial<Record<ToolName, string>> = {
  server_info: 'Read the API version and the tools you may use',
  profile_list: 'List your saved connections',
  resource_list: 'Refresh the list of databases or collections on a connection',
  resource_describe: 'Describe a connection, database or collection from the cached tree',
  result_get: 'Read the result of a query run',
  query_explain: 'Read the plan of a SQL statement; an analyze runs it as a read',
  workspace_get: 'See which tabs and panels are open',
  discover_tools: 'List the tool groups that exist',
  operation_get: 'Check the state of a request, or what you decided about it',
  mongodb_index_list: "Refresh a collection's index list",
  mongodb_schema_analyze: 'Sample a collection to work out its fields and types',
  mongodb_map_get: 'Read how the collections of a database reference each other',
  mongodb_map_scan: 'Sample every collection of a database to find its references',
  mongodb_map_join_path: 'Work out the $lookup stages that join two collections',
  mongodb_map_findings: "Read what a database's map found worth a look",
  postgresql_map_get: 'Read how the tables of a PostgreSQL database reference each other',
  postgresql_map_scan: "Check a PostgreSQL map's likely lines against their values",
  postgresql_map_join_path: 'Work out the SQL join between two tables',
  postgresql_map_findings: "Read what a PostgreSQL database's catalog shows worth a look",
  clickhouse_map_get: 'Read how the tables of a ClickHouse database likely join',
  clickhouse_map_scan: "Check a ClickHouse map's likely lines against their values",
  clickhouse_map_join_path: 'Work out the ClickHouse SQL join between two tables',
  clickhouse_map_findings: "Read what a ClickHouse database's catalog shows worth a look",
  sqlite_map_get: 'Read how the tables of a SQLite file join',
  sqlite_map_scan: "Check a SQLite map's likely lines against their values",
  sqlite_map_join_path: 'Work out the SQLite join between two tables',
  sqlite_map_findings: "Read what a SQLite file's catalog shows worth a look",
  mongodb_database_stats: "Measure a database's size on disk",
  mongodb_collection_stats: 'Measure a collection — size, document count, indexes',
  redis_scan_keys: 'Scan the keys of a Redis database',
  redis_read_key: 'Read a Redis key and a page of its value',
  tab_search: 'Search open and closed tabs by title or content',
  tab_get: 'Read a tab in full, including its code and result',
  window_list: 'List the tabs open in their own windows',
  pin_list: 'List the collections pinned to your sidebar',
  favorite_list: 'List your saved queries',
  activity_list: 'Read the history of queries that have run',
  activity_capture_get: 'Read how much query output is being stored',
  operation_list: 'List the operations in progress, such as imports and copies',
  theme_list: 'List the available colour themes',
  theme_get: 'See which theme is in use',
  theme_schema_get: 'Read the shape a theme has to have',
  sidebar_tree_get: 'Read how your sidebar is organised',
  mongodb_replica_status: 'Read replica-set members, health and which is primary'
};

/** The argument a merged v2 tool reads for the direction its v1 sources had in their names. */
const V1_ROW_ARGS: Readonly<Record<string, Record<string, unknown>>> = {
  unpin_collection: { pinned: false },
  collapse_in_sidebar: { expanded: false }
};

/**
 * A short description of what `toolName` does, or `null` for one nobody has written copy for.
 *
 * `null` rather than the raw name: a list showing `some_new_tool` beside twenty-five sentences
 * reads as a bug, and the drift test in `toolSummaries.unit.test.ts` is what stops it happening rather
 * than a fallback that papers over it.
 */
export function toolSummary(
  toolName: string,
  /**
   * A CALL's context, when there is one. Omitted by the switchboard, which describes a tool in
   * the abstract — *"Run a query"* — and passed by the audit trail, which describes one that
   * actually happened: *"Run a query on demo / shop"*. The same registry either way, so a row in
   * the feed and a row in the tool list can never disagree about what a tool does.
   */
  input?: ToolPresenterInput
): string | null {
  // An activity row of 1.x keeps its v1 name (the rows are not rewritten): it reads as
  // the v2 tool that carries it, with the direction a merge made an argument.
  if (!isToolName(toolName)) {
    const v2 = v2ToolsOf(toolName)?.at(-1);
    if (v2 === undefined) return null;
    const given = input ?? { args: {} };
    return toolSummary(v2, { ...given, args: { ...V1_ROW_ARGS[toolName], ...given.args } });
  }
  const presented = presentTool(toolName, input ?? { args: {} });
  return presented?.title ?? (isToolName(toolName) ? READ_SUMMARIES[toolName] : undefined) ?? null;
}

/** The read names, for the drift test. */
export function summarisedReadToolNames(): string[] {
  return Object.keys(READ_SUMMARIES);
}
