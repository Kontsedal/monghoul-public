---
title: Glossary
type: glossary
covers:
  - src/shared/tabTypes.ts @35526dfe2245
  - src/shared/operations.ts @f10afdddf907
  - src/shared/providers/providerTypes.ts @5285f40a337c
  - src/shared/providers/providerTab.ts @daa7dc24257f
  - src/shared/mcp/mcpCategories.ts @bbd3ab0c1c85
  - src/sidecar/platform/dialogGrants.ts @68f468098331
edges:
  - {type: related, target: overview.md}
last_verified: 2026-12-22
confidence: high
---

# Glossary

The words that Monghoul's code and wiki use in their own sense. Look a word up here when a page uses it
with no explanation. Each entry says what the thing is and links to the page that describes it.

## The parts of the app

| Term | Meaning |
|---|---|
| **Shell**, or **host** | The native Rust process that a user starts (`src-tauri/`). It opens the windows, shows the file dialogs and starts the sidecar. See [tauri-shell](modules/tauri-shell.md). |
| **Sidecar** | The Bun process that the shell starts (`src/sidecar/`). It talks to the databases, keeps the store and serves the renderer over HTTP. |
| **Renderer** | The React app in the window (`src/renderer/`). |
| **Handshake** | How the renderer learns the port and the token of the sidecar at each start. The sidecar prints them in a line of the type `SERVER_READY`. See [renderer-sidecar-handshake](flows/renderer-sidecar-handshake.md). |
| **Host secret** | A second secret, which only the shell holds. It opens the sidecar's `/host/` routes, and the renderer never gets it. |
| **Dialog grant** | A random token that stands for a file that the user picked in a native dialog. The renderer sends the grant and not the path. See [dialog-grant](flows/dialog-grant.md). |
| **Store** | The app's own SQLite file, `monghoul-v2.db`. It is not one of the user's databases. See [storage](modules/storage.md). |
| **Stage** (of a migration) | One step that changes the schema of an existing store. Stages run in order, once for each store, and a released one does not change. |
| **Ledger** | The table `migration_ledger`, which records the stages that ran. |
| **kv** | A table of the store with a key and a value, for small facts that need no table. |
| **Deep link** | A `monghoul://` URL. It brings the app to the front and does nothing else. |

## Connections and engines

| Term | Meaning |
|---|---|
| **Provider**, or **engine** | The kind of database that a connection names: `mongodb`, `postgresql`, `clickhouse`, `sqlite` or `redis`. See [providers](modules/providers.md). |
| **Connection**, or **profile** | One saved connection: a name, an address, credentials and settings. The window says connection, and the code of the provider layer says profile. See [providers-profiles](modules/providers-profiles.md). |
| **Adapter** | The code of one engine behind an interface that all engines share. |
| **Configuration revision** | A number on a profile that goes up with each saved edit of its configuration. A run or a save that names an old revision is refused. |
| **Generation** (of a profile) | The clients, pools and tunnels that belong to one revision of a profile. An edit that changes how to connect closes them. See [providers-generations](modules/providers-generations.md). |
| **Session password** | A password that is kept in memory until the app quits, because "Save password" is off. |
| **Envelope** (of a secret) | The encrypted form of a secret in the store. It starts with `$ENC$`. See [password-storage](modules/password-storage.md). |
| **Sweep** | The pass at each start that moves stored secrets to the current envelope. |
| **Write protection** | A setting of a connection that makes a destructive action ask first. See [write-protection](modules/write-protection.md). |
| **Catalog** | The cached list of what a server holds: databases, schemas, tables, collections, indexes. The sidebar and the palette read it. See [providers-catalog](modules/providers-catalog.md). |
| **Locator** | The full address of one object in a catalog, such as the database, the schema and the name of a table. |

## Windows, tabs and the sidebar

| Term | Meaning |
|---|---|
| **Workspace** | The windows, panels and tabs of the app, kept across restarts. See [workspace](modules/workspace.md). |
| **Panel** | A part of the main window that holds tabs. A user can split it. |
| **Detached window** | A window of its own that holds one tab. See [detached-windows](flows/detached-windows.md). |
| **Tab kind** | The stored type of a tab, from `TAB_TYPES` in `src/shared/tabTypes.ts`. The next table lists them. |
| **Surface** | What a tab shows: its controller, view and toolbar, registered by tab kind. |
| **SQL draft** | A tab with SQL text for PostgreSQL, ClickHouse or SQLite. Its kind is `provider-query`. |
| **Grid edit**, or **staged edit** | A change to a cell or a row that waits in the grid. Nothing reaches the database until the user applies the batch. See [postgresql-edits](modules/postgresql-edits.md) and [mongodb-staged-edits](modules/mongodb-staged-edits.md). |
| **Favorite** | A saved query or note in the sidebar. See [sidebar-favorites](modules/sidebar-favorites.md). |
| **Pin** | A shortcut in the sidebar to a collection, a table or a Redis key. |
| **Save lane** | The queue that writes the text of a tab to the store in order. See [tab-save-lanes](flows/tab-save-lanes.md). |

The tab kinds:

| Kind | What it shows |
|---|---|
| `query` | A MongoDB query and its result |
| `provider-query` | A SQL draft |
| `redis` | The Redis key browser or the Redis console |
| `markdown` | A note |
| `cluster-monitor` | The Cluster Monitor |
| `user-management` | MongoDB users and roles |
| `database-map` | The Database Map |
| `json-viewer` | JSON text. The app has no command that opens a new one, and a stored one still opens. |

## Runs and operations

| Term | Meaning |
|---|---|
| **Run** | One execution of a tab's code. Each run has an operation ID. |
| **Run coordinator** | `QueryRunCoordinator`, which registers a run, stops it and stores its result. See [query-run-coordinator](modules/query-run-coordinator.md). |
| **Supersede** | A newer run of a tab takes the place of an older one, which is stopped. |
| **Operation** | Work in the sidecar that is in progress, such as a run, an export or a connect. `OperationsModel` holds each one in memory. Its `kind` is an `OperationKind` in `src/shared/operations.ts`, and a `progress` of `null` means that no percentage is known. See [OperationsModel](entities/OperationsModel.md). |
| **Operation log** | The stored list of finished and running operations that the user can read. See [operation-logs](modules/operation-logs.md). |
| **Long task** | The function `longTask`, which a modal uses to start an operation, follow its progress and cancel it. It is not a kind of operation. |
| **Worker** | A thread with its own code. The sidecar runs a user's MongoDB script in one ([script-worker](modules/script-worker.md)) and data transfers in others ([workers](modules/workers.md)). The renderer has some of its own for heavy work. |
| **Kernel** | `runMongoKernel`, the code that runs one MongoDB script. See [MongoKernel](entities/MongoKernel.md). |
| **Outcome `unknown`** | A write was sent, and the app cannot say whether the server saved it. The app shows "Unknown outcome": see [what causes it and what to do](modules/query-run-coordinator.md#when-a-run-ends-as-unknown-outcome). |
| **Write review** | The dialog that shows a write before it runs. Its token works once. See [postgresql-writes-review](modules/postgresql-writes-review.md). |
| **Receipt** | The stored record of one SQL write and its outcome. It holds no statement text. |
| **Aggregation stage** | One step of a MongoDB pipeline, such as `$match`. The aggregation builder edits them. It has nothing to do with a migration stage or a staged edit. |
| **Result envelope** | The object that carries a stored result to an MCP client, with a version for the envelope and one for the payload. |

## The renderer's code

| Term | Meaning |
|---|---|
| **olas** | The state library `@kontsedal/olas-core`. It builds a tree of controllers for each window and caches queries. See [why-olas](decisions/why-olas.md). |
| **Controller** | A plain object that owns the state and the actions of one part of the window. It imports no React. |
| **View** | A React component that draws what it gets as props (`*.view.tsx`). |
| **Bridge** | The file that connects a controller to its view (`*.bridge.ts`). Two other things have the name: `src/renderer/platform/bridge.ts` finds the sidecar, and `ServiceBridge` gives React services to the controllers. |
| **Deps** | The object `ctx.deps`, which gives a controller its services. A test replaces them there. See [logic](modules/logic.md). |
| **Command port** | `ctx.deps.commands`, through which a controller reaches the commands of its window, such as Run. |
| **Modal** | A dialog in the window. A modal under another one is covered: its controller ends and is built again later. |

## AI access

| Term | Meaning |
|---|---|
| **MCP** | Model Context Protocol, through which an AI client calls the tools of a program. The sidecar runs an MCP server. See [mcp](modules/mcp.md). |
| **Scope** | The connections and databases that an assistant may see. See [mcp-scope](modules/mcp-scope.md). |
| **Tool policy** | Whether a kind of tool call runs at once or asks the user first. See [mcp-gate](modules/mcp-gate.md). |
| **Approval** | The user's answer to a call that must ask. See [mcp-approval](flows/mcp-approval.md). |
| **Lazy tools** | Tools that the server shows only after the client calls `enable_tools`, so its first list is short. See [mcp-tools](modules/mcp-tools.md). |

## Telemetry

| Term | Meaning |
|---|---|
| **Fingerprint** | A hash of the machine ID that the shell passes to the sidecar in `DEVICE_FINGERPRINT`. It can be absent. |
| **Device ID** | A random ID in `ui_state.device_id`. Telemetry uses it when there is no fingerprint. |
| **Bucket** | A coarse range, such as `<100ms`, sent in place of an exact number. See [telemetry](modules/telemetry.md). |
| **Session ID** | A random ID that is made at each start of the sidecar and groups the events of that session. |
