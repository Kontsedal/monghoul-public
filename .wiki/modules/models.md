---
title: Domain models (one class per feature folder)
type: module
covers:
  - src/sidecar/connections/connectionsModel.ts @5c561c8e1083
  - src/sidecar/providers/mongodb/catalog/mongoCatalogModel.ts @00b9c9180edd
  - src/sidecar/workspace/workspaceModel.ts @b1019e7a9ea0
  - src/sidecar/workspace/uiState/uiStateModel.ts @4b261a633be5
  - src/sidecar/operations/operationsModel.ts @3aee12b4bdb9
  - src/sidecar/operations/operationLogsModel.ts @f306da19be4c
  - src/sidecar/sidebar/sidebarTreeModel.ts @b7f5de46248e
  - src/sidecar/sidebar/pinnedCollectionsModel.ts @86ed61f1f82e
  - src/sidecar/sidebar/favoriteQueriesModel.ts @b48e4742c95d
  - src/sidecar/sidebar/snippetsModel.ts @dc11081f7d5c
  - src/sidecar/themes/themesModel.ts @fb51c19170a6
edges:
  - {type: uses, target: storage.md}
  - {type: uses, target: connections.md}
  - {type: uses, target: workspace.md}
  - {type: uses, target: sidebar.md}
  - {type: documented-in, target: ../guides/db-guide.md}
last_verified: 2026-12-22
confidence: high
---

# Domain models

A model is the class in the sidecar that owns the rules of one kind of stored data, such as
connections or tabs. This page is an index: it says which model owns what, and in which file it is.
The page of a domain has the context: [connections](connections.md), [workspace](workspace.md),
[sidebar](sidebar.md), [operations](../entities/OperationsModel.md).

The trap: most tables have one writer. Look for it here before you write to a table from another
model.

There is no `models/` layer dir: each model is a one-class file inside its domain folder, named after its export in camelCase (`connections/connectionsModel.ts` exports `ConnectionsModel`). One exception: `RedisTabModel` is in `workspace/tabs/redisTabWrites.ts`. Models are the typed, domain-aware layer over repositories. They expose business operations (`addQueryTab`, `cloneTab`, `restoreTab`) rather than raw row CRUD. Routers and services consume models; models consume repositories.

> Folders have no model of their own. They live in the sidebar tree, in `sidebarTreeModel.ts`.

## Inventory

| Model | File | Backed by | Notes |
|---|---|---|---|
| `ConnectionsModel` | `connections/connectionsModel.ts` | `ConnectionsRepository` | Connections with JSON-blob columns: `auth_config`, `filter_config`, `ssh_config`, `ssl_config`, `write_protection` |
| `MongoCatalogModel` | `providers/mongodb/catalog/mongoCatalogModel.ts` | `MongoCatalogRepository` | The MongoDB catalog cache (databases, collections, indexes and their listings) and the `SchemaStore`. The one writer of those tables |
| `WorkspaceModel` | `workspace/workspaceModel.ts` | `WorkspaceRepository` | Workspaces, panels, tabs. Tab type-specific fields live in `data` JSON column — see [guides/db-tab-fields](../guides/db-tab-fields.md) |
| `OperationsModel` | `operations/operationsModel.ts` | *(none — in-memory Map)* | In-memory long-task tracking: status, progress, cancel/fail/complete. Drives the progress-bar pattern. Not persisted to DB |
| `PinnedCollectionsModel` | `sidebar/pinnedCollectionsModel.ts` | `PinnedCollectionsRepository` | The MongoDB pins, read only. `ProviderPinsModel` is the one writer |
| `FavoriteQueriesModel` | `sidebar/favoriteQueriesModel.ts` | `FavoriteQueriesRepository` | Saved queries + saved markdown. `assignConnection` gives a query a connection |
| `SidebarTreeModel` | `sidebar/sidebarTreeModel.ts` | `SidebarTreeRepository` | Sidebar expand/collapse, ordering, tree-level state |
| `UIStateModel` | `workspace/uiState/uiStateModel.ts` | `UIStateRepository` | The singleton `ui_state` row — every non-connection preference: sidebar width/visibility, expanded tree items, collapsed sections, window bounds, active theme id, log retention/response settings, telemetry, auto-update, tips + dismissed tips, default result view, auto schema analysis + sample size, date display format, keybinding overrides, feature visibility, device id. Only a store migration and the secrets sweep write the table past it. It also reads and writes each connection's saved tree, navigation and Explain state and its tree visibility. `ThemesModel` and `OperationLogsModel` write their settings through it |
| `OperationLogsModel` | `operations/operationLogsModel.ts` | `OperationLogsRepository`, `UIStateModel` | The visible operation log, capped by the retention limit. `owner` is its `OperationLogsService`, the one writer of a log lifecycle (see [operation-logs](operation-logs.md)). It takes a `UIStateModel`. `setRetentionLimit` writes through `UIStateModel.setLogRetentionLimit`, then calls `OperationLogsRepository.cleanupOldEntries`. `setResponseStorageConfig` writes through `UIStateModel.setLogResponseStorage`. The repository only reads these settings |
| `ThemesModel` | `themes/themesModel.ts` | `ThemesRepository`, `UIStateModel` | User custom themes. It takes a `UIStateModel` and writes the active theme through `UIStateModel.setActiveThemeId`. `ThemesRepository.getActiveThemeId` still reads it |
| `ProviderPinsModel` | `providers/catalog/providerPinsModel.ts` | `PinnedCollectionsModel` and one pin repository for each other engine | The pins of every engine |
| `ProviderProfilesModel` | `providers/profile/providerProfilesModel.ts` | `ProviderProfilesRepository` | A profile write and its configuration revision |
| `ProviderWriteReceiptsModel` | `providers/writes/providerWriteReceiptsModel.ts` | `ProviderWriteReceiptsRepository` | The one writer of write receipts |
| `DatabaseMapModel` | `databaseMap/databaseMapModel.ts` | a key-value store | The Database Map: its scans, the map and each write to it, shared by tRPC and MCP |
| `MCPActivityModel` | `mcp/activity/mcpActivityModel.ts` | `MCPActivityRepository` | The log of assistant tool calls |
| `SnippetsModel` | `sidebar/snippetsModel.ts` | `SnippetsRepository` | Code snippets (custom + defaults from `src/shared/snippetDefaults.ts`) |

## Conventions

- One model = one business surface. Splitting a feature across multiple models is a smell. Push the cohesion into the model and let routers consume it.
- Models do not depend on tRPC or any router-specific types.
- Models can compose repositories (e.g. `WorkspaceModel` uses `WorkspaceRepository` + may touch the workspace/tab/panel sub-tables atomically).
- JSON blob packing/unpacking lives in the repository, not the model. The model sees only flat typed objects.

## How to navigate

- "Where is X persisted?" → find the model owning that surface, then trace into its repository for the actual rows/columns.

## Related

- [modules/storage](storage.md) — the repository + raw SQL layer below.
- [guides/db-tab-fields](../guides/db-tab-fields.md) — the places to change for a new field of a
  tab.
- [how-to-sidecar](../guides/how-to-sidecar.md#a-store-column): how to add a column or a table.
