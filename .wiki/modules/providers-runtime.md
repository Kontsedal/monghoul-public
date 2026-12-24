---
title: The provider runtime, the registry and the SQL provider table
type: module
covers:
  - src/sidecar/providers/providerRuntime.ts @30e16586c78b
  - src/sidecar/providers/providerRuntimeTypes.ts @44de7a6fb76b
  - src/sidecar/providers/runtimeModels.ts @b43f55fe1f57
  - src/sidecar/providers/engineRuntime.ts @a22dd0213ee2
  - src/sidecar/providers/postgresql/postgresqlRuntime.ts @dabe4e213b64
  - src/sidecar/providers/clickhouse/clickhouseRuntime.ts @36e787e0a612
  - src/sidecar/providers/sqlite/sqliteRuntime.ts @b99884a182b8
  - src/sidecar/providers/redis/redisRuntime.ts @301f13303df0
  - src/sidecar/providers/providerRegistry.ts @1cb24240ea43
  - src/sidecar/providers/providerUnavailable.ts @0e9f7fe49b34
  - src/sidecar/providers/profile/profileIdentity.ts @c2e5f797d637
  - src/sidecar/providers/mongodb/client/featureEntry.ts @87b0eb00202a
  - src/sidecar/providers/mongodb/mongodbFeatures.ts @f8cfbf1049c0
  - src/sidecar/providers/sql/run/sqlProviders.ts @08c9798516c3
  - src/sidecar/providers/sql/run/sqlProviderTable.ts @5a2cf706efeb
  - src/sidecar/platform/storage/stages/connectionsIdentity.ts @b8af75c9ecd5
  - src/sidecar/connections/connectionsRepository.ts @dbeb829175e9
  - src/sidecar/providers/mongodb/catalog/adminWrite.ts @d422f46de99f
  - src/sidecar/trpc.ts @6753b7f70132
  - src/sidecar/mcp/access/mcpProviders.ts @a2801df780af
  - tests/helpers/app/sqlTable.ts @1c1bf698c002
  - src/renderer/workspace/providers/providerActions.ts @39090922a74a
  - src/renderer/workspace/providers/actionMenu.ts @76179c31f4e6
  - src/renderer/features/sidebar/menu/sidebar.actions.ts @91399da3364c
  - src/renderer/features/sidebar/menu/sidebar.menu.ts @124a7bdb0168
  - src/renderer/workspace/tabStrip/tabStrip.actions.ts @6a2e3a407cd4
edges:
  - {type: uses, target: storage.md}
  - {type: related, target: providers.md}
  - {type: related, target: connections.md}
  - {type: related, target: sidebar.md}
  - {type: related, target: mcp.md}
  - {type: related, target: query-run-coordinator.md}
  - {type: related, target: ../pitfalls/trpc-and-mcp-share-one-runtime.md}
  - {type: documented-in, target: ../guides/db-guide.md}
  - {type: tested-by, target: ../../src/sidecar/providers/__tests__/providerRuntime.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/__tests__/providerRuntimeDisposal.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/__tests__/engineRuntime.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/sqlite/__tests__/sqliteRuntime.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/__tests__/providerRegistry.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/client/__tests__/featureEntry.unit.test.ts}
  - {type: tested-by, target: ../../tests/rules/acquisitionAudit.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/__tests__/mongodbDriverImports.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/__tests__/sqlExecutorContract.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/mcp/tools/toolErrorContract.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/menu/__tests__/sidebar.actions.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The provider runtime, the registry and the SQL provider table

A **provider** is the kind of database that a saved connection names. This page covers the one
runtime that owns the live clients, and the registry of the providers a build ships. It also
covers the two identity columns of a `connections` row, the SQL provider table and the renderer's
action registry. The profile service is on [providers-profiles](providers-profiles.md), and the
catalog is on [providers-catalog](providers-catalog.md). Read it before you add an owner, an engine,
a feature or a menu action.

The trap: `ConnectionsRepository` decodes only MongoDB rows. Code that must see the rows of each
provider uses `count`, `nameExists`, `allIds`, `providerOf` or `summaries`.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/providerRuntime.ts` | `createProviderRuntime`: the shared owners, one runtime per engine, the provider tables and `dispose`. |
| `src/sidecar/providers/mongodb/mongodbRuntime.ts` | `createMongodbRuntime`: MongoDB's clients, services, features and executor. |
| `src/sidecar/providers/engineRuntime.ts` | `RegisteredEngine`, which every engine's runtime is; `EngineRuntime`, typed by an engine's descriptor; and `registerEngines`. |
| `src/sidecar/providers/<engine>/<engine>Runtime.ts` | Each engine's `create<Engine>Connections` and `create<Engine>Runtime`, for PostgreSQL, ClickHouse, SQLite and Redis. |
| `src/sidecar/providers/runtimeModels.ts` | `RuntimeModels`, the models the runtime reads. |
| `src/sidecar/providers/providerRegistry.ts` | The descriptors, `providerRegistry` and the feature checks. |
| `src/sidecar/providers/providerUnavailable.ts` | `ProviderUnavailableError`, `ProviderCapabilityError` and the other typed errors. |
| `src/sidecar/providers/mongodb/client/featureEntry.ts` | `featureProfile`: the first call of a MongoDB feature's entry. |
| `src/sidecar/providers/sql/run/` | `sqlProviders.ts` holds `SqlProviderAdapter` and `SqlRun`. `sqlProviderTable.ts` builds the runtime's table. |
| `src/sidecar/connections/connectionsRepository.ts` | The MongoDB row codec and its provider filter. |
| `src/sidecar/trpc.ts` | `surfaceProviderUnavailable` and `requireFeatureProfile`. |
| `src/renderer/workspace/providers/` | `providerActions.ts` and `actionMenu.ts`: the action registry and the menu rows. |

## One runtime for both transports

- `src/sidecar/app.ts` calls `createProviderRuntime(models, dependencies)` one time, in
  `startRuntime`. `getRouter` takes the result as `runtime`, and the MCP dependencies read the
  same object. `getRouter` builds no owner.
  So tRPC and MCP share one tunnel manager, one pool, one `QueryRunCoordinator`, one
  `ApprovalBroker` and one `features` map.
- `RuntimeDependencies` holds `authorizeRun`, the coordinator's check of an MCP run against AI
  Access. Its other fields, `sqlAdapters` and `commandAdapters`, are the extra adapters of a test.
- No module getter hands out an owner. Each caller takes the runtime, or one owner through its
  deps. A test builds its own runtime: `tests/helpers/testApp.ts` exposes it as `app.runtime`, and
  `app.cleanup()` disposes it.
- The runtime holds one owner of the connections of each engine: `connectionPool` for MongoDB,
  `postgresqlContexts`, `clickhouseContexts`, `sqliteContexts` and `redisConnections`.
- `createProviderRuntime` builds in this order: the tunnels and the attempt log, MongoDB's runtime,
  the broker and the coordinator, each other engine's connections, the profile service, then each
  other engine's runtime. MongoDB's runtime and the other connections come before the profile
  service, because it closes and gates them. The other runtimes come after it, because they read
  its targets.
- MongoDB's runtime is a `RegisteredEngine` and not an `EngineRuntime`: its transfers and its
  monitor are entries of `features`, which `requireFeature` types, not a SQL table transfer or a SQL
  monitor. The SSH tunnels, the broker and the coordinator stay in the composition, because every
  engine uses them.
- `registerEngines` registers an engine's executors only when the registry holds the engine. It
  builds an engine's `transfer` and `monitoring` parts only when the registry holds that feature.
  An `EngineRuntime` typed by its descriptor must have a part for each of the two features that
  the descriptor lists, and has none for a feature it does not list. A wrong pairing does not
  compile.
- The models exist before the runtime. So the runtime calls `workspaceModel.bindReviews`, and a
  tab close rejects the review that waits on the tab. A profile delete calls
  `approvalBroker.rejectForProfile`. See [flows/mcp-approval](../flows/mcp-approval.md).
- A tunnel listens on port 0 and reads the port the system assigns, so a taken port cannot fail
  it. The counter in `sshTunnelService.ts` only keeps the tunnel IDs distinct.

## Disposal

- `gracefulShutdown` calls `runtime.dispose()` one time, after it stops the timers.
- `dispose()` stops the broker's timers first. It then closes the MongoDB pool and the
  monitoring, catalog and admin clients, then the PostgreSQL sessions, leases and contexts, then
  the connections of ClickHouse, SQLite and Redis. The SSH tunnels and the OIDC sign-ins go last.
- Each engine runtime has its own `closeSteps`, and `registerEngines` puts them in the engines'
  order: MongoDB, PostgreSQL, ClickHouse, SQLite and Redis.
- The clients go before the tunnels, because the clients talk through the tunnels. The PostgreSQL
  sessions go before the leases, so an open transaction rolls back and does not commit.
- `dispose()` logs a failed step and runs the next. A second call returns the first call's promise.
- `ConnectionPool.closeAll` also closes each connect in flight. `MonitoringClientPool.closeAll`
  ends the generation of each open in flight, so that open publishes no client.

## The audits that hold the ownership

- `tests/rules/acquisitionAudit.unit.test.ts` reads transpiled code, so a comment cannot hide
  or fake a match. It holds the rules below.
- No module under `src/sidecar` holds a runtime owner or writes to `globalThis`. Only the
  composition layer builds an executor or an owner: `providerRuntime.ts` and each
  `<engine>/<engine>Runtime.ts`. Each owner is built in one file only. A fixture in each audit shows
  the rule refusing a build outside the layer and a second build inside it.
- Only the coordinator calls an executor's `execute`, and no executor reaches the coordinator.
- Only the pool, the client factory and the worker client build a `MongoClient`. Only the transfer
  worker helper and the script pool build a worker thread.
- Only the executor and the preview import the kernel. Only the compiler and the script
  worker compile or run user code.
- Only the PostgreSQL adapters import a PostgreSQL package, and the worker entry reaches neither.
- `mongodbDriverImports.unit.test.ts` holds that only `providers/mongodb/` and a named list of files
  import `mongodb` or `bson`, a type import too. The list names the data transfer, the Database
  Map and the provider catalog.
- `sqlExecutorContract.unit.test.ts` sends the same run calls to each SQL engine's executor and holds
  that each answers the same verdicts in its own engine's result.

## The two columns

- The stage `m01-connections-identity` adds two columns to `connections`. `provider_id` is `TEXT
  NOT NULL DEFAULT 'mongodb'` with no `CHECK`, so a row of a later version can name any provider.
- `config_revision` is `INTEGER NOT NULL DEFAULT 1`. The rule that raises it is on
  [providers-profiles](providers-profiles.md).
- Both are `ADD COLUMN` with a default, so the stage rewrites no row. IDs, names, URIs and secret
  envelopes keep their bytes.
- Before commit, `assertProfileIdentities` decodes each row. A row that does not decode as
  `mongodb` at revision 1 stops the stage, and the stage rolls back. The error holds counts only,
  because the user reads it.
- `decodeProfileIdentity` returns null for a provider that is not a non-empty string. It also
  returns null for a revision that is not a whole number of at least 1.
- A provider that this build does not register still decodes. The registry decides whether the
  app can read the row.
- An edit does not write `provider_id`: the `set` of `ConnectionsRepository.update` leaves it out.

## The registry

- `createProviderRegistry` takes descriptors: an ID, a display name and optional features. An ID
  must match `^[a-z][a-z0-9-]*$`. A bad ID and a repeated ID throw.
- The registry is static. Only code registers a provider, and saved data does not.
- `providerRegistry` is the app's registry: MongoDB, PostgreSQL, ClickHouse, SQLite and Redis, in
  every build ([no-release-switches](../decisions/no-release-switches.md)). `choices()` answers the
  registered IDs and names in that order.

| Provider | Features |
|---|---|
| `MONGODB_PROVIDER` | `catalog`, `schema`, `stats`, `collectionAdmin`, `preview`, `generated`, `stream`, `monitoring`, `users`, `atlas`, `databaseMap`, `transfer` |
| `POSTGRESQL_PROVIDER`, `CLICKHOUSE_PROVIDER` | `catalog`, `databaseMap`, `transfer`, `schema`, `monitoring` |
| `SQLITE_PROVIDER` | `catalog`, `databaseMap`, `transfer`, `schema` |
| `REDIS_PROVIDER` | `catalog`, `monitoring` |

- A provider that does not list a feature has no stub for it. The test registry in
  `src/sidecar/providers/__tests__/providerRegistry.unit.test.ts` adds a key-value provider with no feature.
- `requireProviderFeature` runs before any work. It throws `ProviderUnavailableError` for a
  provider the build does not register. It throws `ProviderCapabilityError`, with the code
  `CAPABILITY_UNAVAILABLE`, for a provider with no such feature.
- `requireFeature` does the same check and then returns the typed implementation from a map. It
  refuses a registered feature that the map lacks, and it logs the case.
- MCP reads `mcpFeaturesOf` in `src/sidecar/mcp/access/mcpProviders.ts`. MCP serves each registered feature
  of MongoDB, and `catalog` of each other engine. It also serves `databaseMap` of PostgreSQL,
  ClickHouse and SQLite. A feature with no tool stays out, because `server_info` would promise it.
- A registry a test builds can leave an engine out. Then `has(id)` is false, and a route of that
  engine answers `PROVIDER_UNAVAILABLE`.

## The entry of a MongoDB feature

- `featureProfile` reads the profile's provider first, with `providerOf`. It then looks the
  feature up with `requireFeature`, and only then reads the decoded profile. So it refuses a
  profile of another provider before any client, worker or tunnel work.
- The map holds MongoDB's implementations only. Another provider that lists a feature of the same
  name gets `ProviderCapabilityError` here and serves the feature through its own entry.
- A missing profile throws `ProfileNotFoundError`. `requireFeatureProfile` and `adminProfile` word
  it as `NOT_FOUND` for a route, and `toolFeature` words it for an MCP tool.
- An entry starts one operation and passes its context to the feature, which registers no row.
  `revisionOf` gives the operation its configuration revision, so an edit of the client stops it.
- `runAdminWrite` runs an admin write as one operation of kind `admin` with no Cancel, because a
  closed client does not stop a command that the server runs.
- A disconnect, a delete or an edit of the connection ends the app's wait. The route then answers
  `ADMIN_WRITE_STOPPED_TEXT`, which says that the server may still finish the change.
  A change of several commands that stopped part way answers `ADMIN_WRITE_PARTLY_APPLIED_TEXT`.
- `WorkerTargets`, the monitoring pool and the admin clients refuse a configuration that an edit
  ended, through `connectionPool.assertCurrent`.
- A SQL engine's `transfer`, `schema` and `monitoring` do not use this map. Their routes call
  `requireProviderFeature` and then read `runtime.sqlTableReaders`, `sqlTableWriters` or
  `sqlMonitoring`. The runtime builds a reader only for an engine the registry holds.

## The SQL provider table

- Each SQL engine is one `SqlProviderAdapter`: its request schema, its display name, and the
  parts it has. A part the engine or the build does not have is absent.
- `run` is a `SqlRun`: `plan`, `policyOf`, `reasons`, `profile` and `run`. An engine with no `run`
  answers "This build has no <engine>" to a Run.
- Three optional parts serve Explain, and SQLite has none of them:
  - `explainRefusal`, on the `SqlRun`, says why a planned Explain cannot run. ClickHouse refuses
    Analyze this way where the probe did not answer `supported`.
  - `explainSupport`, on the adapter, answers what the server takes, for the Explain menu.
    PostgreSQL's version comes from `PostgresqlServerVersions`, and ClickHouse's probe from
    `ClickhouseRunInsights`. Each engine's runtime builds its own.
  - `runProfile`, on the adapter, reads a finished run from ClickHouse's `system.query_log`.
- `planScript` and `runScript` run a script. An engine with neither answers
  `SCRIPT_NOT_AVAILABLE_TEXT`. `session` is a tab's open transaction, which PostgreSQL has.
- `actions.target` is pure. `actions.precheck` is a server check that runs when the action is
  offered and before it runs. `actions.designPrecheck` is the same check for a table dialog.
- `relations` gives a result's source tables from the OIDs the server sent, for PostgreSQL.
  `textSources` reads them from the text that ran, for ClickHouse and SQLite. `resultSources` asks
  `textSources` only while the result's `requestRevision` equals the tab's.
- `describeParameters` gives the types of a draft's query parameters. An engine with none answers
  the reason `engine`, because its text names each type.
- `createSqlProviderTable` builds `runtime.sqlProviders`: the adapter of PostgreSQL, ClickHouse
  and SQLite, each only when the registry holds the engine, then the extra adapters of a test.
  `createSqlProviders` throws for a second adapter of one provider.
- The tab routes, the approval claim, the SQL transfer routes and MCP's `query_execute` read this
  one table. So each caller dispatches the same way and tests no provider ID.
- `runtime.commandProviders` is the same kind of table for the command engines, such as Redis.

## How a reader filters by provider

`ConnectionsRepository` is the MongoDB provider's row codec and the owner of the profile rows. It
decodes a row only when the row's provider is `mongodb` and the registry registers `mongodb`. A
row of another provider stays stored, and the app does not delete it.

| Method | A row of another provider |
|---|---|
| `getAll`, `list` | Left out, with a `mongodb` row that has a NULL `uri`. |
| `getConfigById`, `update` | Throws `ProviderUnavailableError` and decodes or writes nothing. |
| `getAtlasConfig`, `setAtlasConfig`, `clearAtlasConfig`, `updateDisplay`, `delete`, `setHostKey` | Throws before the read or the write. |
| `summaries`, `profileForView` | Answered as `unsupported`, by its identity, with nothing decoded. |
| `count`, `allIds`, `nameExists`, `providerOf` | Read. These decode nothing. |

- A missing row passes the Atlas methods, and `update` throws `ProfileNotFoundError` for it.
- `count` counts the saved connections of every provider. A save reads it before the write, for
  the telemetry event's `is_first_ever`. A row that a later version wrote is still the user's row.
- `nameExists` is the duplicate-name check. `connections.name` is `UNIQUE`, so a hidden row must
  still block its name.
- `allIds` feeds the sidebar read through `sectionItemIds`. `SidebarTreeModel.project` leaves out
  the node of an ID it does not get, and the node holds the row's folder placement.
- A favorite carries a provider too, in `favorite_queries.provider_id`, and
  `favoriteQueries.assignConnection` accepts only a connection of that provider. See
  [sidebar](sidebar.md).

## How a caller sees `PROVIDER_UNAVAILABLE`

- `ProviderUnavailableError` carries `code`, `connectionId` and `providerId`. Its message names
  the code, and the reason selects the text.
- `unregistered` is the default reason. `no-uri` is a MongoDB row with no URI. `unknown-config` is
  a row whose saved configuration this build cannot read. `mongodb-only` is a registered
  provider's row on a MongoDB path, and `mongodbOnlyRefusal` chooses it from the registry.
- The middleware `surfaceProviderUnavailable` turns the error into a `TRPCError` with the code
  `PRECONDITION_FAILED` and the same message. It does the same for `ProviderCapabilityError` and
  for `TabUnavailableError`, which a write to a provider tab that this build cannot read throws.
- The middleware checks only the error's direct `cause`. It does not walk the cause chain, as
  `surfacePasswordRequired` does.
- An MCP tool answers the message as an `isError` reply. `toolErrorContract.integration.test.ts` calls each
  connection tool with the ID of such a row, and each answer must hold `PROVIDER_UNAVAILABLE`.

## The action registry

- `ActionDescriptor` names one menu action: an ID of the form `<owner>.<object>.<verb>`, a label,
  an `ActionIconToken`, a `featureId`, the target kinds, a `danger` flag and an `availability`
  rule. `createActionRegistry` throws for a duplicate ID.
- A keybinding `CommandId` that names an action is the action's ID, and an action keeps its
  feature ID. So no saved shortcut and no hidden feature needs a rename.
- `createActionMenu` gives `row`, `availability` and `dispatch`. A row takes its label, feature
  ID, danger flag and action ID from the descriptor.
- `availability` checks the target's kind, then that the target is live, then the rule. An action
  that is not available is a disabled row with its reason.
- `dispatch` checks again at the click and then calls the surface's handler. So a row does not run
  on a target that left while the menu was open.
- A row's click that runs nothing shows `<label> unavailable` with the reason through `toast`. A
  `dispatch` from a key says nothing, because the key reads its answer.
- The row option `checked` makes a setting row, which `toMenuSections` draws as a `menuitemcheckbox`. The menu side is on
  [renderer-shared-components](renderer-shared-components.md).
- Each surface keeps one handler for each action ID next to its descriptors. The registries are
  `SIDEBAR_ACTION_REGISTRY`, `TAB_ACTION_REGISTRY`, `DATABASE_MAP_ACTION_REGISTRY` and
  `USER_MANAGEMENT_ACTION_REGISTRY`. The result menus build their registries in their own factories.
- `isMenuTargetLive` (`sidebar.menuLiveness.ts`, exported again by `sidebar.menu.ts`) holds a tree target live while the tree's data holds
  it. It holds a pinned target while its pin exists, and a `favorite` target while the list holds it.
  A target of another engine is live by `isSqlLive`, and its rows come from that engine's
  `*MenuSections` function.
- In the tab strip, `query.execute` and `query.stop` take a `provider-query` tab too, and
  `query.explain` and `query.runScript` take only it.

## How to change the common things

- **Add an owner to the runtime.** Build it in its engine's runtime, with its close in the engine's
  `closeSteps`, and add what the routes read to the engine's services. A shared owner goes in
  `createProviderRuntime`. The audits fail when an owner is built outside the composition layer,
  `providerRuntime.ts` and each `<engine>/<engine>Runtime.ts`, or built twice.
- **Add an engine.** Add its descriptor to `providerRegistry` in `providerRegistry.ts`.
  Write `src/sidecar/providers/<engine>/<engine>Runtime.ts` with a `create<Engine>Connections` and a
  `create<Engine>Runtime` that returns an `EngineRuntime<typeof <ENGINE>_PROVIDER>`. In
  `createProviderRuntime`, add its connections, its runtime and its services. Add its row to the
  SQL or command table. The profile service's `createProfileResources` names each engine's close,
  so add one there too.
- **Add a feature.** Add the name to `ProviderFeature` and to the descriptor's `features`. For
  MongoDB, add its type to `MongoFeatures` and its implementation to `createMongoFeatures`. For
  MCP, add it to `MCP_FEATURES` only when a tool serves it.
- **Add a SQL engine to the table.** Write its adapter, add its parts to `SqlProviderTableParts`,
  and add it to `createSqlProviderTable` behind `registry.has`. A test passes `sqlAdapters` to
  `createTestApp`, or uses `withSqlTable` from `tests/helpers/app/sqlTable.ts` for deps built by hand.
- **Add a menu action.** Add the descriptor to the surface's registry and one handler for its ID
  next to it. Build the row with `menu.row(id, target)`.

## Related

- [providers](providers.md): the map of the provider pages
- [providers-profiles](providers-profiles.md): the profile service, revisions and delete
- [providers-catalog](providers-catalog.md): the catalog service, pins and the cache
- [postgresql-connections](postgresql-connections.md): PostgreSQL profiles and contexts
