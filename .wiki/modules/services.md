---
title: Domain services (colocated with their feature folder)
type: module
covers:
  - src/sidecar/providers/providerRuntime.ts @30e16586c78b
  - src/sidecar/providers/mongodb/catalog/connectionService.ts @841873a6ba94
  - src/sidecar/providers/mongodb/catalog/catalogReads.ts @cbec7905591f
  - src/sidecar/providers/catalog/providerCatalogService.ts @850ea6c9dc9e
  - src/sidecar/providers/mongodb/schema/schemaService.ts @d1680925702c
  - src/sidecar/providers/mongodb/schema/statsService.ts @0b6517b33c7e
  - src/sidecar/providers/mongodb/script/streamFeature.ts @9c7aa4b5c022
  - src/sidecar/providers/run/queryRunCoordinator.ts @2a0f7f04a0de
  - src/sidecar/dataTransfer/export/exportService.ts @1009d6d41a28
  - src/sidecar/dataTransfer/import/importService.ts @216e80bee50e
  - src/sidecar/dataTransfer/generate/generateService.ts @8c5bb5079850
  - src/sidecar/dataTransfer/transferFeature.ts @dde91700ce18
  - src/sidecar/dataTransfer/export/queryResultExportService.ts @002a0502cac0
  - src/sidecar/dataTransfer/export/exportWriters.ts @17cb25c9fc4a
  - src/sidecar/providers/mongodb/client/monitoringClientPool.ts @66404a7a046d
  - src/sidecar/platform/sshTunnelService.ts @d34390004c82
  - src/sidecar/platform/eventBus.ts @8390f660b0b7
edges:
  - {type: uses, target: models.md}
  - {type: uses, target: storage.md}
  - {type: uses, target: connections.md}
  - {type: uses, target: query.md}
  - {type: uses, target: dataTransfer.md}
  - {type: uses, target: monitoring.md}
  - {type: related, target: ../flows/query-execution.md}
  - {type: uses, target: providers.md}
  - {type: related, target: query-run-coordinator.md}
last_verified: 2026-12-23
confidence: high
---

# Domain services

This page is a cross-cutting index, not a domain page. There is no `services/` layer directory: each service lives in its domain folder, and the domain page holds its context. Read this page to answer "which service does X, and where is it?", then follow the link.

The trap: a service holds no global state and opens no client of its own where a pool or a runtime dependency exists. Take the dependency in the constructor, and let `createProviderRuntime` build the one instance.

| Domain | Page |
|---|---|
| `connections/` | [modules/connections](connections.md) |
| `query/` | [modules/query](query.md) |
| `dataTransfer/` | [modules/dataTransfer](dataTransfer.md) |
| `monitoring/` | [modules/monitoring](monitoring.md) |
| `platform/` (infra) | [modules/main-utils](main-utils.md) |

Routers delegate to services. Services orchestrate Mongo client lifecycles, sync state and operation tracking. `createProviderRuntime` in `providers/providerRuntime.ts` builds all of them once, the MongoDB ones through `providers/mongodb/mongodbRuntime.ts`, and tRPC and MCP both use that one set. The runtime also builds the one MONGODB-OIDC token store and gives it to the client factory and to `WorkerTargets`. See [modules/providers](providers.md).

Single-document CRUD is not a service.

## Where the code is

| Service | File | Role |
|---|---|---|
| `ConnectionService` | `providers/mongodb/catalog/connectionService.ts` | Reads a MongoDB profile and its cached catalog, and runs Test Connection. The adds, edits and deletes are `profileService`'s (`providers/profile/providerProfilesService.ts`) |
| `ProviderCatalogService` | `providers/catalog/providerCatalogService.ts` | Refreshes the database, collection and index lists from a live cluster into local SQLite. The reads are in `providers/mongodb/catalog/catalogReads.ts` |
| `SchemaService` | `providers/mongodb/schema/schemaService.ts` | Samples documents unpromoted, analyzes them (`schemaSampling.ts`) and commits through `MongoCatalogModel.schemaStore`, which applies the collection's rules (`DEFAULT_SCHEMA_RULES` in `src/shared/schemaCuration.ts`). It queues, budgets and backs off background runs. It takes the runtime's pool in `options.pool`. See [flows/schema-analysis](../flows/schema-analysis.md) |
| `StatsService` | `providers/mongodb/schema/statsService.ts` | Calculates database and collection sizes (`dataSize`, `storageSize`, `indexSize`) |
| `StreamFeature` | `providers/mongodb/script/streamFeature.ts` | The export stream: it runs a query tab's code with the limits bypassed and answers a handle with the documents and a close. A tab run is not here (see `QueryRunCoordinator`). The preview, the Explain and the generated writes are not here either (see `PreviewFeatures` in `providers/mongodb/script/previewFeature.ts`) |
| `QueryRunCoordinator` | `providers/run/queryRunCoordinator.ts` | The one owner of every query run's lifecycle, for `tab.execute` and the MCP `query_execute` tool. A provider executor does the native work, and `runMongoKernel` runs the code in a script worker against a pooled Mongo connection (see [script-worker](script-worker.md)). See [query-run-coordinator](query-run-coordinator.md) |
| `ExportService` | `dataTransfer/export/exportService.ts` | `exportToCollection`, the in-process copy into another collection. It takes two connected clients and a signal, opens no client and patches no stop function. `exportQueryStream` writes the documents of a `StreamFeature` handle to a file, under the outer operation that `export.exportQuery` owns |
| `ImportService` | `dataTransfer/import/importService.ts` | `importDatabase`, which runs `importFile` for each file. It takes a connected client and a signal, and opens no client |
| `GenerateService` | `dataTransfer/generate/generateService.ts` | `generatePreview`: builds the preview documents of data generation |
| `TransferFeature` | `dataTransfer/transferFeature.ts` | The collection export, import, generate and copy in a worker, and the database export, duplication and import. Each runs under the outer operation of the route that starts it. See [modules/dataTransfer](dataTransfer.md) and [modules/workers](workers.md) |
| `QueryResultExportService` | `dataTransfer/export/queryResultExportService.ts` | Exports a query result (in memory) to a file |
| `SSHTunnelService` | `platform/sshTunnelService.ts` | Opens and closes SSH tunnels for connections that need them. Each tunnel listens on a port the system assigns. The provider runtime owns the one instance |
| `MonitoringClientPool` | `providers/mongodb/client/monitoringClientPool.ts` | Long-lived Mongo client pool for ClusterMonitor tabs, tagged `appName: 'Monghoul Monitor'` and idle-swept after 2 minutes. It shares one open per profile and tags each client with the profile's configuration revision. `invalidate` closes the client and stops an open in flight. It takes `assertCurrent` and refuses a configuration that an edit ended before it serves or opens a client |
| `eventBus` | `platform/eventBus.ts` | In-process pub/sub for events that the renderer subscribes to over SSE |
| `exportWriters` | `dataTransfer/export/exportWriters.ts` | CSV, JSON and XLSX writer adapters that the export worker uses |

## Conventions

- Services take their model and client dependencies in the constructor and hold no global state.
- The collection transfers (`TransferFeature`) run under the outer operation of their route. The route registers the operation row, and the feature spawns the worker and reports progress to the row.
- The Mongo connection stays in the sidecar, and a script runs in a `vm` context inside a worker thread. The kernel under `QueryRunCoordinator` runs a tab query. `PreviewFeatures` runs a preview, an Explain and a generated write through the same kernel on the runtime's pool. `StreamFeature` runs the export stream with the limits bypassed. Each database call of a script goes to the sidecar as a message and runs on a persistent pooled Mongo connection. The run's signal goes into each Mongo call through `createDbProxy`, so a user cancel and a timeout stop the call.
- A query has one execution path.

## How to change the common things

- Find where the MongoDB call happens: trace from the router in the domain folder into its service.
- Follow long-task progress: read the export and import services, `OperationsModel` and `src/sidecar/operations/operations.ts`.
- Change schema analysis: `schemaSampling.ts` does the walk, `schemaStore.ts` holds what is written, and `src/shared/schemaCuration.ts` holds the value rules. See [flows/schema-analysis](../flows/schema-analysis.md).
- Add a service: build it once in `createProviderRuntime` and pass it to the routers and the MCP tools that need it.

## Related

- [modules/workers](workers.md): what the transfer feature delegates to for long-running work.
- [modules/models](models.md): the SQLite-backed state that services read and write.
- [modules/api-composition](api-composition.md): the routers that call the services.
- [flows/query-execution](../flows/query-execution.md): the pooled and abortable execution path.
