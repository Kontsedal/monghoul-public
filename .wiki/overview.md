---
title: Monghoul Codebase Overview
type: overview
covers:
  - src/sidecar/
  - src/renderer/
  - src/shared/
  - src-tauri/
edges:
  - {type: documented-in, target: ../AGENTS.md}
  - {type: documented-in, target: guides/client-architecture.md}
  - {type: related, target: decisions/architecture-stack.md}
last_verified: 2026-12-22
confidence: high
---

# Monghoul Codebase Overview

Monghoul is a free, open-source desktop client for MongoDB, PostgreSQL, ClickHouse, SQLite, and
Redis or Valkey, under the Apache-2.0 licence. This page shows how the code is put together: the parts,
how they talk, and which page describes each one. Read it first if you are new to the code. The app's
own words are in the [glossary](glossary.md).

## The parts

The app is three programs that run together, and one folder of code that two of them share.

| Part | Runs on | Path | What it does |
|---|---|---|---|
| Shell | Rust, with Tauri 2 | `src-tauri/` | Opens the windows, starts the sidecar, and does what a web page cannot: file dialogs, the keychain, updates. |
| Sidecar | Bun | `src/sidecar/` | Talks to the databases, keeps the app's own SQLite store, and runs the MCP server for AI clients. |
| Renderer | The webview of the system | `src/renderer/` | The user interface, in React 19. |
| Shared | Sidecar and renderer | `src/shared/` | Types and pure functions that both sides use. See [shared](modules/shared.md). |

A **sidecar** is a helper process that Tauri starts beside the app. Here it holds all the work with the
databases, so the window never opens a database connection.

## How the parts talk

- **The renderer calls the sidecar** with tRPC over HTTP on `127.0.0.1`. tRPC gives both sides one set
  of types. The one client is `src/renderer/platform/client.ts`. See
  [trpc-over-http-not-tauri-ipc](decisions/trpc-over-http-not-tauri-ipc.md).
- **The sidecar tells the renderer** about changes through one event stream. See
  [event-bus-atomic-events](decisions/event-bus-atomic-events.md).
- **The shell starts the sidecar** and reads its stdout. The sidecar prints its port and a token there,
  and the shell passes them to the window. See
  [renderer-sidecar-handshake](flows/renderer-sidecar-handshake.md).
- **The renderer calls the shell** for windows, file dialogs and updates. A picked file reaches the
  sidecar as a grant, not as a path. See [dialog-grant](flows/dialog-grant.md).
- **The sidecar calls the databases** through one adapter for each engine. Some connections go through an
  SSH tunnel. See [providers](modules/providers.md).
- **An AI client calls the sidecar** through the MCP server, on a port of its own. It uses the same
  services as the window. See [mcp](modules/mcp.md).

## One owner for each fact

Each kind of fact has one place in the code that owns it. A second path to the same fact is a defect.

- **The runtime.** `createProviderRuntime` in `src/sidecar/providers/providerRuntime.ts` builds the
  clients, the tunnels, the pools and the services once. tRPC and MCP share them.
- **A connection profile.** `ProviderProfilesService` creates, edits and deletes it. A few named writers
  change one column with no edit, such as the Atlas credentials and the tree filter. See
  [providers-profiles](modules/providers-profiles.md).
- **The catalog**, the cached list of databases, tables and collections. `ProviderCatalogService`
  refreshes it, and each engine has one writer of its cache. See
  [providers-catalog](modules/providers-catalog.md).
- **A query run.** `QueryRunCoordinator` registers it, checks it and records its result. Previews,
  Explain, writes from the grid and exports have their own path. See
  [query-run-coordinator](modules/query-run-coordinator.md) and
  [query-execution](flows/query-execution.md).
- **The engines.** `providerRegistry.ts` registers them in code. Saved data does not register one.
- **The workspace**: windows, panels and tabs. One lock puts its structural writes in order. See
  [workspace](modules/workspace.md).
- **The store.** Only the stages in `migrationStages.ts` change the schema of an existing store. See
  [storage](modules/storage.md).

## The shell (`src-tauri/`)

[tauri-shell](modules/tauri-shell.md) describes all of it. The build for the Mac App Store has
[a page of its own](modules/mac-app-store.md).

## The sidecar (`src/sidecar/`)

The folders are domains, not layers. A folder holds the router, the services, the model and the
repository of its domain. A **model** holds the rules, and a **repository** reads and writes the rows
of the store. The adapter of an engine is in `providers/<engine>/`. A feature stays in its domain, with
the engine in its file name. `src/sidecar/providers/README.md` names the folders that an engine uses.

| Folder | What it owns | Page |
|---|---|---|
| `connections/` | The saved MongoDB connections, and the `connectionTree` router | [connections](modules/connections.md) |
| `providers/` | What all engines share, and one adapter folder for each engine | [providers](modules/providers.md) |
| `query/` | The routes of the query tabs of each engine | [query](modules/query.md), [postgresql-runs](modules/postgresql-runs.md), [redis](modules/redis.md) |
| `schema/` | Schema Analysis of a SQL table, and Zod schemas that several routers share | [schema-analysis](flows/schema-analysis.md) |
| `workspace/` | Windows, panels, tabs, and each preference that is not a connection | [workspace](modules/workspace.md) |
| `sidebar/` | The sections of the sidebar, favorites, pinned collections, snippets | [sidebar](modules/sidebar.md) |
| `dataTransfer/` | Export, import, Generate Data, copy | [dataTransfer](modules/dataTransfer.md), [workers](modules/workers.md) |
| `databaseMap/` | The Database Map: the scan and the references between collections or tables | [database-map](modules/database-map.md) |
| `monitoring/` | The Cluster Monitor and the slow queries | [monitoring](modules/monitoring.md) |
| `operations/` | The list of running operations, and the operation log | [OperationsModel](entities/OperationsModel.md), [operation-logs](modules/operation-logs.md) |
| `mcp/` | The MCP server | [mcp](modules/mcp.md) |
| `telemetry/` | The usage events, with no personal data | [telemetry](modules/telemetry.md) |
| `themes/` | The themes that a user made | [theme](modules/theme.md) |
| `system/` | Host and support info, files, logs, release notes | [api-composition](modules/api-composition.md) |
| `platform/` | What every domain uses: the store, secrets, the logger, the HTTP server, the event bus | [main-utils](modules/main-utils.md), [storage](modules/storage.md), [password-storage](modules/password-storage.md) |

Three pages cut across the folders: [api-composition](modules/api-composition.md) lists the routers,
[services](modules/services.md) the services and [models](modules/models.md) the models.

The adapters have entry pages of their own: MongoDB has [query](modules/query.md) and
[mongo-utils](modules/mongo-utils.md), PostgreSQL has
[postgresql-connections](modules/postgresql-connections.md), and then there are
[clickhouse](modules/clickhouse.md), [sqlite](modules/sqlite.md) and [redis](modules/redis.md).

## The renderer (`src/renderer/`)

Each feature has a folder under `features/`. Its state is outside React, in a **controller**, a plain
TypeScript object. The library that builds controllers and caches the queries is olas
(`@kontsedal/olas-core`). A **view** (`*.view.tsx`) draws what it gets. A **bridge** (`*.bridge.ts`)
connects the two. A logic file imports no React, and
`tests/rules/renderer/clientBoundaries.client.test.ts` checks it.

[client-architecture](guides/client-architecture.md) is the rule book for this code. Read it before you
write a feature. [controller-view-pattern](decisions/controller-view-pattern.md) has the reasons.

| Folder | What it holds | Page |
|---|---|---|
| `features/` | One folder for each feature | [renderer-app](modules/renderer-app.md) |
| `platform/`, `data/` | The tRPC client, the services of a controller, the queries and the shared writes | [logic](modules/logic.md), [logic-writes](modules/logic-writes.md) |
| `workspace/` | Tabs, panels, the modal system, Run, and the client adapters of the engines | [logic](modules/logic.md), [run-action](flows/run-action.md) |
| `results/` | The result views and the grid that the engines share | [postgresql-runs-results](modules/postgresql-runs-results.md), [chart-view](modules/chart-view.md) |
| `primitives/`, `components/` | The design-system parts, and the larger components made of them | [renderer-primitives](modules/renderer-primitives.md), [renderer-shared-components](modules/renderer-shared-components.md) |
| `hooks/`, `contexts/` | What is still React state | [renderer-hooks-and-contexts](modules/renderer-hooks-and-contexts.md) |
| `editor/` | Monaco, the code editor | [editor](modules/editor.md) |
| `theme/` | Themes and CSS variables | [theme](modules/theme.md) |

## Flows that cross the parts

- [query-execution](flows/query-execution.md): a MongoDB script, from Run to the stored result.
- [connection-lifecycle](flows/connection-lifecycle.md): add, test, sync and open a connection.
- [operation-lifecycle](flows/operation-lifecycle.md): how long work reports progress and is cancelled.
- [mcp-tool-call](flows/mcp-tool-call.md): from an AI client to the code that answers it.

## Where to go next

- **You have a question**: [the router](index.md) leads to the page.
- **You want to change something**: [how-to](guides/how-to.md) has the steps for the common changes.
- **You have a file**: `bun run wiki:for -- <path>` prints the pages that describe it.
- **What the app does for a user**: [`FEATURES.md`](../FEATURES.md). The engines have
  [files of their own](decisions/features-split-by-engine.md).
- **The tests**: [testing](guides/testing.md).
