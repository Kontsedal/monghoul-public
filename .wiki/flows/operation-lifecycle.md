---
title: Operation lifecycle (register, push, merge, cancel)
type: flow
covers:
  - src/shared/operations.ts @f10afdddf907
  - src/sidecar/operations/operationsModel.ts @3aee12b4bdb9
  - src/sidecar/operations/withOperation.ts @0f8f3d87d4cc
  - src/sidecar/operations/operations.ts @7894df818a95
  - src/sidecar/providers/mongodb/client/connectionPool.ts @1390571d4e4e
  - src/sidecar/dataTransfer/export/exportService.ts @1009d6d41a28
  - src/sidecar/dataTransfer/import/importService.ts @216e80bee50e
  - src/sidecar/dataTransfer/generate/generateService.ts @8c5bb5079850
  - src/sidecar/dataTransfer/transferFeature.ts @dde91700ce18
  - src/sidecar/dataTransfer/import/progress.ts @eaab0e7f1d93
  - src/sidecar/dataTransfer/workers/
  - src/sidecar/workerEntry.ts @ad5ed495499f
  - src/renderer/data/operationsFeed.ts @db868194911c
  - src/renderer/data/serverPush/serverPush.controller.ts @b4aff3f41d2e
  - src/renderer/data/queries/operations.ts @63c861a121c6
  - src/renderer/workspace/longTask.ts @87a723433bdf
  - src/renderer/features/footer/components/currentOperations/currentOperations.controller.ts @ac190c080374
edges:
  - {type: uses, target: ../modules/workers.md}
  - {type: uses, target: ../modules/services.md}
  - {type: uses, target: ../modules/logic.md}
  - {type: uses, target: ../entities/OperationsModel.md}
  - {type: related, target: ../pitfalls/olas-fixed-refetch-interval.md}
  - {type: related, target: ../pitfalls/connection-pool-two-signal-tiers.md}
  - {type: documented-in, target: ../guides/modal-conventions-tasks.md}
last_verified: 2026-12-23
confidence: high
---

# Operation lifecycle: register, push, merge, cancel

Every server-side action registers one entry in the in-memory `OperationsModel` map: an export, a
query run, a connection attempt, a `collStats` read, a write from the result grid. The model pushes each
entry's lifecycle to the renderer, and the footer panel "Current operations" lists the entries.
`OperationInfo` (`src/shared/operations.ts`) describes one.

Read this page before you add work that a user can wait for or cancel. The trap: progress `100`
settles the operation as completed. Report it only after the work returns.

## The shape a producer registers

`register(id, stopFn, options: RegisterOptions)` in `operationsModel.ts` takes `kind`, `title`, an
optional `connectionId` and these flags, among other options ([OperationsModel](../entities/OperationsModel.md)):

| Option | Default | What it decides |
|---|---|---|
| `determinate` | `false` | `progress: 0` and a percentage bar, or `progress: null` and a sweeping bar. `updateProgress` with `null` keeps the sweeping bar and changes the text, as a SQL table export does |
| `cancellable` | `true` | whether the row offers Cancel |
| `quiet` | `false` | suppresses the model's cancel and fail toasts, never its events |

A worker-backed task is fire-and-forget, so the toast is the user's only report. A mutation awaits
a request-path operation and already shows the error, so `withOperation` defaults `quiet` to true.
`getAll()` returns every operation.

## Two producer shapes

**Worker-backed** (export, import, generate and copy of a MongoDB collection):

1. The renderer mints the operation ID (`longTask.start()` in `longTask.ts`) and posts the start
   mutation. It does not await it.
2. The router registers on the request path with `determinate: true`, then returns.
3. The route starts one outer operation (`runOuterOperation`), and `TransferFeature` borrows it. The
   feature opens the worker target of each connection under the operation's signal
   (`WorkerTargets.open`) and registers the close of each tunnel as a cleanup. Then it spawns the
   worker and terminates it when the signal aborts. A stop before the spawn aborts the SSH handshake.
   A stop in the spawn gap cancels the worker at its spawn handler.
4. The worker posts its progress, and the feature calls `updateProgress(id, pct, description)`.

A schema analysis has the same operation, with progress and a Cancel. It runs in the sidecar itself,
and its mutation answers with the schema.

**`100` is a verdict, not a percentage.** It flips the status, broadcasts the task's `onSuccess`
events and emits `operation:settled`. A report from inside a read loop must not carry it. Readers
buffer ahead, so a `fraction()` reaches 1 while parsed documents are still queued, and the operation
would settle with its last batch unwritten. `inProgressPercent`
(`src/sidecar/dataTransfer/import/progress.ts`) clamps a report from inside a loop to 99. Every site
that derives a percentage from a stream or a count uses it.

**Request-path** (test connection, catalog sync): `withOperation`
(`withOperation.ts`) owns an `AbortController`, registers its `abort` as the stop function and hands
`run` the signal. On success it completes the row. When the row was cancelled, which `stop()`
already settled, it rethrows `signal.reason`. Otherwise it calls `markAsFailed` and removes the row
after 10 s. A query registers the run coordinator's `AbortController`. A preview, an explain, a
generated write (such as a grid edit) and a stats read use `runOuterOperation`. A collection, index,
validation or user write goes through `runAdminWrite` and has no Cancel. The connection pool registers each attempt under the fixed ID
`connect:<connectionId>` (`connectionPool.ts`).

A run whose write may be saved although no reply came settles as `unknown` (`markAsUnknown`, through
`settleUnknownOperation`). The row stays 10 s, and unless it is `quiet`, a warning toast says to
check the database before running it again.

The renderer mints the ID where it needs it up front: the worker-backed kinds and query execution.
The server mints every other ID, and the renderer learns it from `operation:started`.

## The push is the primary channel

`OperationsModel` broadcasts four events on the `AtomicEvent` bus, which reaches the renderer over
the SSE stream `system.onTaskEvent`:

| Event | Payload | Emitted from |
|---|---|---|
| `operation:started` | full `OperationInfo` | `register` |
| `operation:updated` | full `OperationInfo` | `updateProgress`, at most one each 200 ms for each operation. `setNotCancellable` and `setWaitingForSlot` send one at once |
| `operation:settled` | full `OperationInfo` | `stop`, `complete`, `markAsFailed`, `markAsUnknown`, `updateProgress(100)` |
| `operation:removed` | `{ operationId }` | the linger timer, and `remove()` |

- **Each payload except a removal is the whole record**, so the order of the merge does not matter.
  After an SSE reconnect, an `updated` that arrives before its `started` still makes a complete row.
- **`operation:updated` is throttled** (`UPDATE_THROTTLE_MS` in `operationsModel.ts`), because a
  worker reports each batch and the queue behind the SSE generator has no bound. A held update is
  sent at the end of the window, so the last state of a burst arrives. `operation:settled` is never
  throttled.
- **The sidecar owns the linger.** A settled row stays `LINGER_MS = 5000` so the UI can show its
  verdict, and 10 s for the failures `withOperation` schedules. The delete checks the entry's
  identity, because `connect:<id>` repeats and attempt N's timer must not delete attempt N+1's row.

## The renderer merges into one module-level feed

`serverPush.controller.ts` sends the four events to `applyOperationEvent(event, now())`, and
`data/operationsFeed.ts` is the store. It is module-level, as `activeLongTaskRuns` is, because a
root-lifetime child writes it and two unrelated readers use it: the footer panel and every live
`longTask()` handle. A detached window has no footer.

**The 500 ms display gate is the reason for the feed.** Most operations finish in milliseconds, and
showing them would make the footer flicker. A row becomes `displayed` only after it ran for
`DISPLAY_DELAY_MS` from the server's `createdAt`. An operation that settles before that is deleted
with no sign. Gate timers are `setTimeout`s that the module owns. Each deletion clears its timer,
and `resetOperationsFeed()` clears all of them, so a test calls it in `afterEach`.

**A watched ID is the exception**, because a modal waits for that verdict. Without it, a small export
that finishes inside the gate would vanish, and its dialog would stay open forever.
`watchOperation(id)` and `unwatchOperation(id)` let a handle claim its ID for the length of its run.
A watched row survives its settle with `displayed: false`, so the footer ignores it, and the sweep
takes it once the registry drops it. `longTask()` watches in `start()` and releases on `finish()`,
`reset()` and dispose.

`reconcileOperations(list, now)` merges a poll snapshot through the same gate:

- A row that the poll reports first is displayed only if `createdAt` says it ran 500 ms.
- A settled row that was never shown is dropped, unless something watches it.
- A snapshot that still calls a settled row `running` is older than the push that settled it, and
  applying it would put Cancel back on a finished operation. `createdAt` tells that stale snapshot
  from a new run under the same ID.
- The sweep drops a tracked row that is missing from the snapshot if it settled or if a poll ever saw
  it. A row that no poll saw yet gets `ENQUEUE_GRACE_MS = 5000`, the same window that `longTask()`'s
  `seen` flag covers.

## The poll is reconciliation

`operations.listOperations` (`operations.ts`) is polled from one olas cache entry
(`data/queries/operations.ts`), each 5000 ms while anything is in flight and each 30000 ms
otherwise. The poll bounds how long a missed push stays unnoticed, and it is the only channel while
the stream is down. `serverPush`'s reconnect handler invalidates the query, so the next merge
rebuilds the feed from the snapshot.

Two `createQuery` sites share the entry and differ in `enabled`:

| Subscriber | Gate | Why |
|---|---|---|
| `longTask(ctx, …)` (`longTask.ts`) | `isRunning && operationId !== null` | nothing polls while the owning modal is idle. Its users are the data transfer modals, `SchemaModal` and `RenameDatabaseModal` |
| `currentOperations(ctx)` (`currentOperations.controller.ts`) | none | the footer panel discovers operations for the life of the window, also with the stream down |

The interval function reads the polled list and `activeLongTaskRuns`. Between `longTask.start()` and
the sidecar's registration the list is empty, and a rule on the list alone would wait 30 s while a
progress modal is open. See
[olas-fixed-refetch-interval](../pitfalls/olas-fixed-refetch-interval.md).

## Who reads the feed

- **`currentOperations(ctx)`** reads the `displayed` rows in `createdAt` order, with connection names
  from `profilesQuery`. `runningCount` counts `status === 'running'`, because a settled row is still
  listed during its verdict. `overallProgress` is the mean of the determinate running rows, and
  `null` when there are none. The view draws `null` as the indeterminate bar, which differs from a
  real 0%.
- **`longTask()`** reads the feed first and falls back to the poll list (`operationFor`). The
  feed's two footer rules are wrong for a modal that waits for a verdict. They are the silent drop, and a
  poll that never adds an operation that is terminal when first seen.
  `progress: info.progress ?? 0` keeps `LongTaskProgress.progress` a number.
- **A modal that is covered and built again** follows the job its earlier controller sent, with
  `follow(operationId)` and `keepWatchOnDispose`. A finished operation stays on the sidecar for 5 s
  only, so the watch must stay while no handle exists. The query export's progress modal keeps the
  ID in `coveredModalMemory`. The three import modals and Generate Data use
  `workspace/modals/coveredLongTask.ts`, which keeps their form too. `sent(request)` marks the start
  request, and `pendingStart()` gives it while it has no answer. `follow` waits for that answer
  before it reads the list, because the sidecar may not hold the operation yet. A refused start goes
  to `onStartRefused`, so the rebuilt modal can show its note.

## Cancellation

`trpc.operations.cancelTask({ operationId })` calls `operationsModel.requestCancel(id)`. It refuses a
row that is not cancellable, else it calls `stop(id)`, which runs the registered stop function, sets
`cancelled` and emits `operation:settled`. `stop()` returns `false`
for an unknown ID, for a settled one, so a finished export is never rewritten to cancelled, and
while the run coordinator settles the run (`setSettling`).

| Kind | What the stop does |
|---|---|
| export, import, copy | aborts the outer operation's signal: it terminates the worker and, before the spawn, aborts the tunnel open. A database export also aborts the collection in flight |
| generate | aborts the same signal, but the worker first ends its batch in flight ([workers](../modules/workers.md)) |
| schema analysis | aborts the outer operation's signal, which closes the sampling cursor |
| query, preview, explain, generated write, stats | aborts the `AbortController` of the run coordinator or of `runOuterOperation` |
| connect | aborts the pool's attempt: destroys the ssh2 client, closes the half-open `MongoClient` and rejects every waiter that shares it ([connection-pool-two-signal-tiers](../pitfalls/connection-pool-two-signal-tiers.md)) |
| test connection, sync | aborts `withOperation`'s controller. The driver honours `signal` on find, aggregate, count, command and listCollections, and closing the client cancels the rest |

Among the callers of `cancelTask` are `longTask.ts` (fire-and-forget) and the footer's
`currentOperations.controller.ts`, which awaits it and then calls a `refetch()` that merges at once.
Others are `schemaModal.controller.ts`, so the modal can show a cancel-pending state, and the
connection forms, for a test. Not every operation is cancellable, so the view shows Cancel only for `status === 'running' && cancellable`.

## What is not registered

- **The Cluster Monitor's periodic polls.** They would fill the panel with rows that mean nothing.
- **Auto-explain** (`collectExplainStats`). It inherits the query's signal and ends with it.

## Why this shape

- A long mutation would hold a tRPC call open. Fire-and-forget plus a registry avoids that.
- One registry, one `cancelTask` and one feed serve every feature. A progress channel and a cancel
  control for each feature was rejected.
- The push carries the news and the poll repairs the picture. SSE can miss a reconnect window, and a
  poll is always late.
- The caller decides that a run is over. `dataTransfer/` learns it from the feed, while
  `SchemaModal`'s mutation resolves with the schema and its controller calls `reset()`.

## What to avoid

- Do not run your own `setInterval` over `listOperations`, because requests can overlap. Subscribe to
  `operationsQuery`, directly or through `longTask()`.
- Do not await the start call of a worker-backed task.
- Throttle a new progress event. The 200 ms throttle covers `operation:updated` only.
- Do not hardcode modal IDs. Use `closeModal(id)` from `useModalSettings()`, see
  [modal-id-from-context](../pitfalls/modal-id-from-context.md).

## Related

- [OperationsModel](../entities/OperationsModel.md): the registry's surface
- [workers](../modules/workers.md)
- [modal-conventions-tasks](../guides/modal-conventions-tasks.md): progress and cancel in a modal
