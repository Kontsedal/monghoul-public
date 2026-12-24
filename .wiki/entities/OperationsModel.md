---
title: OperationsModel
type: entity
covers:
  - src/sidecar/operations/operationsModel.ts @3aee12b4bdb9
  - src/sidecar/providers/mongodb/catalog/adminWrite.ts @d422f46de99f
  - src/sidecar/operations/operations.ts @7894df818a95
  - src/sidecar/operations/withOperation.ts @0f8f3d87d4cc
  - src/sidecar/operations/outerOperation.ts @8338e53394a8
  - src/shared/operations.ts @f10afdddf907
edges:
  - {type: related, target: ../flows/operation-lifecycle.md}
  - {type: related, target: ../pitfalls/connection-pool-two-signal-tiers.md}
  - {type: uses, target: ../modules/storage.md}
  - {type: related, target: ../modules/logic.md}
last_verified: 2026-12-22
confidence: high
---

# `OperationsModel`

`OperationsModel` is the progress, cancellation and broadcast surface for every server-side operation. It is an in-memory `Map`, not a DB table. It holds one entry per in-flight operation, and the settled ones still inside their verdict window.

Every operation registers here: exports, imports, copies, query runs, previews, connection attempts,
connection tests, stats, catalog syncs and collection writes. A row with no total has `progress:
null`. Read this page before you register an operation or change how one ends. The trap:
`updateProgress(id, 100)` settles the row as completed.

## The record

`OperationInfo` (`src/shared/operations.ts`) is what leaves the sidecar. The renderer and the MCP tools both read it.

- `id`: the id `cancelTask` takes. The renderer mints it for the kinds that need it up front. Otherwise the server mints it (nanoid, or the deterministic `connect:<connectionId>`).
- `kind`: one of `OperationKind`: `export`, `import`, `generate`, `copy`, `schemaAnalysis`,
  `databaseMap`, `query`, `preview`, `explain`, `generatedWrite`, `connect`, `testConnection`,
  `stats`, `sync`, `admin`.
- `status`: `running`, `completed`, `failed`, `cancelled` or `unknown`.
- `progress`: `number | null`. `null` means indeterminate. It renders as a sweeping row bar with no percentage, not as 0%.
- `title` and `progressDescription`: a failure message lands in `progressDescription`.
- `createdAt`: an ISO string set at registration. The renderer measures its 500 ms display gate from it, so the server stamp is the one that counts.
- `connectionId?`: the connection of the operation. `testConnection` has none, because it runs against a form.
- `targetConnectionId?`: the connection a copy writes into, when it is not `connectionId`.
- `tabId?`: the tab of the operation. The tab strip reads it to show a Database Map tab as busy while its scan runs.
- `waitingForSlot?`: `true` while a running query waits for an admission slot of its connection. The provider draft phase reads it.
- `cancellable`: `false` hides the Cancel button.

`OperationRecord` is the registry's private extension of `OperationInfo`. It adds `onSuccess` and `onError` (`AtomicEvent[]`), `quiet`, `owner` and `transportGeneration`. `toInfo()` strips them, so they stay in the sidecar.

### Cancel rules

- `requestCancel(id)` handles a Cancel that a person or an assistant asked for: the footer, `operations.cancelTask` and MCP `operation_cancel`. It refuses a running row with `cancellable: false` and returns `{ stopped: false, notCancellable: true }`.
- `stop` still ends such a row. A disconnect, a delete and an edit of the connection use it.
- `setNotCancellable(id)` drops the Cancel of a running row, for work that passed a point a stop cannot undo, such as the source drop of a database rename.
- `stop` stops nothing for a `query` row whose Cancel is off, such as a SQL write whose COMMIT went out. It returns `false`, and the row ends as the outcome says.
- `setStopOnRequestOnly(id)` leaves a running row to a requested stop only. `stop` and `requestCancel` end it. The sweeps (`stopByTabId`, `stopByConnectionId`, `stopProfileWork`, `stopByTransportGeneration`) skip it. A ClickHouse write that went out uses it, because a KILL there leaves part of the write saved. A disconnect, a delete and the shutdown still reach such a write through the generation of its connection, which KILLs it on the server.

## `RegisterOptions`

`register(id, stopFn, options)` has no anonymous form: every registration describes itself.

| Option | Default | Effect |
|---|---|---|
| `determinate` | `false` | `progress: 0` (a filling bar with a percentage) against `progress: null` (a sweeping bar) |
| `cancellable` | `true` | whether the row offers Cancel |
| `quiet` | `false` | suppresses the automatic cancel and fail toasts. The events still fire. |

`RegisterOptions` also takes these options:

- `kind`, `title`, `connectionId`, `progressDescription` (default `Running…`), `onSuccess`, `onError` and `tabId`.
- `targetConnectionId`: the connection a copy writes to. `stopByConnectionId` and `register` read it.
- `configRevision`: the profile revision the operation read. See "Stops from outside".
- `owner` (a `RunOwner`): when present, it decides the transport generation. An MCP owner gives its generation. A user or a job gives none, whatever the ambient MCP call says. The registry keeps it on the record on the server only.
- `shared`: the operation serves every caller that joins it, as the connect attempt of the query pool does. No MCP transport generation owns it, so an MCP stop does not cancel a connect a user waits on. Only the run of the assistant stops, and stops waiting.

When `owner` and `shared` are both absent, the ambient generation from `unattendedTransportGeneration()` applies (`src/sidecar/mcp/activity/mcpActivityContext.ts`).

`quiet` exists because a request-path operation is awaited by a mutation that already reports its error. A toast on top of that reports the error twice. `withOperation` therefore defaults `quiet` to `true`, the opposite of `register`. The default of `register` is right for the fire-and-forget worker tasks, where the toast is the only report.

## It broadcasts its own lifecycle

Every producer goes through the model, so it emits these events itself. The SSE generator
`system.onTaskEvent` in `src/sidecar/system/system.ts` serves them.

| Event | From |
|---|---|
| `operation:started` | `register` |
| `operation:updated` | `updateProgress` (throttled to one per 200 ms per operation), `setNotCancellable`, `setWaitingForSlot` |
| `operation:settled` | `stop`, `complete`, `markAsFailed`, `markAsUnknown`, `updateProgress(100)` |
| `operation:removed` | the linger timer and `remove()` |

Keep the throttle (`UPDATE_THROTTLE_MS`). A worker posts progress per batch, thousands of times for
a large export, and the queue behind `system.onTaskEvent` is unbounded. Terminal transitions ride
`operation:settled` and the throttle does not apply to them.

An update the throttle holds back is not lost. One `operation:updated` at the end of the window carries the latest state. That broadcast is dropped when the operation settled or was replaced. Every payload except a removal carries the full `OperationInfo`, so the renderer's merge does not depend on event order.

## Public surface

- `register(id, stopFn, options)`: registers a running operation and emits `operation:started`.
- `setStopFn(id, stopFn)`: swaps in the real killer once the worker exists. It calls the new function at once if a cancel already landed in the spawn gap.
- `updateProgress(id, progress, description)`: settles the row as `completed` at 100 and fires `onSuccess`. It ignores updates to a cancelled, failed or unknown row. `progress` can be `null`: a row with no total keeps its sweeping bar and gets a new description.
- `complete(id)`: the route to the same end for an indeterminate row. A determinate row ends at 100. It does nothing unless the row is still running, so a `run` that resolves after its own cancel does no harm.
- `markAsFailed(id, message, { toast })`: the terminal failure. `toast: false` drops the failure toast of a row that is not `quiet`, and the callers that show the failure themselves use it. A cancelled row stays cancelled, because terminating a worker makes its promise reject, and the cancel of the user would otherwise come back as a "failed" toast. It leaves `progress` where the work stopped, so a failed export at 70% and a cancelled one at 70% both draw 70%.
- `markAsUnknown(id, message)`: a write went out with no answer. The row settles `unknown`, and unless `quiet` a `warning` toast names the run and adds "Check the database before you run it again." when the message does not say it. The footer draws it as Unknown outcome with the Operation Logs list's shape (`components/statusIcons.ts`).
- `setSettling(id)`: the run has its verdict, so `stop` refuses it from here. The query run coordinator calls it before it stores the result.
- `setOnSuccess(id, events)` replaces the success events before the final settle. `setOnError(id, events)` replaces the failure events, such as a toast that only the windows see.
- `stop(id, reason = 'user')`: runs the stop function, marks the row `cancelled` with the text of the `StopReason`, toasts unless `quiet`, emits `operation:settled` and schedules the removal. It returns `false` for an unknown id and for a settled one. A finished export lingers for its verdict, and it must not turn into "Cancelled by user".
- `setWaitingForSlot(id, waiting)`: a running row that waits for a slot carries `waitingForSlot` and the text "Waiting for a slot" (`WAITING_FOR_SLOT_TEXT`). The end of the wait brings the previous text back. The model keeps a progress text that comes during the wait. The update goes out at once, past the throttle, and a settled row has no mark.
- `getAll()`: every registered operation.
- `remove(id)` and `has(id)`: direct map operations. `remove` clears the pending trailing broadcast and emits `operation:removed`.
- `stopAll()`: graceful shutdown. It calls every stop function with `shutdown`, silently, and clears the map.

### Stop reasons

| `StopReason` | Row text |
|---|---|
| `user` | Cancelled by user |
| `superseded` | Replaced by a newer run (a newer run of the same tab) |
| `mcp-stopped` | Cancelled because AI access stopped |
| `profile-changed` | Cancelled because the connection settings changed |
| `protection-changed` | Cancelled because write protection changed |

The stop function receives the cause: a `StopReason`, or `shutdown` from `stopAll`. The run coordinator turns it into the reason of its `QueryCancelledError`.

### Stops from outside

- `stopByTabId(tabId)` stops every operation of a tab. The tab close path in `src/sidecar/workspace/tabs/tabLifecycle.ts` calls it.
- `stopByConnectionId(connectionId)` stops every running operation of a connection. That includes the ones with no tab, and the copies that write into it (`connectionId` or `targetConnectionId` matches). It returns how many it stopped. `stopSafely` logs a stop function that throws, and the loop goes on.
- `stopProfileWork(connectionId, reason, only?)` does the same, but it skips every operation of kind `connect`, because the pool cancels its own connect attempts by revision. A disconnect calls it with `'user'`, and an edit that changed the client calls it with `'profile-changed'`, both through `ProfileDeleteEffects`. With `only` (a set of kinds), it stops those kinds alone.
- A stricter write protection stops `USER_CODE_KINDS` with `'protection-changed'`. The kinds are `query`, `explain`, `preview` and `generatedWrite`. `raiseProtectionFloor(connectionId, revision)` records that protection. `register` stops at once an operation of those kinds whose `configRevision` is under the floor. A run that read the profile before the edit and registers after it then runs nothing. See [modules/providers](../modules/providers.md).
- `closeConnection(connectionId)` adds the connection to a set of deleted connections, then calls `stopByConnectionId`. After it, `register` stops at once an operation whose `connectionId` or `targetConnectionId` is in the set. `reopenConnection(connectionId)` removes the connection from the set when the delete fails. The cancelled operations stay cancelled. The profile delete reaches `closeConnection` through `src/sidecar/providers/profile/profileGates.ts`.
- `stopByTransportGeneration(generation)` stops, with reason `'mcp-stopped'`, every running operation whose record carries that MCP transport generation. `register` also stops with `'mcp-stopped'` an operation whose generation has already ended (`hasTransportGenerationEnded`). The stop for a closed connection keeps `'user'`. Only an assistant run with no user approval has a generation. A user run and a run the user approved carry none and stay. The MCP stop calls it through `endTransportGeneration`, which also expires the approvals pending under that generation. See [modules/mcp](../modules/mcp.md).

## The identity-guarded removal

`scheduleRemoval` re-checks `this.operations.get(id) === operation` before it deletes. The guard is mandatory. `connect:<connectionId>` is deterministic, so a second connection attempt lands on the id the first one still lingers on. Without the guard, the 5 s timer of attempt N would delete the live row of attempt N+1 and tell every client it was removed. Re-registering a settled id is legal. `scheduleOperationRemoval` in `withOperation.ts` carries the same guard for the failures that `markAsFailed` does not schedule itself.

Verdict windows: `LINGER_MS = 5000` for the paths the model settles itself. `FAILURE_LINGER_MS = 10_000` for the request-path failures that the wrapper schedules.

## Why it exists

- It decouples the mutation lifetime from the operation lifetime. The mutation that starts a worker task returns at once with an id, and the work runs as long as it needs.
- It gives one cancellation verb. `cancelTask({ operationId })` stops an export, a query, a connect and a collection write.
- It gives one visibility surface. The footer panel, `operation_list` and the `longTask()` modals
  read the same registry.

## Who consumes it

Sidecar:

- Most producers use `runOuterOperation` (`src/sidecar/operations/outerOperation.ts`). A route or a tool owns the operation, and the feature it calls borrows the signal, the deadline and the owner. The helper registers the operation once, runs the cleanups on each exit and reports one outcome to the log hook.
- `connections/databaseTransfer.ts`, the routes in `dataTransfer/` (`exports.ts`, `imports.ts`, `generate.ts`, `collectionCopyEntry.ts` and the SQL and Redis variants) and `mcp/tools/cloneDataTools.ts` register `export`, `import`, `generate` and `copy` operations. They are determinate. A copy names `targetConnectionId` too. `TransferFeature` terminates the worker when the signal aborts.
- `connections/schemaStatsProcedures.ts` and the MCP tools in `mcp/tools/schemaTools.ts` and `replicaTools.ts` register `schemaAnalysis` (determinate) and `stats`. The user owns the tRPC rows. The MCP rows have the transport generation and the session as owner. The replica set status read of the query toolbar registers none. `schema/sqlSchemaRouter.ts` registers the `schemaAnalysis` of a SQL table.
- `providers/mongodb/catalog/adminWrite.ts` (`runAdminWrite`) registers `kind: 'admin'` with `cancellable: false`. It serves the collection, index and validation writes (`collectionAdmin.ts`, `indexProcedures.ts`, `validationProcedures.ts`) and the user and role writes of `providers/mongodb/users/` (`userProcedures.ts`, `roleProcedures.ts`). The user owns the rows. A disconnect, a delete or an edit of the connection ends the row as `cancelled`. The write then answers `ADMIN_WRITE_STOPPED_TEXT`, or `ADMIN_WRITE_PARTLY_APPLIED_TEXT` when part of it applied. `renameDatabase` registers a `copy` operation with a Cancel through the same function.
- `providers/run/queryRunCoordinator.ts` registers `kind: 'query'` with `quiet`, the `owner` of the run and the `tabId`.
- `query/previewProcedures.ts` registers `preview`, `explain` and `generatedWrite`. The user owns the rows and they are `quiet`. `PreviewFeatures` borrows the signal of the operation. Only `generatedWrite` has an `activity` option, which writes its one log row through the log owner.
- `databaseMap/databaseMapModel.ts` and `databaseMap/sql/postgresqlScan.ts` register `databaseMap` with a `tabId`.
- `providers/mongodb/client/connectionPool.ts` registers every connect attempt itself as `connect:<connectionId>` with `shared`. The pool is attached to the model once from `api.ts`.
- `operations/withOperation.ts` serves the request-path work. That is `testConnection`, in `providerProfilesTest.ts` and `mcp/tools/connectionTools.ts`. It is also the catalog `sync`, in `providerCatalogService.ts`, `clickhouseCatalog.ts` and `postgresqlCatalog.ts`.
- The `operations` router has `listOperations` and `cancelTask` only. `cancelTask` calls `requestCancel`.
- MCP `mcp/tools/workspace/taskTools.ts` has `operation_list` and `operation_cancel`. The tool names are an external contract.

Renderer:

- `data/operationsFeed.ts` is the merged store. The SSE events are the primary source and the poll snapshot repairs it. A 500 ms display gate (`DISPLAY_DELAY_MS`) hides short rows.
- `data/queries/operations.ts` keeps one cache entry on `listOperations`. It polls every 5000 ms while anything runs and every 30000 ms when idle. The gated `longTask()` and the ungated `currentOperations()` share it.
- `features/footer/components/currentOperations/` is the panel. `workspace/longTask.ts` is the modal composable.
- Each caller of `cancelTask` declares its own olas mutation, such as `longTask.ts`,
  `schemaModal.controller.ts` and `currentOperations.controller.ts`.

## Related

- [flows/operation-lifecycle](../flows/operation-lifecycle.md): the end-to-end shape (register, push, merge, cancel).
- [pitfalls/connection-pool-two-signal-tiers](../pitfalls/connection-pool-two-signal-tiers.md): what cancelling a `connect:` row does to the waiters.
- [modal-conventions-tasks](../guides/modal-conventions-tasks.md): progress and cancel in a modal.
