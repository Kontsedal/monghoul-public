---
title: Cluster Monitor on ClickHouse (the probe, every replica, the Live list, Kill, the query log)
type: module
covers:
  - src/sidecar/providers/clickhouse/monitor/clickhouseMonitoring.ts @93ead38afbc4
  - src/sidecar/providers/clickhouse/monitor/clickhouseMonitor.ts @66d5118861a6
  - src/sidecar/providers/clickhouse/monitor/clickhouseMonitorSql.ts @b35516940da1
  - src/sidecar/providers/clickhouse/monitor/clickhouseMonitorRows.ts @3565aefda620
  - src/renderer/features/clusterMonitor/clickhouse/clickhouse.monitorAdapter.ts @f9b26636e10e
  - src/renderer/features/clusterMonitor/clickhouse/clickhouse.monitorModel.ts @3e18cffb5806
  - src/renderer/features/clusterMonitor/clickhouse/clickhouse.monitorCards.ts @9fc0c0df05cb
  - src/renderer/features/clusterMonitor/clickhouse/clickhouse.monitorCharts.ts @d44563c43eeb
  - src/renderer/features/clusterMonitor/clickhouse/clickhouse.monitorOperations.ts @0a6c575e279a
  - src/renderer/features/clusterMonitor/slowQueries/queryLog/slowQueries.queryLog.ts @6eb263643ece
  - src/renderer/features/clusterMonitor/slowQueries/queryLog/slowQueriesQueryLog.tsx @233150bb7098
edges:
  - {type: uses, target: monitoring.md}
  - {type: uses, target: monitoring-view.md}
  - {type: uses, target: clickhouse.md}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/monitor/__tests__/clickhouseMonitor.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/clickhouseMonitor.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/clickhouse/__tests__/clickhouse.monitorAdapter.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/slowQueries/__tests__/slowQueries.clickhouse.client.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/clusterMonitorClickhouse.client.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Cluster Monitor on ClickHouse

The Cluster Monitor is a tab that shows a server's health, metrics and running queries. This page
covers ClickHouse's monitor. That is the probe, the read of every replica, the tick and the slow sections, the Live
list, Kill, the query log, and the adapter with its chips and cards. The rules that all engines
share are on [monitoring](monitoring.md).

The trap: a read of every replica goes through `clusterAllReplicas`, and one replica that is down
can hold that read. Each such read has its own short bound, and a failure falls back to the
connected replica and says so.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/clickhouse/monitor/clickhouseMonitoring.ts` | `clickhouseMonitoringFeature`: the map entry, the read-only refusal, the words of Kill. |
| `src/sidecar/providers/clickhouse/monitor/clickhouseMonitor.ts` | `ClickhouseMonitor`: the probe, the tick, the slow sections, the Live list, the query log, Kill. |
| `src/sidecar/providers/clickhouse/monitor/clickhouseMonitorSql.ts` | Each statement, `systemTable`, `MONITOR_QUERY_ID_PREFIX`. |
| `src/sidecar/providers/clickhouse/monitor/clickhouseMonitorRows.ts` | `monitorSettings`, the rows as the wire, the hints. |
| `features/clusterMonitor/clickhouse/clickhouse.monitorModel.ts` | `clickhouseModelOf`, the rates, the thresholds. |
| `features/clusterMonitor/clickhouse/clickhouse.monitorOperations.ts` | `clickhouseOperations`: the words of the Operations view. |

The renderer paths in the table are under `src/renderer/`.

## The requests

- Each request takes a lease outside the queue of four (`outsideQueue`). It takes no permit, so a
  profile that runs four long reads can still be watched, and the user's fourth read never waits
  for the monitor.
- Each `query_id` starts with `monghoul-monitor-`, and the Live list and the query log leave such
  queries out.
- A user with `readonly = 1` may set no setting, so the monitor sends none. Any other user sends
  `monitorSettings`: a 3-second limit, a row limit of 50,000 that fails and does not cut,
  `log_queries = 0`, and the end of the query when the request closes.
- A settings constraint (Code 452) drops the one setting it names and sends the read again. The
  other limits stay, and a read drops 6 settings at most.

## The probe and the replicas

- The probe runs one time for each profile generation, and a failed probe is not kept. It reads the
  connected replica's `hostName()` and time zone, the cluster, and the limits the cards compare
  against (`max_connections`, `max_server_memory_usage` and the parts thresholds).
- The cluster is one in `system.clusters` that holds the connected replica and more than one replica
  (`CLUSTER_SQL`). A server with no such cluster is one node.
- Each read then goes through `clusterAllReplicas('<cluster>', system.<table>)`, which reads each
  replica and is never `ON CLUSTER`. `hostName()` names the replica of each row.
- That table function needs the grant `READ ON REMOTE`. Without it the probe reads the connected
  replica only for the whole generation, and says so.
- A read of every replica sends `connect_timeout_with_failover_ms = 300`, one try and
  `skip_unavailable_shards`, so a replica that does not answer costs 300 ms.
- A read of every replica also has its own bound of 2.5 seconds (`CLUSTER_READ_MS`), for a
  `readonly = 1` user who cannot send these settings.
- When a replica does not answer that read or it is late, the tick, the Live list and the query log
  read the connected replica. The reads of every replica then wait 30 seconds (`CLUSTER_RETRY_MS`).
  Only the sample says so, with `replicasDown`, and a card shows its words. The Live list and the
  query log show no notice.
- The probe keeps the cluster's hosts from `system.clusters`. A host that did not answer a sample is
  in `server.downReplicas`.
- A replica that is down or late at the probe keeps the cluster and its hosts. The probe sets the
  30-second wait, so the first samples read the connected replica and say so.

## The tick and the slow sections

- The tick is one request (`sampleSql`): the gauges of `system.metrics`, the counters of
  `system.events`, the values of `system.asynchronous_metrics`, and each replica's version and
  uptime, as one `UNION ALL`.
- When the tick fails, each part runs alone. So one table the user may not read is one `unavailable`
  entry. A part with a refused grant or an unknown table stays out of the next ticks of the
  generation, and a part that failed in another way is read again.
- `CH_SLOW_FLOORS_MS` gives the slow sections: the disks and the parts every 60 s, and the
  replicated tables and the merges with the mutations every 30 s.
- They run in the background, in parallel, each with its own 15-second limit (`SLOW_READ_MS`),
  outside the tick's deadline. A sample answers with their last values at once.
- Each section lands alone, so a sample can carry the disks and not yet the parts. The first sample
  shows the Disks card as "Not read yet".

## The Live list and the query log

- The Live list (`processesSql`) lists the queries that run now on each replica, the longest
  first, 500 at most. It leaves out the monitor's requests and each secondary query of a
  distributed one, so a row is a query that a client sent.
- The query text is cut to 4000 characters.
- The query log reads the last hour. First it reads the 200 rows by duration, read rows or memory,
  with no text (`queryLogSql`). Then it reads the text of those 200 by their IDs
  (`queryLogTextSql`).
- The two reads join on the host, the query ID, the type and `event_time_microseconds`. So a
  query ID that ran two times in one second keeps the text of each run.
- A failed text read keeps the rows and says why (`textUnavailable`). A query log that does not
  exist gives the steps to turn it on (`QUERY_LOG_OFF_HINT`), and Monghoul never changes it.

## Kill

- Kill sends `KILL QUERY WHERE query_id = {id:String} ASYNC`. A read-only profile is refused
  before any request.
- A query ID with the monitor's prefix is refused at once. The monitor reads the query in
  `system.processes` first, with the `hostName()` of the replica the request reached
  (`PROCESS_TARGET_SQL`).
- A query that is not there has ended. A query whose `initial_query_id` is the monitor's is
  refused. A write-protected profile needs the confirm, and the words name the query's own
  database.
- Behind a load balancer two requests can reach two replicas. The read can reach another replica
  than the one the Live list showed. The KILL answer can come from another server than the read's
  (`X-ClickHouse-Server-Display-Name`). In both cases the answer says that the query runs on
  another replica, and not that it ended.
- The server refuses a user without the KILL QUERY grant (Code 497). A user with `readonly = 1`
  may kill its own queries only, and the words say so.
- In the renderer, Kill is on the rows of the connected replica only (`kill.when`), because
  `KILL QUERY` without `ON CLUSTER` reaches that replica.

## The adapter

- `clickhouseMonitorAdapter` is in `SNAPSHOT_ENGINES`, so the tab polls `monitoring.snapshot`.
- `clickhouseModelOf` adds the replicas up. The counters, the client connections, the running
  queries and the memory are sums. The largest part count, the replica delay and the queue are the
  worst replica's.
- A counter that is zero is absent from `system.events`, so on a replica that answered it reads 0.
- `chRateBetween` gives a rate only between two samples of the same replicas where no replica
  started again. A counter counts from the start of its replica.
- The health chips, with their warn and critical levels:

| Chip | Warn | Critical |
|---|---|---|
| Memory, the busiest replica against its limit | over 75% | over 90% |
| Connections, the busiest replica against `max_connections` | over 60% | over 80% |
| Max Parts, the largest count in one partition | half of `parts_to_delay_insert` | at `parts_to_delay_insert` or `parts_to_throw_insert` |
| Replicas, on a cluster | none | a replica that did not answer |
| Replica Delay, on a cluster | over 10 s | over 30 s |
| Running Queries | over 100 | over 500 |

- A chip whose section the server could not give is left out, and its card says why.

- Max Parts is critical at the delay threshold, because an insert into such a partition already
  waits.
- The members card lists each replica, the connected one first. A server with one node has none.
- The Live list has no filter switch such as PostgreSQL's Blocked. A row's name is its `query_id`,
  and the columns are Database, Duration, Replica and Memory.
- The third mode is Query log (`createQueryLog`), sorted on the server by duration, rows read or
  memory. Its label is not "Statements", because each row is one run of a query and not a statement
  with totals.

## How to change the common things

- **Add a metric to the tick.** Add its name to `METRIC_NAMES`, `EVENT_NAMES` or
  `ASYNC_METRIC_NAMES`, and read it in `clickhouseModelOf`.
- **Add a slow section.** Add its SQL with `systemTable`, a floor to `CH_SLOW_FLOORS_MS`, and its
  key to the slow loop of `snapshot`.
- **Change a chip's level.** Edit the constants in `clickhouse.monitorModel.ts`.

## Related

- [monitoring](monitoring.md): the map and the shared rules
- [monitoring-view](monitoring-view.md): the shared view, History and the stop of a row
- [clickhouse](clickhouse.md): the ClickHouse client, its leases and its errors
