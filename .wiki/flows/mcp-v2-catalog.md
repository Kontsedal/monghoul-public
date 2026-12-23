---
title: MCP tool contract (operation identity and answers)
type: flow
covers:
  - src/sidecar/mcp/tools/query/queryTools.ts @516dcb22fed7
  - src/sidecar/mcp/answers/operationAnswers.ts @6db99348699d
  - src/sidecar/mcp/tools/operationTools.ts @8da79ed21f8f
  - src/sidecar/mcp/tools/serverInfoTool.ts @1ae8a3995689
  - src/sidecar/mcp/access/mcpTargetArgs.ts @f707656c3e24
  - src/sidecar/mcp/access/mcpScopeGuard.ts @ffdfba2c3be0
  - src/shared/mcp/mcpToolNames.ts @c56fc5d94c86
  - src/sidecar/platform/storage/stages/mcpToolsToReview.ts @d53ad8163e51
  - src/sidecar/mcp/toolInfo/toolNames.ts @625b16da22e0
  - src/sidecar/mcp/access/mcpProviderGate.ts @02bc412f46de
  - src/sidecar/mcp/access/mcpProviders.ts @a2801df780af
edges:
  - {type: uses, target: ../modules/mcp.md}
  - {type: uses, target: ../modules/query-run-coordinator.md}
  - {type: related, target: mcp-approval.md}
  - {type: related, target: mcp-tool-call.md}
  - {type: related, target: ../pitfalls/a-result-reaches-the-renderer-only-through-storage.md}
  - {type: tested-by, target: ../../src/sidecar/mcp/__tests__/v2Catalog.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/platform/storage/__tests__/toolsToReviewStage.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/mcp/tools/dataTools.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# MCP v2 catalog contract (operation identity and answers)

The MCP server registers its tools under the v2 names (`TOOL_NAMES` in `src/sidecar/mcp/toolInfo/toolNames.ts`, one closed list). This page states the contract of the query tools, the operation tools and the tool names. The tool names and the groups are on [mcp-tools](../modules/mcp-tools.md), and the gates are on [mcp-gate](../modules/mcp-gate.md). The gated lifecycle is [flows/mcp-approval](mcp-approval.md). Read this page before you change a tool's name, its input or its answer.

## Every tool has a strict input

Every tool registers through `registerTool` with `z.strictObject` for its input. The SDK refuses an unknown, a disabled or a malformed call before the wrapper runs, so such a call has no handler run and no audit row. A retired v1 name is the exception: `transport.ts` answers it with the new name (`retiredToolGuidance`) and records the call.

Only `query_execute`, `result_get` and `server_info` have an output schema. The SDK refuses any successful answer that does not match one, and the gated answers have their own shapes. A union cannot be a schema, so a tool with several answer variants uses one object with a refinement.

The wrapper reads a flat view of the arguments, `toolArgsView` in `mcpTargetArgs.ts`. For `query_execute` it lifts `request.database` to `dbName`, `request.text` to `code`, `presentation.title` to `title` and `limits.resultLimit` to `resultLimit`. The scope guard, the write-protection guard, the audit summary and the subject then read the nested request by the names of the other tools. A call that names an object by its `locator` gets the database of the locator as `dbName` when the call names none.

## Operation identity

`server_info` returns `runtimeGeneration`. The client chooses the `operationId` of each `query_execute` call, and the ID starts with the generation: `<runtimeGeneration>.<1 to 64 of A-Z a-z 0-9 _ ->`. The tool checks the form with `queryRunCoordinator.checkClientId` before any work. The registry rules are in [modules/query-run-coordinator](../modules/query-run-coordinator.md).

- The same ID with the same request is a retry. It runs one time only. It answers with its own operation and opens no second tab.
- A held review under the ID with another `submittedDigest` answers `REQUEST_CONFLICT`.
- A gated tool that is not a query gets an ID from the server. Its pending answer names it.
- `tab_get` and `workspace_get` carry `latestOperationId` on each query tab. A client reads a run that the user started by taking that ID to `result_get`.

## query_execute

The input is `operationId`, `connectionId`, `request`, and the optional `limits`, `presentation` and `waitMs`.

- `request` is one native request. MongoDB sends `{version: 1, providerId: 'mongodb', kind: 'javascript', database, text}`. PostgreSQL, ClickHouse and SQLite send `kind: 'sql'` with `schema` and `parameters`. Redis sends `kind: 'command'` with `database` as the index text. The tool description holds the exact shape of each.
- `limits.resultLimit` caps the documents a cursor returns, or the rows of a SQL read. Redis takes no `resultLimit`.
- `presentation.mode` is `tab` or `headless`. With no mode, the saved `skipQueryTabs` switch decides. A query that needs review opens a tab in every case.
- `waitMs` is how long the call waits for the result. The default is 30000 ms (`DEFAULT_WAIT_MS`). The maximum is 55000 ms (`MAX_WAIT_MS`), the hold of the gate, which is under the call timeout of a client. The value 0 answers `accepted` at once.

The answer has a `state`:

| State | When | Fields that must be present |
|---|---|---|
| `completed` | the run settled within the wait | `operationId`, `outcome`, `result` |
| `accepted` | the run is still going, or `waitMs` was 0 | `operationId` |
| `review-required` | the user reviews the query in a tab | `operationId`, `approvalId`, `tabId`, `expiresAt` |
| `rejected` | the call or the review was refused | `error.code` and `error.message` |

`result` is the result envelope (`apiVersion`, `operationId`, `payloadAvailability`, `result`, `projection`). The `outcome` is `success`, `error`, `cancelled` or `unknown`. `unknown` is a write whose COMMIT went out with no reply. A `completed` answer whose `outcome` is `error` or `cancelled` is an error answer, so the audit trail records the call as failed.

A `rejected` answer carries one of these codes:

- `PROFILE_NOT_FOUND`, `PROVIDER_UNAVAILABLE`, `PROVIDER_MISMATCH`, `REQUEST_CONFLICT` or `OPERATION_EXPIRED`.
- `REVIEW_REJECTED`, `REVIEW_EXPIRED`, `REVIEW_QUEUE_FULL` or `OPERATION_UNKNOWN`.
- `RUN_REFUSED`, which means the run was refused before it started.
- `TOOL_BLOCKED`, `CATEGORY_BLOCKED` or `OUT_OF_SCOPE`, from the wrapper.
- `CAPABILITY_UNAVAILABLE` or `WRITE_DISABLED`, when the engine or the read-only profile does not allow the command.

A profile of a database type this build does not register answers `PROVIDER_UNAVAILABLE`.

The tool is `SELF_GATED` (`mcpToolCall.ts`). A gated query reserves the ID of the client, opens a review tab and holds, as [flows/mcp-approval](mcp-approval.md) describes. A query with no review runs in a tab or headless and waits up to `waitMs`. The run goes on after the wait, and its failure is its own outcome.

## operation_get and result_get

Both read an operation by its ID and do not read the tab it ran in. The scope guard checks the ID first, so knowing an ID gives no authority.

- `operation_get({operationId})` answers a `state`: `awaiting-review`, `running`, `completed`, `rejected`, `expired` or `unknown`. A `completed` answer has `payloadAvailability` and tells the client to call `result_get`. A `rejected` answer has `error.code`. A request that the app cancelled, not the user, says so in its message (`CANCELLED_BY_APP_TEXT`). For a gated tool that is not a query, it hands back the stored answer. With no `operationId`, it lists the requests that wait for the user and those decided recently. The scope filters the list, and the session does not, because the transport makes a new session ID on recovery.
- `result_get({operationId})` answers the result envelope of that operation, and not a later run of its tab. While the query runs or waits for review, it answers `state` `running` or `awaiting-review`, and the client polls again. `payloadAvailability` is `live`, `stored`, `suppressed` or `expired`. `projection.complete` is false when documents were left out to fit.
- The envelope in an answer is projected to `ANSWER_RESULT_BUDGET_BYTES`, which is `(MCP_RESULT_BUDGET_BYTES - 16 KiB) / 2`. The budget is 1 MiB. The answer carries the envelope twice, as text and as structured content, so the whole answer stays within 1 MiB.
- Neither tool records an audit row on success (`NO_AUDIT_ON_SUCCESS` in `mcpToolCall.ts`), because a held approval is polled many times. A failed call is recorded.

## The scope guard reads operation IDs

`OPERATION_ID_ARGS` (`mcpTargetArgs.ts`) names the argument that carries an operation ID. `rejectOutOfScope` resolves the ID to its target from one of these sources:

- the kept or stored result;
- the target of the run itself, from `operationResults.targetOf`. It names the database of a run of any provider;
- the held review;
- the running operation (connection level).

It refuses a target outside the scope. An ID that resolves to nothing passes the guard, and the tool answers `OPERATION_UNKNOWN`.

## server_info

`server_info` answers `apiVersion` (2), `runtimeGeneration`, `operationIdFormat`, `providers`, `tools` and `renamedTools`.

- Each provider lists its features and the request and result versions it takes. MongoDB, PostgreSQL, ClickHouse, SQLite and Redis take request and result version 1 (`NATIVE_PROVIDERS`). A registered provider outside that set lists no version.
- `mcpFeaturesOf` (`mcp/access/mcpProviders.ts`) answers the features MCP serves of each engine. MongoDB serves all its registered features. PostgreSQL, ClickHouse and SQLite serve `catalog` and `databaseMap`. Redis serves `catalog`. A feature with no tool behind it stays out, because `server_info` and `resource_describe` must not promise it.
- `tools` and `renamedTools` leave out every tool that `toolBlockOf` refuses, so a blocked tool is not named. Each tool has a name and a category. `renamedTools` maps each v1 name to the v2 tools that replace it, from `V1_TOOL_MAP` in `src/shared/mcp/mcpToolNames.ts`.

## Which tools serve which engine

`mcpProviderGate.ts` checks the provider of each connection a call names, after the scope guard and before the write-protection guard, the policy and the handler. No approval is raised and no client opens for a refused call.

- A connection of a provider this build does not register answers `PROVIDER_UNAVAILABLE`.
- `SERVES` is one table of the tools each SQL engine and Redis serve. A tool not in the table, called with a connection of that engine, answers `CAPABILITY_UNAVAILABLE`.
- The prefix of a tool (`postgresql_`, `clickhouse_`, `sqlite_`, `redis_`) names its engine. Such a tool refuses a MongoDB connection with `CAPABILITY_UNAVAILABLE`. A tool with no prefix is a MongoDB tool unless the table lists it for the engine.
- `resource_list` and `resource_describe` pass every connection, because they answer for their own provider.

| Engine | Tools in `SERVES` |
|---|---|
| PostgreSQL | `pin_list`, `pin_set`, `workspace_open`, `query_execute`, `query_explain`, `favorite_save`, the `postgresql_map_*` tools |
| ClickHouse | `workspace_open`, `query_execute`, `query_explain`, the `clickhouse_map_*` tools |
| SQLite | `workspace_open`, `query_execute`, `query_explain`, the `sqlite_map_*` tools |
| Redis | `redis_scan_keys`, `redis_read_key`, `query_execute` |

The browsing branches are in `tools/browsing/postgresqlBrowsing.ts`, `tools/browsing/clickhouseBrowsing.ts`, `tools/browsing/sqliteBrowsing.ts` and `tools/browsing/redisBrowsing.ts`. The draft tools are in `tools/workspace/sqlDrafts.ts`.

- `resource_list` lists one level through the catalog's `listChildren` with `refresh`, as the sidebar does, with 200 items a page and `pageToken` (`MCP_CATALOG_PAGE_SIZE`). PostgreSQL lists the databases (filtered by the scope), a database's schemas, or a schema's objects with `schema`. System schemas show only with `showSystem`. ClickHouse has no schema level, so it refuses `schema`, and `dbName` lists the objects of a database.
- `resource_describe` takes the `locator` of an item. A relation or a routine is described from the catalog of the server. A database or a schema answers its locator with no server read. A `dbName` that differs from the database of the locator is refused.
- `pin_list` lists SQL pins after MongoDB's, with `dbName` for the scope filter. `pin_set` pins by a locator through `ProviderPinsModel.pinPostgresql`.
- `workspace_open` opens a SQL draft with `origin: 'mcp'` and no run. `dbName` is its database and `code` its SQL. For PostgreSQL, `schema` is the search path. `workspace_update` saves the SQL of a draft by its `requestRevision` through `saveProviderRequest`, which tells every window. A stale revision answers `REQUEST_CONFLICT` with the current text. Each engine's adapter gives its `requestSchema`.
- A SQL write on the shared path follows PostgreSQL's rules. A read-only profile refuses a write before any review or request (`WRITE_DISABLED`). A destructive or protected write opens a review.
- The map tools of each SQL engine are the same handlers with a dialect of their own. A ClickHouse node is named by its table's bare name, and joins use backticks (`joinPathSql` with `clickhouseJoin` in `databaseMap/joinPath.ts`).

## The switch rewrite

A store that a 1.x version wrote names v1 tools in its switches. The stage `m07-mcp-tools-to-review`
(`mcpToolsToReview.ts`) adds `mcp_settings.tools_to_review`. It rewrites `blocked_tools` and the
tool overrides to the v2 names.

- A tool whose v1 sources were all off is off.
- A tool whose sources were mixed is off and marked in `tools_to_review`.
- An override stays only when every source had the same one. Otherwise it becomes `ask` when any source asked.
- The blocked categories keep their IDs, and a repeat of the stage changes nothing.

`normalizeToolSwitches` reads a v1 name that still reaches the stored lists the same way, so an older renderer cannot switch a tool on by writing back what it read. The detail is in [mcp-tools](../modules/mcp-tools.md#the-1x-names).

## Activity rows

An activity row that a 1.x version wrote keeps its v1 name. `toolSummary` reads it as its v2 tool.
