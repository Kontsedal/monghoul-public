---
title: MCP access scope (the allowlist, the scope guard and what an assistant may not see)
type: module
covers:
  - src/shared/mcp/mcpScope.ts @7add169bc2cc
  - src/sidecar/mcp/access/mcpScopeSchema.ts @38735d2484e1
  - src/sidecar/mcp/access/mcpScopeGuard.ts @ffdfba2c3be0
  - src/sidecar/mcp/access/mcpTargetArgs.ts @f707656c3e24
  - src/sidecar/mcp/access/scopedPage.ts @6f33cdf1690d
  - src/sidecar/mcp/instructions.ts @539a4ff4d9fa
  - src/sidecar/mcp/tools/workspace/tabTools.ts @c4d7e400adf3
  - src/sidecar/mcp/tools/workspace/tabReadTools.ts @0a1f1b1ff4ea
  - src/sidecar/mcp/tools/workspace/sqlDrafts.ts @e3f08f3f81f0
  - src/sidecar/mcp/tools/query/parameterValues.ts @696b875309a7
  - src/sidecar/mcp/tools/connectionTools.ts @1a0e5852db79
  - src/sidecar/mcp/tools/workspace/favoriteTools.ts @b1486faa7926
  - src/sidecar/mcp/tools/workspace/windowTools.ts @e7e73b4491b8
  - src/sidecar/mcp/tools/workspace/taskTools.ts @1d8040e44c1e
  - src/sidecar/providers/sql/sqlNamedScope.ts @00271e72cbb1
  - src/sidecar/providers/clickhouse/statements/clickhouseScope.ts @2fb3f2b8c479
  - src/sidecar/providers/postgresql/contract/postgresqlScope.ts @6b51f989908d
  - src/sidecar/providers/assistant/serverWideScope.ts @114693c7bea4
  - src/sidecar/providers/run/operationResults.ts @1653f0c799a8
  - src/sidecar/providers/sql/run/sqlBoundValues.ts @004f3059dd9b
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxy.ts @2410bf474fb9
  - src/renderer/features/modals/system/mcpModal/mcpModal.controller.ts @9be76e6c224a
  - src/renderer/features/modals/system/mcpModal/mcpModal.scopeEditor.ts @44944209a874
  - src/renderer/features/modals/system/mcpModal/mcpModal.scope.ts @4cd27fe129df
edges:
  - {type: uses, target: mcp.md}
  - {type: related, target: mcp-gate.md}
  - {type: related, target: redis-ai-access.md}
  - {type: related, target: write-protection.md}
  - {type: related, target: clickhouse.md}
  - {type: related, target: ../flows/mcp-v2-catalog.md}
  - {type: tested-by, target: ../../src/shared/mcp/__tests__/mcpScopeEnforcement.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/tools/__tests__/logToolsScope.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/tools/query/__tests__/parameterValues.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/tools/query/__tests__/sqlQueryExecuteEngines.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/__tests__/mcpCopyDrift.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/mcp/__tests__/mcpScopeMalformed.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# MCP access scope

This page covers the allowlist that bounds what an assistant can reach: its shape and how it is
stored. It covers the scope guard that every tool call passes and the listings that hide what the
scope hides. It also covers the SQL statements that name another database, and the user's values an
assistant never reads. Read
it before you add a tool that names a target or lists rows.
Redis's scope rules are on [redis-ai-access](redis-ai-access.md).

The trap: the guard sees only the house argument names. A new tool that names its target with any
other argument is not gated, and its listing still shows rows the scope hides.

## Where the code is

| File | What it holds |
|---|---|
| `src/shared/mcp/mcpScope.ts` | `MCPScope`, the predicates, the picker's transitions, `normalizeMCPScope`. |
| `src/sidecar/mcp/access/mcpScopeSchema.ts` | The Zod shape of a scope: `mcpScopeInputSchema` for the write, `parseStoredMCPScope` for the read. |
| `src/sidecar/mcp/access/mcpScopeGuard.ts` | `createScopeGuard`: `rejectOutOfScope`, the `allows*` and `filter*` members, `targetOf`. |
| `src/sidecar/mcp/access/mcpTargetArgs.ts` | `TARGET_ARGS`, `OPERATION_ID_ARGS`, `toolArgsView`, `liftMCPTarget`. A leaf with no imports. |
| `src/sidecar/mcp/access/scopedPage.ts` | The pagination that fills a page from rows the scope keeps. |
| `src/sidecar/providers/sql/sqlNamedScope.ts` | `namedScopeRefusal`: the databases a SQL statement names. |
| `src/sidecar/providers/assistant/serverWideScope.ts` | `serverWideScopeRefusal`: a read that sees every database. |
| `src/sidecar/mcp/tools/query/parameterValues.ts` | `withoutParameterValues`: a saved parameter without its value. |

## The shape and the storage

- `mcp_settings.scope` holds `{ mode: 'all' | 'selected', connections: [{ connectionId,
  databases }] }`. `mode: 'all'` is the default, and each gate returns at once on it.
- `databases: null` means the whole connection, also a database synced later. A list means
  exactly those names.
- `mode: 'selected'` with no connections denies everything, so "restrict, then pick nothing"
  cannot read as "allow all".
- A write passes `mcpScopeInputSchema` in `mcp.updateSettings`, so one bad entry refuses the
  write. `normalizeMCPScope` then drops an entry that names no database, and a connection that is
  listed twice.
- A read goes through `parseStoredMCPScope`, with the same entry schema. A damaged entry is
  dropped, so its connection is out of scope: a `databases` that is not a list or `null` would
  otherwise read as every database. A damaged envelope, an unknown key included, or an absent
  scope reads as `denyAllMCPScope()`, because a damaged mode cannot be told from a chosen one.
  `src/shared/mcp/__tests__/mcpScopeMalformed.unit.test.ts` checks each shape gains no access. The
  `v1-baseline` stage stamps the old NULL rows.
- In the picker, a tick on a connection resets it to every database (`withConnectionInScope`). A
  tick on one database writes a list, and the untick of the last one drops the connection.
- The AI Access modal drops a listed name that a connection no longer has
  (`pruneScopeToKnownDatabases`). A dropped name would come back in scope when a database with that
  name is created. A connection with no synced databases is left alone. While the server runs the
  modal writes the pruned scope at once; in the setup it prunes what Start sends.
- With the server off the modal is a setup, and every choice goes into the controller's `draft`:
  the scope, the tool switches, the marked tools and the per-tool answers. Nothing is written
  until Start, which sends the draft with `enabled: true` as one `mcp.updateSettings`. The sidecar
  checks it all and stores it in one save before it starts the server. A failed Start keeps the
  draft and shows why, and closing the modal drops it.
- The setup opens on Only selected with nothing ticked when the stored scope is the fresh install's
  `{mode: 'all'}`, unless the controller saw the server running. The first tick builds on that shown
  scope (`setupScope`), not on the stored one: building on the stored `all` would save every
  connection. `tests/clientIntegration/mcpAndUserModals.client.integration.test.ts` runs the setup
  against a sidecar and calls a tool on an unticked connection.
- The "Limit access" picker lists each connection with its cached databases
  (`mcpModal.scope.ts`). PostgreSQL, ClickHouse and Redis read the SQL catalog cache, and a
  SQLite file has the one database `main`.

## When the scope applies

- The guard reads the scope per call from the one `MCPSettingsManager` that the tRPC router
  shares, so a change applies to a live session with no restart.
- A narrower scope rejects the pending approvals it no longer allows (`rejectOutsideScope` in
  `mcp.updateSettings`). Their authority is revoked, not held until the scope widens.
- An approved call checks the scope again when it runs, so a narrower scope stops a call that the
  user approved before the change.
- A scope that is restricted when the session starts adds `MCP_SCOPE_INSTRUCTIONS` to the prompt.
  It names no connection, because the prompt is fixed for the session and the allowlist is not.
- A denial reads "Out of MCP scope: ..." and names "Monghoul's AI Access settings, under Limit
  Access". `mcpCopyDrift.unit.test.ts` pins the words. The sidecar logs one `MCP call blocked` line.

## The scope guard

`invokeTool` calls `scope.rejectOutOfScope(toolArgsView(name, args))` after the block check and
before anything else. A new tool is gated when it registers, if it names its target this way:

- A pair of `TARGET_ARGS`: `connectionId` and `dbName`, `sourceConnectionId` and `sourceDbName`,
  `targetConnectionId` and `targetDbName`, `moveToConnectionId` and `moveToDbName`.
- `tabId`. The guard reads the tab's target through `workspaceModel.getTab`.
- `favoriteId`. The guard applies the `favorite_list` rule to the saved query.
- `operationId`. The guard reads the operation's target: a kept or stored result first, then a
  held review, then a running operation at connection level only. An ID that matches nothing
  passes, and the tool answers `OPERATION_UNKNOWN`.

`toolArgsView` lifts nested names to the house names. The `request.database` of `query_execute`
and `query_explain` becomes `dbName`, and their `request.text` becomes `code`. `favorite_remove`'s `id` becomes `favoriteId`.
`profile_delete`'s `favorites.moveTo` becomes `moveToConnectionId`. `profile_create`'s
`profile.name` becomes `name`. A `locator`'s database becomes `dbName`, and a SQLite locator's is
`main`.

- `profile_delete` that moves saved queries is refused when a moved query is one the scope hides,
  or would land on a database it does not allow. A hidden query would otherwise become visible.
- A query tab names `connectionId` and `dbName`. A SQL draft (`provider-query`) names its
  `request.database`. A Redis tab names its database index.
- A draft or a Redis tab that this build cannot read, or that names no database, names the empty
  connection. Therefore a restricted scope refuses it.

## Listings hide what the scope hides

A refusal alone teaches the assistant to ask for things it will be refused, so these tools also
leave the hidden rows out:

| Tool | What it leaves out |
|---|---|
| `profile_list`, `resource_list` | Hidden connections and databases. |
| `workspace_get` | Hidden tabs, their IDs in each panel's `tabIds` and `activeTabId`, and their detached windows. |
| `tab_search` | Hidden rows. Under a restriction also a query row of a newer version, a tab of an unknown kind, and a draft or Redis row that names no database. |
| `window_list` | A window whose tab is hidden (`allowsTab`). |
| `pin_list`, `operation_list`, `activity_list` | Rows on a hidden target (`filterRows`). |
| `favorite_list` | Hidden favorites, and a query favorite with no connection (`filterScopedFavorites`). |
| `sidebar_tree_get` | Item nodes on a hidden target, in each section by that section's own list rule. Folders stay. |

- `filterRows` keeps a row that has no connection. A deleted connection leaves its favorites with
  no connection, so under a restriction a query favorite with no connection is not listed. A
  markdown favorite keeps the plain rule.
- `tab_get` gives `latestOperationId` only when that operation's target is allowed. It hides a
  query tab's result when the result's `runTarget` is out of scope, because the tab may now name
  another connection.
- The listing models page in SQL, and the filter runs after, so a page could come back short.
  `scopedPage` fetches more pages until the `limit` is met. `tab_search` uses it under every scope.

## What a database scope is

- The connection scope is a hard boundary. Each connection has its own client, and no tool hands
  out another connection's client.
- The database scope bounds what the tools target, as [write-protection](write-protection.md)
  does. `query_execute` binds `db` to the allowed database, but a script reaches a sibling database
  with `db.getSiblingDB(name)`, and the scope is not asked again there. It is not MongoDB
  authorization.
- A view or a foreign table still reads what it names. The rule checks the names a statement
  names, not where the data comes from.

## SQL statements that name another database

`namedScopeRefusal` runs when an assistant's statement runs, and an approval runs it again on the
text the user edited. It applies only when the scope lists some of a connection's databases.

- A read that sees the queries of every database is refused first, in the words of
  `serverWideScopeRefusal`. PostgreSQL: `pg_stat_activity`, `pg_stat_get_activity`, the
  `pg_stat_get_backend_*` functions and the `pg_stat_statements` set. ClickHouse:
  `system.processes`, `system.query_log`, `system.query_thread_log`, `system.text_log`, and
  `SHOW PROCESSLIST`.
- A statement that names a database outside the list is refused. A table function is refused,
  because it can reach any database. A statement the scan cannot read is refused.
- `clickhouseNamedTargets` reads a database in a table's place: after `FROM`, `JOIN`, a `FROM`
  list's comma, `IN`, `TABLE` or `INTO`, at any depth. It also reads SHOW, DESCRIBE, EXISTS and
  CHECK statements, the DDL forms the classifier allows, and the first argument of `dictGet` or
  `joinGet`.
- A ClickHouse engine other than the local MergeTree family, Memory, Log, TinyLog, StripeLog,
  Null, Set, Join, Atomic and Ordinary counts as a table function. A Replicated or Shared engine
  with arguments counts too, because its Keeper path can name another table.
- A ClickHouse `{name:Identifier}` placeholder can name any database, so the scan gives null and
  the statement is refused.
- A PostgreSQL session reads its own database. A call of any function whose name starts with
  `dblink` is refused. `treeCallsDblink` reads the plan's parse tree, so a Unicode-escape name and
  any dollar tag count. A token scan is the second check.

## The user's values stay the user's

- `tab_get`, `workspace_get`, `tab_search`, `tab_clone` and `favorite_list` show each saved query
  parameter's name and type, and no value (`withoutParameterValues`).
- `result_get` and `operation_get` give `BOUND_ERROR_TEXT` in place of the error of a run that
  bound a value, because a server error can quote it (`assistantResult`). The result's
  `requestDigest` is empty too, because a short value can be found from the digest by trial.
- The SQL executors mark such a result with `markBoundValues`, also a refusal before the run. An
  assistant's own run is not marked, because the assistant sent the values.
- `workspace_update` that changes a draft's text clears its saved parameters (`sqlDrafts.ts`). A
  read such as `SELECT $1::text` written over the user's draft therefore returns no value of the
  user's.
- `tab_get` leaves out a draft's result, because it can hold 8 MiB. `result_get` reads it within
  the MCP budget.

## How to change the common things

- **Add a tool with a target.** Name the target with a `TARGET_ARGS` pair, `tabId` or
  `operationId`. For a nested target, lift it in `toolArgsView`.
- **Add a listing tool.** Filter its rows with `deps.scope.filterRows`, or page them through
  `scopedPage` when the source pages in SQL. Add a case to `mcpScopeEnforcement.unit.test.ts`.
- **Add a SQL engine's scope rule.** Give its adapter `namedTargets` and `serverWideRead`. The
  shared `namedScopeRefusal` calls both.
- **Rename the AI Access modal.** Change `WHERE_TO_CHANGE_IT` in `mcpScopeGuard.ts` and the
  retired name in `src/sidecar/mcp/__tests__/mcpCopyDrift.unit.test.ts`.

## Related

- [mcp](mcp.md): the map of the MCP pages
- [mcp-gate](mcp-gate.md): the order the wrapper checks a call in
- [redis-ai-access](redis-ai-access.md): Redis's database index, `INFO` and the masked console
- [write-protection](write-protection.md): the other targeting rule
- [clickhouse](clickhouse.md): the ClickHouse classifier
- [mcp-v2-catalog](../flows/mcp-v2-catalog.md): the operation IDs the guard reads
