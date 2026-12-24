---
title: Cluster Monitor on MongoDB (the procedures, Kill, the profiler and the client pool)
type: module
covers:
  - src/sidecar/monitoring/monitoring.ts @0278bf8c310a
  - src/sidecar/monitoring/mongodbMonitoring.ts @7170e0ca0c1a
  - src/sidecar/monitoring/mongodbServerStatus.ts @033a0e82ea18
  - src/sidecar/monitoring/killProtection.ts @68891ef48a1d
  - src/sidecar/providers/mongodb/client/monitoringClientPool.ts @66404a7a046d
  - src/sidecar/monitoring/concurrencyTickets.ts @4549615f187c
  - src/sidecar/providers/profile/profileResources.ts @985916ba5520
  - src/renderer/data/queries/monitoring.ts @06c649b04021
  - src/renderer/features/clusterMonitor/mongodb/mongodb.monitorAdapter.ts @b50e75eef6e1
  - src/renderer/features/clusterMonitor/mongodb/mongodb.monitorCards.ts @a5fe5820950c
  - src/renderer/features/clusterMonitor/mongodb/mongodb.monitorCharts.ts @061894b5649b
  - src/renderer/features/clusterMonitor/slowQueries/slowQueries.controller.ts @ba77f69f9b26
  - src/renderer/features/clusterMonitor/slowQueries/kill/slowQueries.kill.ts @2a8d8e7add5e
  - src/renderer/features/clusterMonitor/slowQueries/profiler/slowQueries.profilingLevel.ts @c9e0f7344dbd
  - src/renderer/features/clusterMonitor/slowQueries/profiler/slowQueries.profilerExport.ts @c447a41c0a83
  - src/renderer/features/clusterMonitor/slowQueries/slowQueriesProfilerView.tsx @821600e71988
edges:
  - {type: uses, target: monitoring.md}
  - {type: uses, target: monitoring-view.md}
  - {type: uses, target: connections.md}
  - {type: uses, target: mongo-utils.md}
  - {type: uses, target: write-protection.md}
  - {type: related, target: ../pitfalls/connection-pool-two-signal-tiers.md}
  - {type: tested-by, target: ../../src/sidecar/monitoring/__tests__/killProtection.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/monitoring/__tests__/monitoringRetry.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/client/__tests__/monitoringClientPool.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/monitoring.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/mongodb/__tests__/mongodb.monitorAdapter.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/slowQueries/__tests__/slowQueries.controller.client.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/clusterMonitor.client.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Cluster Monitor on MongoDB

The Cluster Monitor is a tab that shows a server's health, metrics and running operations. This page
covers MongoDB's own monitor procedures, the protection of `killOp` and of the profiler switch, the
monitor's own client pool, and MongoDB's adapter in the renderer. The rules that all engines share
are on [monitoring](monitoring.md). Read it before you change what the monitor reads or stops on a
MongoDB server.

The trap: the monitor holds its own `MongoClient` for each profile, apart from the query pool. An
edit, a delete or a disconnect must close this client too, or the monitor keeps its old settings.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/monitoring/monitoring.ts` | The router: it joins MongoDB's own procedures with the neutral ones of the other engines. |
| `src/sidecar/monitoring/mongodbMonitoring.ts` | MongoDB's procedures. |
| `src/sidecar/monitoring/mongodbServerStatus.ts` | One sample of a server, from `serverStatus` and `replSetGetStatus`. |
| `src/sidecar/monitoring/killProtection.ts` | `assertKillAllowed`: write protection for `killOp`. |
| `src/sidecar/providers/mongodb/client/monitoringClientPool.ts` | `MonitoringClientPool` and `isTopologyError`. |
| `src/sidecar/monitoring/concurrencyTickets.ts` | `readConcurrencyTickets`: where a server keeps its tickets. |
| `features/clusterMonitor/mongodb/mongodb.monitorAdapter.ts` | `mongodbMonitorAdapter`: the model, the health chips, the operations words. |
| `features/clusterMonitor/mongodb/mongodb.monitorCards.ts` | MongoDB's cards. |
| `features/clusterMonitor/slowQueries/slowQueries.controller.ts` | The Operations view, with the profiler's reads. |
| `features/clusterMonitor/slowQueries/kill/slowQueries.kill.ts` | MongoDB's Kill, with its confirm on a protected connection. |
| `features/clusterMonitor/slowQueries/profiler/slowQueries.profilingLevel.ts`, `slowQueries.profilerExport.ts` | Set the profiling level, and export the profiler's rows. |

The renderer paths in the table are under `src/renderer/`.

## The procedures

- Each procedure calls `monitored()`. That reads the profile with
  `requireFeatureProfile(deps, connectionId, 'monitoring')` and takes the client from
  `feature.client(connection)`, which is `monitoringClientPool.getClient`. When an edit makes that
  profile stale in between, it reads the profile once more.
- A topology error drops the client with `dropClient`. It closes the client only while the pool
  still holds it. A command can fail on a client that an edit closed, and the newer client of
  another monitor must stay open.
- An authorization error, such as code 13, becomes `FORBIDDEN` with the privilege it needs. That
  is the `clusterMonitor` role or `inprog` for the operations, `killop` for Kill, `listDatabases`
  for the database list, and `dbAdmin` for the profiler. `getServerStatus` passes the server's
  error on as it is.
- `getServerStatus` runs `serverStatus` and `replSetGetStatus` at the same time. A failed
  `replSetGetStatus` is `null`, as on a standalone server. A member's lag is the primary's
  `optimeDate` less its own, and never under 0.
- `readConcurrencyTickets` reads `queues.execution` first and then
  `wiredTiger.concurrentTransactions`, because MongoDB 7.0 moved the tickets. A missing total is 0,
  and the card then leaves the section out. A made-up total with 0 free would draw red bars on an
  idle server.
- `getCurrentOps` runs `$currentOp` with `allUsers` and keeps the active operations, at most 500.
  It always leaves out the `appName` `Monghoul Monitor`. With `excludeInternal` it also leaves out
  replication threads, the `local` and `config` namespaces and the `hello`, `ping` and
  `serverStatus` commands.
- `truncateCommandShape` cuts an array to 5 items and the text to 500 characters, because a
  `$currentOp` entry carries the whole command document. `rawCommand` turns a bigint into a number
  and binary data into `<binary>`.
- `listDatabaseNames` leaves out `local`, `config` and `admin`.
- `getProfilerStatus` sends `profile: -1`. `getProfilerData` reads `system.profile`, the newest
  first, 100 entries by default and 500 at most.

## Kill and the profiler switch

- `killOp` and `setProfilingLevel` write no operation row and no log row.
- `assertKillAllowed` reads the operation's namespace on the server with `currentOp`, and
  `assertNotWriteProtected` judges it as the action `kill operation`. So the renderer cannot name
  another database. A connection with no protection reads nothing more.
- An operation that `currentOp` does not find has ended, so its kill passes. A command namespace
  such as `shop.$cmd` names no collection (`splitNamespace`), so the database rule judges it.
- `setProfilingLevel` changes the database, as `db.setProfilingLevel()` in a query tab does. Its
  target is the database with no collection. `isProtectedTarget` judges such an action as a whole
  database: a database list that names it, or any collection list, protects it.
- The renderer asks first, with `adminProtection` on the row's namespace or on the profiler's
  database. It sends `bypassWriteProtection` when the user confirms, and a cancel sends nothing.
- The renderer reads the profile list before it judges a kill, when the list has not loaded yet.
- The row's first click arms the Kill for 3 seconds (`KILL_CONFIRM_MS`). The second click sends
  `killOp`.

## The monitor's client pool

- `MonitoringClientPool` holds one `MongoClient` for each profile, with the `appName`
  `Monghoul Monitor`. A sweep every minute closes a client that was idle for 2 minutes.
- The pool is apart from the query pool, because a poll and a user's query have different
  lifetimes and failures. The `appName` lets an operator tell the monitor's traffic from the
  user's queries in `$currentOp`.
- `getClient` calls `assertCurrent` first (`connectionPool.assertCurrent`, from the runtime). A
  caller that read the profile before an edit gets `StaleProfileRevisionError` before the pool
  serves or opens a client.
- Two opens of one profile at the same time share one open. A client whose connect failed is
  closed with its tunnel, and a failed open writes one `connection` row (`failureOnlyOpen`).
- Each client and each open keeps the `configRevision` it serves and the key of
  `clientConfigKey`. A caller at an equal or older revision is served. A newer caller with the same
  key is served too, and the held revision rises: a run policy edit opens no new client.
- A newer caller with another key closes the old client and opens a new one. No await comes
  between that choice and the record of the new open, so a second caller cannot open again.
- `invalidate(connectionId, below)` raises a generation counter, drops the open in flight and
  closes the pooled client. With `below`, an edit's revision, it acts only on an older client.
- An open that finds the counter changed when its connect ends closes its client and throws "The
  connection was closed while its monitor connected."
- The profile resources call `invalidate` after a disconnect, a delete and an edit that changes the
  MongoDB client (`changesMongoClient`). `closeAll` stops the sweep, raises the counter of each
  open in flight and closes the clients, so an open at shutdown publishes nothing.
- `isTopologyError` takes five driver error names and the codes 6, 7, 89 and 9001.

## MongoDB's adapter

- `mongodbMonitorAdapter` is in the logic root, so it loads with the app and not with the first
  tab. `toModel` turns the `serverStatus` digest into a `MonitorModel`.
- It has no `computeRates`. The controller uses the shared `computeRates` over its `rateKeys`, where
  a rate with no valid interval reads 0. `chartableRates` keeps such a rate out of the charts.
- Its operations words: the modes Live, History and Profiler, with the duration column 200 px
  wide. The database selector reads `listDatabaseNames` only while the Profiler mode shows. The
  rows of `getProfilerData` stay after the user leaves the mode, so a return shows them at once.
- MongoDB's profiler procedures stay unread on the tab of another engine.

## How to change the common things

- **Add a field to the sample.** Read it in `mongodbServerStatus.ts`, add it to `ServerStatus` in
  `clusterMonitor.helpers.ts`, and map it in the adapter's `toModel`.
- **Protect another admin action.** Call `assertNotWriteProtected` on the server with the target
  that the server reads, and ask `adminProtection` in the renderer before the call.
- **Change the pool's rules.** Edit `monitoringClientPool.ts` and prove the change in
  `src/sidecar/providers/mongodb/client/__tests__/monitoringClientPool.unit.test.ts`.

## Related

- [monitoring](monitoring.md): the map and the shared rules
- [monitoring-view](monitoring-view.md): the Operations view that MongoDB's Kill runs in
- [connections](connections.md) and [mongo-utils](mongo-utils.md): where the client comes from
- [write-protection](write-protection.md): `isProtectedTarget`
- [connection-pool-two-signal-tiers](../pitfalls/connection-pool-two-signal-tiers.md)
