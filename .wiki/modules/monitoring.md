---
title: Cluster Monitor, the map of its pages and the rules they share
type: module
covers:
  - src/sidecar/monitoring/
  - src/sidecar/monitoring/monitoring.ts @0278bf8c310a
  - src/sidecar/monitoring/mongodbMonitoring.ts @7170e0ca0c1a
  - src/sidecar/monitoring/mongodbServerStatus.ts @033a0e82ea18
  - src/sidecar/monitoring/sqlMonitoringFeature.ts @e7153e4b4e6d
  - src/shared/providers/monitor/monitorWire.ts @3f9d63fa6db6
  - src/shared/providers/monitor/monitorUnavailable.ts @c6f335d2e5a5
  - src/sidecar/providers/postgresql/monitor/postgresqlMonitoring.ts @56c7919d3569
  - src/sidecar/providers/clickhouse/monitor/clickhouseMonitoring.ts @93ead38afbc4
  - src/sidecar/providers/redis/monitor/redisMonitoring.ts @332237338653
  - src/renderer/data/queries/monitoring.ts @06c649b04021
  - src/renderer/features/clusterMonitor/clusterMonitor.adapter.ts @9a62fcec88c3
  - src/renderer/features/clusterMonitor/monitorModel.ts @af19114ae63d
  - src/renderer/features/clusterMonitor/slowQueries/slowQueries.signal.ts @22a79845d0c3
edges:
  - {type: uses, target: monitoring-view.md}
  - {type: uses, target: monitoring-mongodb.md}
  - {type: uses, target: monitoring-postgresql.md}
  - {type: uses, target: monitoring-clickhouse.md}
  - {type: uses, target: monitoring-redis.md}
  - {type: uses, target: providers.md}
  - {type: uses, target: api-composition.md}
  - {type: uses, target: write-protection.md}
  - {type: related, target: logic.md}
  - {type: related, target: ../pitfalls/olas-fixed-refetch-interval.md}
  - {type: tested-by, target: ../../src/sidecar/monitoring/__tests__/monitoringDispatch.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/monitoring/__tests__/monitoringRetry.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/monitoring.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/slowQueries/__tests__/slowQueries.signal.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Cluster Monitor

The Cluster Monitor is a tab that samples one server and shows its health, its metrics and
its running operations. MongoDB, PostgreSQL, ClickHouse and Redis each have one. This page is the
map of the monitor's pages and holds the rules that all engines share.

The trap: the monitor watches a server that other people use. It reads only, it marks its own
traffic, and it leaves the server as it found it. A write is always the user's own click: the stop
of a session, a query or a client, and MongoDB's profiler switch. Each passes write protection on
the server.

## Which page to open

| To change or understand | Open |
|---|---|
| The tab's controller, the poll, the adapters, the health panel, the charts, the cards, the Operations view and its History | [monitoring-view](monitoring-view.md) |
| MongoDB's own procedures, Kill and the profiler switch, the monitor's own client pool, MongoDB's adapter | [monitoring-mongodb](monitoring-mongodb.md) |
| PostgreSQL's sample, the slow sections, the Live list, Cancel and Terminate, the Statements mode, its cards and chips | [monitoring-postgresql](monitoring-postgresql.md) |
| ClickHouse's probe, the read of every replica, the Live list, Kill, the query log, its cards and chips | [monitoring-clickhouse](monitoring-clickhouse.md) |
| Redis's INFO sample, its own connection, the client list, Kill, the slow log, its cards and chips | [monitoring-redis](monitoring-redis.md) |

From a source file, `bun run wiki:for <path>` names the page.

## Where the code is

| Directory or file | What it holds |
|---|---|
| `src/sidecar/monitoring/` | The router with MongoDB's procedures, the protection of `killOp`, the entry of the other engines. |
| `src/sidecar/providers/mongodb/client/monitoringClientPool.ts` | MongoDB's client pool. |
| `src/sidecar/providers/postgresql/`, `clickhouse/`, `redis/` | Each other engine's monitor: the feature (`postgresqlMonitoring.ts` and the like), the monitor, its SQL or parsers. |
| `src/shared/providers/monitor/` | The wire of the neutral procedures. `monitorWire.ts` re-exports `monitorWireRedis.ts`. |
| `src/renderer/data/queries/monitoring.ts` | The query specs of the read procedures. |
| `src/renderer/features/clusterMonitor/` | The controllers, the adapters, the model, the views, and each engine's cards, charts and operations words. |

`MonitorUnavailable` is in `monitorUnavailable.ts`, so the two wire files do not import each other.

## The routes

MongoDB has its own procedures. The rules are on [monitoring-mongodb](monitoring-mongodb.md).

| Procedure | Reports |
|---|---|
| `getServerStatus` | The `serverStatus` digest that the Metrics view reads. |
| `getCurrentOps` | The operations that run now (`$currentOp`). |
| `killOp` | Stops one operation. |
| `listDatabaseNames` | The profiler's database selector. |
| `getProfilerStatus`, `setProfilingLevel` | The profiler switch of one database. |
| `getProfilerData` | The profiler's slow queries. |

Each other engine registers `'monitoring'` in the provider registry and puts a
`SqlMonitoringFeature` in the runtime's `sqlMonitoring` map, by provider ID
(`src/sidecar/providers/providerRuntime.ts`). The neutral procedures serve it:

| Procedure | Reports |
|---|---|
| `snapshot` | One sample of the engine, tagged by `provider` (`MonitorSnapshot`). |
| `listMonitorDatabases` | The databases that the table statistics can read. Only PostgreSQL lists any. |
| `operations` | The Live list of the Operations view, the longest first. |
| `cancelOperation` | Stops one row of that list: a PostgreSQL session, a ClickHouse query, a Redis client. |
| `statements` | The third mode: pg_stat_statements, the ClickHouse query log, or the Redis slow log. |

- `sqlMonitoringEntry` checks in this order: the profile's provider (a missing
  profile is `NOT_FOUND`), `requireProviderFeature`, then the map entry. A provider without the
  feature answers `CAPABILITY_UNAVAILABLE` before any client opens.
- A MongoDB profile also answers `CAPABILITY_UNAVAILABLE` at the neutral procedures, because
  MongoDB has no map entry. MongoDB's procedures refuse another provider's profile in
  `requireFeatureProfile`, before the pool opens a client.
- `cancelOperation` takes one of three input shapes. Each engine refuses another engine's shape
  with `BAD_REQUEST`.
- `tab.addClusterMonitor` checks the provider the same way: MongoDB passes, and another provider
  needs the feature. The tree's root row of a PostgreSQL, ClickHouse or Redis connection has a
  Cluster Monitor entry (`clusterMonitor.open`).

## The rules every engine shares

- **One deadline.** The entry bounds each neutral call with `SAMPLE_DEADLINE_MS` (5 s). The
  deadline answers `TIMEOUT` with `SAMPLE_TIMEOUT_TEXT`. An abort of the request is not a timeout.
- **One retry after an edit.** A `StaleProfileRevisionError` reads the profile one more time and
  runs the call again, one time. MongoDB's `monitored()` and `sqlMonitoringEntry` do the same.
- **Read only.** A PostgreSQL sample runs in a READ ONLY transaction. ClickHouse sends SELECTs.
  Redis sends INFO, `CONFIG GET maxclients`, `CLIENT ID`, `CLIENT LIST` and `SLOWLOG GET`. A test
  lists each statement of the SQL monitors and checks that none writes (`everyMonitorSql`,
  `everyMonitorSelect`).
- **Nothing is turned on for the user.** The monitor never creates or resets pg_stat_statements,
  never changes the ClickHouse query log, and never sends `SLOWLOG RESET` or `CONFIG SET`. It
  shows the steps, and the user runs them.
- **The monitor marks its own traffic and leaves it out.** MongoDB uses the `appName`
  `Monghoul Monitor`. PostgreSQL uses an `application_name` with a random token. ClickHouse
  starts each `query_id` with `monghoul-monitor-`. Redis names its connection `monghoul-monitor`.
- **A section can be not available.** A part the server refused is a `MonitorUnavailable` entry
  with a `section`, a `reason` and a `hint`. The other parts still show, and the health chip of
  that part says "Not available".
- **The query text is shown and never logged.** The app log of a stop names the ID, the action
  and the outcome only.

## The rules of a stop

- A read-only profile is refused before any command. The words name the action, such as "This
  connection is read-only. Kill needs a connection that may write."
- A write-protected profile needs the user's confirm, and the renderer then sends
  `bypassWriteProtection`. The server finds the target's database itself, so the renderer cannot
  name another one.
- The monitor refuses to stop its own work, and says so in plain words.
- The answer is `requested` or `ended`. A sent signal is not a stopped statement, so the toast
  says "requested", and the next sample shows the result.
- A stop writes no operation row and no log row.
- The row's stop takes two clicks. The second click sends the row of the first click, so an ID
  that a new session took between the clicks is not stopped.

## Tests and fixtures

- The router: `src/sidecar/monitoring/__tests__/monitoringDispatch.unit.test.ts`,
  `src/sidecar/monitoring/__tests__/monitoringRetry.unit.test.ts` and
  `tests/integration/routers/monitoring.integration.test.ts`.
- Each engine has a unit suite in `src/sidecar/providers/<engine>/monitor/__tests__/` and an integration suite under
  `tests/integration/providers/`. The parts name them.
- The live suites of PostgreSQL and ClickHouse start their own servers through
  `tests/helpers/servers/privateContainers.ts`. Each container has random names and free ports, and the
  label `monghoul-test-owner` names its run as `<host>:<process ID>`.
- `sweepStale` removes only the containers whose owner process has ended on this host, and never
  by age alone, so a paused or long run keeps its servers.

## Related

- [providers](providers.md): the engine registry and the provider runtime
- [write-protection](write-protection.md): the protected-target rule that a stop uses
- [api-composition](api-composition.md): where the router mounts
- [logic](logic.md): the controller pattern and `pollLoop`
