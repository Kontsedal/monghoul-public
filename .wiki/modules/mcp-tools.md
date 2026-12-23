---
title: MCP tool catalog (the names, the groups, lazy exposure, the prompt and the 1.x names)
type: module
covers:
  - src/sidecar/mcp/toolInfo/toolNames.ts @625b16da22e0
  - src/sidecar/mcp/toolInfo/toolCategories.ts @4ea79a4a990c
  - src/shared/mcp/mcpCategories.ts @bbd3ab0c1c85
  - src/sidecar/mcp/tools/metaTools.ts @630b2604eeb6
  - src/sidecar/mcp/instructions.ts @539a4ff4d9fa
  - src/shared/mcp/mcpToolNames.ts @c56fc5d94c86
  - src/sidecar/platform/storage/stages/mcpToolsToReview.ts @d53ad8163e51
  - src/sidecar/mcp/access/mcpProviders.ts @a2801df780af
  - src/sidecar/mcp/answers/operationAnswers.ts @6db99348699d
  - src/sidecar/mcp/answers/toolAnswers.ts @b99a2c352604
  - src/sidecar/mcp/tools/operationTools.ts @8da79ed21f8f
  - src/sidecar/mcp/tools/query/explainTool.ts @d08960a52558
  - src/sidecar/mcp/answers/explainAnswer.ts @5219bb788150
  - src/sidecar/mcp/tools/query/queryRequest.ts @c4fb9c8c81ec
  - src/sidecar/mcp/tools/serverInfoTool.ts @1ae8a3995689
  - src/sidecar/mcp/tools/connectionTools.ts @1a0e5852db79
  - src/sidecar/mcp/tools/browsing/pinnedTools.ts @fb21dc6b4cc6
  - src/sidecar/mcp/tools/cloneDataTools.ts @bd6e64318033
  - src/sidecar/mcp/tools/workspace/chartTools.ts @5da04fa6a57d
  - src/sidecar/mcp/tools/databaseMapTools.ts @540f3430b5a5
  - src/sidecar/mcp/tools/databaseMapDialects.ts @2549da755302
  - src/sidecar/mcp/tools/workspace/tabTools.ts @c4d7e400adf3
  - src/sidecar/mcp/tools/workspace/tabReadTools.ts @0a1f1b1ff4ea
  - src/sidecar/mcp/tools/workspace/tabRequestTools.ts @a81889cfd2a9
  - src/sidecar/connections/databaseTransfer.ts @ee66b643831f
  - src/renderer/features/modals/system/mcpModal/mcpModal.controller.ts @9be76e6c224a
  - src/renderer/features/modals/system/mcpModal/mcpModal.toolPolicy.ts @85e7962188f7
edges:
  - {type: uses, target: mcp.md}
  - {type: related, target: mcp-gate.md}
  - {type: related, target: redis-ai-access.md}
  - {type: related, target: sqlite.md}
  - {type: related, target: ../flows/mcp-v2-catalog.md}
  - {type: related, target: ../flows/exact-result-types.md}
  - {type: related, target: ../guides/mcp-v2-migration.md}
  - {type: related, target: ../pitfalls/mcp-lazy-tools-not-callable-in-claude-code.md}
  - {type: tested-by, target: ../../src/sidecar/mcp/toolInfo/__tests__/toolCategories.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/access/__tests__/toolBlocks.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/__tests__/mcpServerLazyTools.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/mcp/__tests__/mcpToolNames.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/platform/storage/__tests__/toolsToReviewStage.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/__tests__/v2Catalog.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/__tests__/mcpCopyDrift.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/__tests__/queryExplain.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/answers/__tests__/explainAnswer.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/mcp/tools/queryExplain.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# MCP tool catalog

This page covers the tools an assistant sees: the closed list of names, the groups, lazy exposure
and the prompt the server gives at the session start. It also covers how the 1.x names map to the
2.0 names, and the rules of the tools that are not on another page. Read it before you add, rename
or change a tool. The operation identity and the answer states of `query_execute`, `operation_get`
and `result_get` are on [mcp-v2-catalog](../flows/mcp-v2-catalog.md).

The trap: the prompt is the only place an assistant reads how to use the app. A change to a tool,
a sandbox global or a control's name is not finished until `MCP_INSTRUCTIONS` says it, and the
tests cannot see a stale sentence there.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/mcp/toolInfo/toolNames.ts` | `TOOL_NAMES`, the type `ToolName` and `isToolName`. |
| `src/sidecar/mcp/toolInfo/toolCategories.ts` | `TOOL_CATEGORIES`, `CATEGORY_NOTES`, `deriveToolSummary`. |
| `src/shared/mcp/mcpCategories.ts` | `TOOL_CATEGORIES_LIST`, `ToolCategory`, `UNBLOCKABLE_CATEGORIES`. |
| `src/sidecar/mcp/tools/metaTools.ts` | `discover_tools`, `enable_tools`, `disable_tools`. |
| `src/sidecar/mcp/instructions.ts` | `MCP_INSTRUCTIONS`, `MCP_INSTRUCTIONS_EAGER`, `MCP_SCOPE_INSTRUCTIONS`, `shouldExposeAllTools`. |
| `src/shared/mcp/mcpToolNames.ts` | `V1_TOOL_MAP`, `toolFamily`, `currentToolName`, `normalizeToolSwitches`, `retiredToolGuidance`. |
| `src/sidecar/mcp/tools/` | One registrar a domain. Each tool module imports its types from `mcpToolContext.ts`. |

## The names

- `TOOL_NAMES` is the closed list of the tools the server registers. The maps beside it are
  `Record<ToolName, ...>`, so a tool that one map misses fails the typecheck.
- `toolBlocks.unit.test.ts` holds that the server registers exactly this list. A tool registered under
  another name stays enabled, and the server logs a warning.
- A name is `<object>_<verb>`. A MongoDB-only tool starts with `mongodb_`, and an engine's map
  tools start with its engine: `postgresql_map_*`, `clickhouse_map_*`, `sqlite_map_*`.
- Some tools do the work of two or more 1.x tools. A `dbName` makes `resource_list` list
  collections. A `tabId` makes `panel_split` move that tab. An `operationId` makes `operation_list`
  read one operation. `sidebar_reveal` reveals the deepest name given. `pin_set` and
  `sidebar_set_expanded` take a flag (`pinned`, `expanded`).

## The groups

`TOOL_CATEGORIES` puts each tool in one group. A group decides what a session loads, and it is a
different question from risk.

| Group | Tools |
|---|---|
| `essentials` (always on) | `server_info`, `profile_list`, `resource_list`, `resource_describe`, `query_execute`, `query_explain`, `operation_get`, `result_get`, `workspace_open`, `workspace_get`, `workspace_update`, `tab_activate`, `toast_show` |
| `meta` (always on) | `discover_tools`, `enable_tools`, `disable_tools` |
| `schema` | `mongodb_index_list`, `mongodb_schema_analyze`, `mongodb_database_stats`, `mongodb_collection_stats`, and the map tools of each of MongoDB, PostgreSQL, ClickHouse and SQLite |
| `redis` | `redis_scan_keys`, `redis_read_key`. See [redis-ai-access](redis-ai-access.md) |
| `tabs` | `tab_search`, `tab_restore`, `tab_open_markdown`, `tab_get`, `tab_set_split`, `tab_set_fullscreen`, `tab_close`, `tab_clone`, `tab_reorder` |
| `panels` | `panel_split`, `panel_move_tab`, `panel_remove`, `panel_resize` |
| `windows` | `window_list`, `window_detach`, `window_reattach`, `window_set_bounds` |
| `charts` | `chart_set` |
| `connections-admin` | `profile_create`, `profile_delete`, `profile_test` |
| `pinned` | `pin_set`, `pin_list` |
| `favorites` | `favorite_save`, `favorite_remove`, `favorite_list` |
| `logs` | `activity_list`, `activity_clear`, `activity_capture_get`, `activity_capture_set` |
| `tasks` | `operation_list`, `operation_cancel` |
| `clone-data` | `mongodb_collection_copy`, `mongodb_database_copy` |
| `themes` | `theme_create`, `theme_update`, `theme_delete`, `theme_activate`, `theme_list`, `theme_get`, `theme_schema_get` |
| `sidebar` | `sidebar_reveal`, `sidebar_set_expanded`, `sidebar_set_visible`, `sidebar_tree_get`, `sidebar_folder_create`, `sidebar_folder_rename`, `sidebar_node_remove`, `sidebar_node_move`, `sidebar_node_reorder`, `sidebar_folder_set_collapsed` |
| `replica` | `mongodb_replica_status` |

- The user cannot block `essentials` or `meta` (`UNBLOCKABLE_CATEGORIES`).
- The switchboard and `discover_tools` show every category, `redis` too.
- `mcp.listToolCategories` builds the switchboard's rows from `TOOL_CATEGORIES` and `TOOL_RISK` at
  call time, so a new tool joins its group's count with no change in the renderer.

## Lazy exposure

- The server registers each tool at the session start but enables only `essentials` and `meta`. The
  full schemas are most of the cost of a connection, and lazy exposure cuts most of it.
- `discover_tools` lists the hidden tools by group, with no schemas. It leaves out a blocked tool.
- `enable_tools` takes `categories` or `tools`, and `categories: ['*']` loads all. It refuses a
  blocked group or tool, also under `'*'`, and returns the group's tip from `CATEGORY_NOTES`.
- `disable_tools` hides groups or tools, and `{ allOptional: true }` goes back to the two groups.
- A tool that `enable_tools` loads becomes callable when the client reads `tools/list` again
  after `notifications/tools/list_changed`. The heartbeat on [mcp-transport](mcp-transport.md)
  keeps that stream open.
- `MONGHOUL_MCP_EXPOSE_ALL` (`1`, `true`, `yes` or `on`) is for a client that never opens an SSE
  stream. The session then enables each tool that is not blocked, the prompt is
  `MCP_INSTRUCTIONS_EAGER`, and `disable_tools` changes nothing. The default stays lazy.

## The prompt

- `MCP_INSTRUCTIONS` goes to each client at the session start. Its sections: Tool Loading, Core
  Concepts, Queries (the sandbox globals), Operations, Approvals, Rules, then PostgreSQL,
  ClickHouse, SQLite, SQL plans and Redis.
- The Queries section says that `fetch` is withdrawn from a query that runs with no review.
- The Operations section gives the `server_info` generation, the `operationId` form and the four
  `query_execute` states. The Approvals section gives the 15-second poll, the 10-minute expiry,
  that a rejection is not retried, and `operation_get()` with no argument as the way back.
- `MCP_SCOPE_INSTRUCTIONS` is added when the scope is restricted. See [mcp-scope](mcp-scope.md).
- A string an assistant reads can name a control ("ask the user to change X"). When a control is
  renamed, add the old name to `RETIRED_NAMES` in `src/sidecar/mcp/__tests__/mcpCopyDrift.unit.test.ts`.

## The 1.x names

- `V1_TOOL_MAP` lists the 2.0 tools that carry each 1.x name. `v2ToolsOf` and `v1SourcesOf` read
  it. `toolFamily(name)` lists each name a tool is recorded under, and `currentToolName` gives
  the 2.0 name of a recorded one.
- A call of a removed 1.x name gets `retiredToolGuidance`: the 2.0 tools to use and
  `MCP_MIGRATION_GUIDE_URL`. The AI Access modal has buttons that open the same guide.
- A storage stage (`mcpToolsToReview.ts`) moved the saved switches to the 2.0 names. It added
  `mcp_settings.tools_to_review` and kept a frozen copy of the map, because a landed stage may not
  change.
- A 2.0 tool whose 1.x sources were all off is off. A tool whose sources were mixed is off and
  marked in `tools_to_review`, so a merge does not turn on what the user turned off. The AI
  Access settings ask the user to decide on a marked tool.
- An override stays only when each source had the same one. Otherwise it becomes `ask` when any
  source asked. No override loosens, and the groups keep their IDs.
- `normalizeToolSwitches` applies the same rule to a 1.x name that still reaches the stored list.
  A marked tool is in `blockedTools` too, so `toolBlockOf` refuses it with no new branch.

## Rules of single tools

- **`profile_create`, `profile_delete`, `profile_test`** call `profileService`, so the name check
  runs in the same critical section as the tRPC routes.
- **`pin_set`** goes through `ProviderPinsModel`, as the sidebar's routes do, so a pin and its
  sidebar node commit together. `pin_set` takes a PostgreSQL `locator` too.
- **`mongodb_collection_copy`, `mongodb_database_copy`** call `startCollectionCopy` and
  `startDatabaseCopy`, the entries their tRPC routes call too. The database copy skips `system.*`
  collections, recreates a view as a view, and marks its targets written through `catalogModel`.
- **The map tools** come from one handler a tool over a `MapDialect`
  (`databaseMapTools.ts`, `databaseMapDialects.ts`).
  MongoDB's write `$lookup` stages. PostgreSQL's, ClickHouse's and SQLite's read the one map
  provider of their engine that the tRPC routes share, and write SQL joins. A declared foreign key
  takes no verdict.
- **`chart_set`** saves the config. Its `chartType` is `CHART_TYPE_IDS`, so it takes every kind of
  the chart view, and it takes the keys `stackMode`, `seriesTypes`, `bins`, `yCategoryField`,
  `heatmapMode` and `showTrendLine`. It checks each field it names against the field list of
  `profileResult`, the list the chart editor offers. When the result has more paths than the profile
  records (`pathsCapped`), it looks for a later path in the rows. It reads the tab with
  `getQueryTab`, so it works on a MongoDB query tab only. See [chart-view](chart-view.md).
- When a field the chart reads holds a Long beyond 2^53 or a Decimal128, `chart_set` adds
  `roundedChartNote` to its answer, as the chart view does. A `count` measures nothing, so it adds
  no note. See [exact-result-types](../flows/exact-result-types.md).
- **`tab_set_split`, `tab_set_fullscreen`, `workspace_update`** answer `TAB_UNAVAILABLE` for a tab
  that a newer version saved: "This tab was saved by a newer version of Monghoul and is not
  changed here." For a tab that is not a query tab they answer `Not a query tab`.
- **`workspace_update`** refuses a tab whose query is under review (`TAB_UNDER_REVIEW`). It takes
  an optional `expectedRevision`, and a stale one answers `REQUEST_CONFLICT` with the current code
  and writes nothing. It sends the new `codeRevision` with its `workspace:tab-updated` push.
- **`workspace_update` of a draft** edits the draft of each engine with a SQL adapter. Another
  engine's draft gets `CAPABILITY_UNAVAILABLE`, and nothing is written. A Redis console's rules
  are on [redis-ai-access](redis-ai-access.md).
- **A tool of another engine.** The 2.0 tools that serve MongoDB only answer
  `CAPABILITY_UNAVAILABLE` for another engine's connection (`mcpProviderGate.ts`). `mcpProviders.ts`
  lists the features MCP serves of each engine, so `server_info` and `resource_describe` promise
  only what a tool serves.

## query_explain

`query_explain` (`tools/query/explainTool.ts`) answers the plan of one PostgreSQL, ClickHouse or
SQLite statement as JSON. It takes `query_execute`'s request (`tools/query/queryRequest.ts`) and `mode`,
`options`, `raw`, `presentation` and `waitMs`.

- **One path.** The handler calls `executeSqlQuery` with an Explain request. So the plan check, the
  database allowlist, the review, the policy, the limits and the trail are `query_execute`'s. The
  engine's plan builds the prefix from its own list. `postgresqlExplainRequestFor` refuses an
  unknown option and gives a data change its estimate, and ClickHouse's probe refuses Analyze on a
  server that has none (`SqlRun.explainRefusal`).
- **An estimate asks nothing.** It runs no statement, so it is a read (`TOOL_RISK`). An analyze
  runs a read and asks when `query_execute` asks for a read: the policy of `query_execute`, never
  of `query_explain`. A protected connection does not ask, because a write is never analyzed.
- **The review runs the EXPLAIN text.** The review tab holds the prefixed text (`EXPLAIN (ANALYZE,
  FORMAT JSON) SELECT ...`), and the digest covers it. The claim runs that text as a typed EXPLAIN,
  so an approval never runs the bare statement. The same call again reads the plan of the approved
  run. See [the approved-query pitfall](../pitfalls/an-approved-mcp-query-runs-on-a-different-path.md).
- **The answer** (`explainAnswer.ts`) is `version: 1` with `engine`, `mode` (what ran), `options`,
  which is what the server was asked, `summary`, `nodes`, `nodeCount`, `findings`, `units` and
  `notes`. A field the plan does not give is left out. `nodes` holds at most 50 nodes by share (else
  cost share) and their ancestors, with `truncated`. The model and the findings are the plan view's
  own code in `src/shared/providers/plan/`.
- **Data, not instructions.** The notes are fixed sentences that name nothing of the plan, so a
  table or a comment cannot write text that reads as the app's.
- MongoDB answers `CAPABILITY_UNAVAILABLE` with the `.explain('executionStats')` way, in the
  handler. Redis's refusal is the provider gate's (`OTHER_WAY` in `mcpProviderGate.ts`).

## How to change the common things

- **Add a tool.**
  1. Add its name to `TOOL_NAMES` and run the typecheck: it lists each map that needs a row.
  2. Write a strict input schema and a registrar in `src/sidecar/mcp/tools/`. Name its target with
     the house names of [mcp-scope](mcp-scope.md). Give it a class and a side, as
     [mcp-gate](mcp-gate.md) says.
  3. Name the engines it serves. A tool that takes a connection answers `CAPABILITY_UNAVAILABLE` for
     each engine other than MongoDB until you add its name to that engine's set in `SERVES`
     (`src/sidecar/mcp/access/mcpProviderGate.ts`). The sets hold plain strings, so the typecheck does
     not report a missing name. When another tool does the same work on that engine, name it in
     `OTHER_WAY`.
  4. Raise the count of tools in the tests that hold it: `v2Catalog.unit.test.ts` and
     `mcpServerLazyTools.unit.test.ts` in `src/sidecar/mcp/__tests__/`. The second also holds the
     count without `essentials` and `meta`, twice.
  5. Say the tool in `FEATURES.md`, section 16, which names the count of tools too.
  6. Say in `MCP_INSTRUCTIONS` how an assistant uses it.
- **Add a group.** Add it to `TOOL_CATEGORIES_LIST` and give each of its tools the group in
  `TOOL_CATEGORIES`. Add a tip to `CATEGORY_NOTES` when the group needs one.
- **Change how an assistant uses a tool.** Edit `MCP_INSTRUCTIONS` in the same change.
- **Find why an assistant cannot see a tool.** It is not in `essentials` or `meta`, so the
  assistant calls `enable_tools` first. If it did and the tool is still not callable, the SSE
  stream closed. See the
  [lazy tools pitfall](../pitfalls/mcp-lazy-tools-not-callable-in-claude-code.md).

## Related

- [mcp](mcp.md): the map of the MCP pages
- [mcp-v2-catalog](../flows/mcp-v2-catalog.md): operation identity and the answer states
- [mcp-v2-migration](../guides/mcp-v2-migration.md): the 1.x to 2.0 guide
- [redis-ai-access](redis-ai-access.md): the Redis tools
- [sqlite](sqlite.md): SQLite's MCP rules
