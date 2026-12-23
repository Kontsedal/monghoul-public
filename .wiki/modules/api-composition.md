---
title: API composition (src/sidecar/api.ts)
type: module
covers:
  - src/sidecar/routerDependencies.ts @d4c71eeb75dd
  - src/sidecar/query/queryRouters.ts @2ddaa48e7d71
  - src/sidecar/api.ts @597ad878d75c
  - src/sidecar/trpc.ts @6753b7f70132
  - src/sidecar/app.ts @ba9512107000
edges:
  - {type: related, target: ../decisions/router-factory-dependency-injection.md}
  - {type: uses, target: services.md}
  - {type: uses, target: models.md}
  - {type: uses, target: connections.md}
  - {type: uses, target: query.md}
  - {type: uses, target: workspace.md}
  - {type: uses, target: dataTransfer.md}
  - {type: uses, target: sidebar.md}
  - {type: uses, target: monitoring.md}
  - {type: related, target: providers.md}
  - {type: related, target: ../flows/dialog-grant.md}
last_verified: 2026-12-22
confidence: high
---

# API composition (`src/sidecar/api.ts`)

The renderer calls the sidecar through tRPC procedures, and `getRouter` is the one place that puts
all of them together. Read this page to find the file of a route, or before you add one. `getRouter`
takes `RouterDependencies`: the models, the telemetry service, the one `ProviderRuntime` and a few
readers, such as `readReleases` and `fetchImage`. It mounts each domain's routers in one
`AppRouter` and holds no business logic. `trpc.ts` holds the shared procedure and its middlewares.

The trap: every router gets its dependencies as arguments. A new dependency must pass from `app.ts`
through `getRouter` to the router factory, and MCP must read the same instance from the same
runtime. A second instance in one transport gives two owners of one state.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/api.ts` | `getRouter`, which spreads the groups, and `sharedOf`, which builds the reads they share once. `src/shared/appRouter.ts` exports `AppRouter`. |
| `src/sidecar/routerDependencies.ts` | `RouterDependencies` and `SharedDeps`. A group takes a `Pick` of the first. |
| `<domain>/<group>Routers.ts` | Each group beside its routers: `connections/connectionRouters.ts`, `query/queryRouters.ts` (`queryRouters` and `providerQueryRouters`, with the grid edits' apply), `dataTransfer/transferRouters.ts`, `sidebar/sidebarRouters.ts`, `workspace/workspaceRouters.ts` and `system/systemRouters.ts`. |
| `src/sidecar/trpc.ts` | `router`, `procedure`, the three middlewares, the error formatter, `requireConnection` and `requireFeatureProfile`. |
| `src/sidecar/app.ts` | `startApplication` builds the models, the provider runtime, the map providers and the router once. Shutdown calls `runtime.dispose()`. |
| `src/sidecar/providers/providerRuntime.ts` | `createProviderRuntime`: the services and pools that both transports share. |

## The routers, by domain

The file paths are under `src/sidecar/`.

| Domain page | Mount keys | File |
|---|---|---|
| [connections](connections.md) | `connectionTree` | `connections/connectionTree.ts`. It takes `features`, `providerOf`, `sqlOpenIds` (the open SQL and Redis profiles, which `getConnectionStatuses` lists as online), the `oidc` hooks and the schema and stats procedures of `connections/schemaStatsProcedures.ts`. |
| [providers](providers.md) | `providerApprovals` | `providers/assistant/providerApprovals.ts`: `approveAndExecute`, the atomic approval of an assistant's query review. See [flows/mcp-approval](../flows/mcp-approval.md). |
| [providers](providers.md) | `providerCatalog` | `providers/catalog/providerCatalog.ts`: the reads of the catalog cache and the pin routes. It takes one catalog and one cache for each SQL engine, and the Redis ones. A route that has no catalog for the profile answers `PROVIDER_UNAVAILABLE`. |
| [providers](providers.md) | `providerProfiles` | `providers/profile/providerProfiles.ts`: the profile writes, with `profileService`, `connectionService`, `operationsModel`, the SSH `tunnels` and the Connect hooks for SQL and Redis roots. |
| [redis](redis.md) | `redisTabs` · `redisInspector` · `redisBulk` | `query/redisTabs/redisTabs.ts` (the key browser and the console), `providers/redis/inspector/redisInspector.ts` (`read`, `checkParts` and `write`: a key's facts, a page of its value and an edit of it) and `query/redisTabs/redisBulkRouter.ts` (the bulk actions, `prepare` and `run`). `sharedOf` builds one `ProviderPinsModel` for each `getRouter` call and gives it to `providerCatalog` and `redisInspector`, so a key pin's mark has one source. |
| [query](query.md) | `providerActions` | `query/actions/providerActions.ts`: the write actions of a SQL tree row. Drop, Clear All Rows and Rename take a `prepare` review with a single-use token and an `execute` through the run coordinator. The table dialogs use `prepareDesign`, `executeDesign` and `stopDesign`. |
| [query](query.md) | `providerMutations` | `query/actions/providerMutations.ts`: the grid edits of a SQL draft (`editState`, `prepare`, `apply`, `applyBatch`, `discard`, `setPending`) for PostgreSQL, ClickHouse and SQLite. |
| [workspace](workspace.md) | `providerTabs` | `query/providerTabs/providerTabs.ts`: the SQL draft tab (`create`, `updateRequest`, `updateView`, `analyzeSql`). It spreads in the procedures of the sibling `providerTabs*.ts` files: the runs (`execute`, `executeScript`, `countRows`), the write reviews, the transaction session, Explain, the run profile and the sources of a result. |
| [database-map](database-map.md) | `databaseMap` | `databaseMap/databaseMapRouter.ts`. It takes `mapProviders`, one map provider for each SQL engine that is built. |
| [workspace](workspace.md) | `workspace` · `panel` · `window` · `uiState` | `workspace/workspace.ts`: four factories in one file. |
| [query](query.md) | `tab` | `query/mongodbTabs.ts` |
| [dataTransfer](dataTransfer.md) | `export` · `import` · `generate` | `dataTransfer/{export/exports,import/imports,generate/generate}.ts` |
| [dataTransfer](dataTransfer.md) | `sqlExport` · `sqlImport` · `sqlGenerate` | `dataTransfer/export/sqlTableExportRouter.ts`, `dataTransfer/import/sqlTableImportRouter.ts` and `dataTransfer/generate/sqlTableGenerateRouter.ts`: a SQL table or database to files, a file into a table, and Generate Data into a table. They take the runtime's table readers or writers and the review tokens of the drafts. |
| [dataTransfer](dataTransfer.md) | `redisExport` · `redisImport` | `dataTransfer/export/redisKeysExportRouter.ts` (a database's keys to a JSON lines file) and `dataTransfer/import/redisKeysImportRouter.ts` (`preview`, `prepare` and `start`). |
| [schema analysis](../flows/schema-analysis.md) | `sqlSchema` | `schema/sqlSchemaRouter.ts`: a SQL table's Schema Analysis, with the same readers. |
| [sidebar](sidebar.md) | `favoriteQueries` · `sidebarTree` · `snippets` | `sidebar/*.ts` |
| operations | `operations` · `operationLogs` | `operations/{operations,operationLogs}.ts`. See [entities/OperationsModel](../entities/OperationsModel.md). |
| [monitoring](monitoring.md) | `monitoring` | `monitoring/monitoring.ts`. It takes `features`, `providerOf` and the runtime's `sqlMonitoring`. |
| [user-management](user-management.md) | `users` · `atlas` | `providers/mongodb/users/users.ts` and `providers/mongodb/atlas/atlas.ts`. Both take `features` and `providerOf`. `usersService` and `atlasCredentialStore` are members of the `users` and `atlas` features. |
| [mcp](mcp.md) | `mcp` | `mcp/mcp.ts` |
| [theme](theme.md) | `themes` | `themes/themes.ts` |
| [telemetry](telemetry.md) | `telemetry` | `telemetry/telemetryRouter.ts` |
| none | `system` | `system/system.ts`: key-value storage, host and support info, release notes, remote images, the password storage choice, files and logs. The three file routes take a dialog grant, see [flows/dialog-grant](../flows/dialog-grant.md). `kvGet` and `kvSet` take only a key of `RENDERER_KV_KEYS`, which holds `lastSeenVersion`. The Database Map model owns the `databaseMap.hiddenFindings:*` keys and the startup sequence owns the `startup.*` keys, so the renderer routes refuse both. |

`schema/schemas.ts` is not a router. It is the Zod schema module that several routers import.

## `trpc.ts`

`procedure` is `t.procedure` with three middlewares, in this order: `surfacePasswordRequired`,
`surfaceProviderUnavailable` and `surfaceHostKey`. Every router builds on it.

**`surfacePasswordRequired`.** A connection saved with "Save password" off cannot open a client
until the user types the password. Any procedure that opens a client can hit this, for example the
tree expansion, the stats, schema analysis, user management and monitoring. The middleware walks up
to `MAX_CAUSE_DEPTH` (5) links of the `cause` chain, because the error arrives wrapped. It throws
`UNAUTHORIZED` with `PASSWORD_REQUIRED`. The renderer then shows the password prompt. A per-procedure
mapping would miss the next procedure that opens a client. `connect` keeps its own mapping, because
it also answers a rejected password. The middleware does nothing for that error.

**`surfaceProviderUnavailable`.** When the direct `cause` of a failure is a `ProviderUnavailableError`,
a `ProviderCapabilityError` or a `TabUnavailableError`, it throws `PRECONDITION_FAILED` with the
error's message, which names `PROVIDER_UNAVAILABLE`, `CAPABILITY_UNAVAILABLE` or `TAB_UNAVAILABLE`.
It does not walk the cause chain. A capability error is the error of a provider without a feature a
route needs. A tab error is the error of a write to a provider tab whose stored payload this build
cannot read. See [modules/providers](providers.md).

**`surfaceHostKey`.** It walks the cause chain, because the pool and the client factory wrap the
tunnel error. For a `HostKeyUntrustedError` or a `HostKeyChangedError` it throws
`PRECONDITION_FAILED` with that error's text and the error as the cause. See "SSH host keys" in
[modules/providers](providers.md).

**`errorFormatter`.** It logs every tRPC error with its code and path (`logProcedureError`). An
expected refusal logs at info as "tRPC refusal". That is a `CatalogTokenError` whose reason is
`revision`, `expired`, `superseded` or `snapshot`, which means the listing or the cache moved on.
Every other failure logs at error as "tRPC error". Then the formatter adds fields to `data`:

- `appCode`: the stable code that `providerErrorCode(cause)` returns for a provider-layer error. A
  caller can tell a stale save from a taken name, because both are `CONFLICT`.
- `hostKey`: the offered key and the recorded one, for a host-key error.
- `reason`: why a `StatementNotSupportedError` refused the statement.
- `passwordRefused`: the server's words, when a typed password was rejected.

A new error class with a stable code must go into the list in `providerErrorCode`, or the caller
gets no `appCode`.

**Helpers.** `requireConnection(connectionService, id)` throws `NOT_FOUND` with the id in the
message. `requireFeatureProfile(deps, id, name)` is the form for a route of a feature. It calls
`featureProfile` and words a missing profile as the same `NOT_FOUND`. The `monitoring`, `users`,
`atlas` and `databaseMap` routes use it.

## What is constructed where

`getRouter` builds no service. It takes `runtime: ProviderRuntime` and reads the services from it.
`sharedOf` reads what several groups use: `providerOf`, `sqlProfileOf`, `redisProfileOf` and `pinsModel`. The
grid edits of the three SQL engines take one `gridApplyOf` each, over the engine's run profile.
It takes `catalogModel` and no `connectionsModel`. The `import` and `generate` routers receive
`catalogModel` and call its `collectionWritten` after a write.

`app.ts` builds the runtime once in `startRuntime` with `createProviderRuntime(models, {authorizeRun})`.
The runtime holds:

- `sshTunnelManager`, and `clientFactory`, a `MongoClientFactory` built on it.
- `connectionPool`, `monitoringClientPool`, `atlasCredentialStore` and `usersService`.
- `profileService`, the one owner of profile writes. `getRouter` passes it to `providerProfiles` and
  to `connectionTree` as `sessionPasswords`. MCP reads the same instance.
- `approvalBroker`, the one broker of assistant approvals. `getRouter` passes it to the `mcp`,
  `providerApprovals`, `tab`, `export` and SQL and Redis routers that need it. MCP reads the same
  instance.
- `features: MongoFeatures`, the map of the features that the two transports share: `schema`,
  `stats`, `collectionAdmin`, `preview`, `generated`, `stream`, `monitoring`, `users`, `atlas`,
  `databaseMap` and `transfer`. `getRouter` passes it, with `providerOf`, to `connectionTree`,
  `tab`, `export`, `import`, `generate`, `monitoring`, `users`, `atlas` and `databaseMap`.
- The domain services: `ConnectionService`, `ProviderCatalogService` as `catalogService`,
  `SchemaService`, `StatsService`, `ExportService`, `ImportService`, `GenerateService` and
  `QueryResultExportService`.
- `QueryRunCoordinator`, which registers, checks and records each query run.
- The parts of the SQL, ClickHouse, SQLite and Redis providers: catalogs, pins, contexts,
  connections, table readers and writers, edit snapshots, `writeReviews` and `writeReceipts`.

The MCP dependencies read the same runtime, so both transports share these objects. See
[modules/providers](providers.md).

`startApplication` also creates the `DialogGrants` of the session (`dialogGrants`) before `getRouter`. It
passes the store to `getRouter` and to the host route. The routers that redeem a grant are `export`,
`import`, `sqlExport`, `sqlImport`, `redisExport`, `redisImport`, `connectionTree`, `system`,
`operationLogs` and `providerProfiles`. See [flows/dialog-grant](../flows/dialog-grant.md).

`getRouter` registers no cleanup and does not touch the pool. The pool gets its tunnel manager and
`operationsModel` when the runtime builds it. `app.ts` calls `runtime.dispose()` once at shutdown,
so calling `getRouter` again (the test harness does) builds nothing new.

## How to change the common things

- **Add an endpoint.** Follow "A tRPC procedure, end to end" in
  [how-to-sidecar](../guides/how-to-sidecar.md#a-trpc-procedure-end-to-end). It covers the sidecar
  and the renderer. A route that no renderer code calls fails
  `tests/integration/routers/routeCallers.integration.test.ts`.
- **Add a router.** Write `src/sidecar/<domain>/<name>.ts` that exports `create<Name>Router({...})`.
  Mount it in its domain's group, `<domain>/<group>Routers.ts`. A new dependency goes into
  `RouterDependencies` and into the group's `Pick`. Give the domain a wiki page if it has none.
- **Add a stable error code.** Add the error class to `providerErrorCode` in `src/sidecar/trpc.ts`.
  Add it to `surfaceProviderUnavailable` only when the answer must be `PRECONDITION_FAILED`.

## Related

- [decisions/router-factory-dependency-injection](../decisions/router-factory-dependency-injection.md): why this composition style exists.
- [modules/services](services.md) and [modules/models](models.md): the cross-cutting indexes.
- [modules/sidecar-bootstrap](sidecar-bootstrap.md): who calls `getRouter`, and when.
