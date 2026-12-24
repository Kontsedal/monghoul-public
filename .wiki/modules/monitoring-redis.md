---
title: Cluster Monitor on Redis (INFO, its own connection, the client list, Kill, the slow log)
type: module
covers:
  - src/sidecar/providers/redis/monitor/redisMonitoring.ts @332237338653
  - src/sidecar/providers/redis/monitor/redisMonitor.ts @4ce21795afc2
  - src/sidecar/providers/redis/monitor/redisMonitorInfo.ts @4bee5f96fab0
  - src/sidecar/providers/redis/client/redisGeneration.ts @01362632d24f
  - src/sidecar/providers/redis/client/redisBrowse.ts @d55297aff3e2
  - src/shared/providers/monitor/monitorWireRedis.ts @eef5ee1e74db
  - src/renderer/features/clusterMonitor/redis/redis.monitorAdapter.ts @a9c2397f0f79
  - src/renderer/features/clusterMonitor/redis/redis.monitorModel.ts @b5ff23fd287d
  - src/renderer/features/clusterMonitor/redis/redis.monitorCards.ts @d6d661f22a89
  - src/renderer/features/clusterMonitor/redis/redis.monitorCharts.ts @ec5c67402ad1
  - src/renderer/features/clusterMonitor/redis/redis.monitorOperations.ts @245100b7cd16
edges:
  - {type: uses, target: monitoring.md}
  - {type: uses, target: monitoring-view.md}
  - {type: uses, target: redis-connections.md}
  - {type: related, target: redis.md}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/monitor/__tests__/redisMonitor.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/monitor/__tests__/redisMonitorInfo.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/redisMonitor.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/clusterMonitor/redis/__tests__/redis.monitorAdapter.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Cluster Monitor on Redis

The Cluster Monitor is a tab that shows a server's health, metrics and clients. This page covers
Redis's: the INFO sample, the monitor's own connection, the client list, Kill, the slow log, and the
adapter with its chips and cards. It uses the neutral procedures and adds none. The rules that all
engines share are on [monitoring](monitoring.md).

The trap: a Redis client ID can pass to a new client. Kill names a client by its ID and its
address, and the sidecar reads the client again before it kills anything.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/redis/monitor/redisMonitoring.ts` | `redisMonitoringFeature`: the map entry, the read-only refusal, the words of Kill. |
| `src/sidecar/providers/redis/monitor/redisMonitor.ts` | `RedisMonitor`: the sample, the Live list, the slow log, Kill. |
| `src/sidecar/providers/redis/monitor/redisMonitorInfo.ts` | `parseInfo`, `clientOf`, `liveClients`, `parseSlowLog`. |
| `src/shared/providers/monitor/monitorWireRedis.ts` | The Redis wire, which `monitorWire.ts` re-exports. |
| `features/clusterMonitor/redis/redis.monitorModel.ts` | The model, the rates, the hit ratio, the thresholds. |
| `features/clusterMonitor/redis/redis.monitorAdapter.ts` | The health chips, the header, `serverDetails`. |
| `features/clusterMonitor/redis/redis.monitorOperations.ts` | The words of the Operations view. |

The renderer paths in the table are under `src/renderer/`.

## The monitor's connection

- Each `RedisConnections` generation holds a third `RedisBrowse` with the client name
  `monghoul-monitor` (`redisGeneration.ts`). A read with `on: 'monitor'` runs there.
- So a slow Scan in the key browser never delays a tick, and the edit or disconnect that ends the
  generation ends the monitor's connection too.
- The monitor sends no `SELECT` (`database: null`), because INFO, CLIENT and SLOWLOG are the
  server's and a user may be refused SELECT.
- The monitor's `RedisBrowse` has `closeOnAbort`. The entry's 5-second deadline closes the
  socket, so a command that did not answer never holds the next tick.
- The monitor never sends `SLOWLOG RESET`, `CONFIG SET` or `MONITOR`.

## The sample

- `snapshot` sends one `INFO` a tick. INFO's numbers travel as one map by their INFO names, so a
  field that a new version adds costs the wire nothing.
- `parseInfo` reads `redis_mode`, and Valkey's `server_mode`.
- `maxclients` is in INFO from Redis 7.0. Before that the monitor sends `CONFIG GET maxclients`
  one time for each profile revision.
- A NOPERM is a section that is not available, with the grant to ask for, such as `+info`. It is
  never an error panel, and the other sections still show.
- Redis has no database picker: `databases` answers an empty list.

## The Live list and the slow log

- `operations` sends `CLIENT ID` and `CLIENT LIST` in one write. It leaves out the monitor's own
  client and each client whose name starts with `monghoul-`. It keeps 500 at most
  (`LIVE_CLIENTS_MAX`), the blocked first and then the longest idle.
- A client's duration is its wait in a blocking command, and 0 for the others. So the duration
  filter and History keep the blocked clients only. A client that does not wait prints a dash
  (`durationUnknown`).
- `statements` sends `SLOWLOG GET 128` (`SLOWLOG_ENTRIES`), the newest 128 entries. The view shows
  them through ClickHouse's query log panel (`slowLogAsQueryLog`), sorted by duration.
- The slow log shows each command's arguments through `redisArgsDisplay`, so a credential shows as
  `<hidden>`. The arguments are shown and never logged.

## Kill

- Kill sends `CLIENT KILL ID x ADDR y`. A read-only profile is refused before any command.
- The sidecar first reads `CLIENT ID` and `CLIENT LIST ID x`. A client with another address, or
  no client, has ended, and nothing is killed.
- The monitor's own connection and each `monghoul-*` client are refused.
- Redis write protection is one flag for the profile. A protected profile needs the confirm, and
  the words name the client's database for the reader.
- A NOPERM is the text that names `+client|kill` and `+client|list`. Any other error is
  `failed` with the server's words, and never `ended`.
- The app log names the client ID, the action and the outcome.

## The adapter

- `redisMonitorAdapter` rates a counter only between two samples of one server run. Both have the
  same known `run_id`, the uptime did not go down, and neither was taken while the server loads.
- A counter that goes down, as after `CONFIG RESETSTAT`, gives no rate.
- The health chips, with their warn and critical levels:

| Chip | Warn | Critical |
|---|---|---|
| Memory, against `maxmemory` | over 80% | over 95% |
| Hit Ratio | under 80% | under 50% |
| Clients, against `maxclients` | over 80% | over 95% |
| Replica Lag, on a master: the largest replica lag | over 10 s | over 30 s |
| Replica Lag, on a replica: the time since the master last sent data | over 30 s | over 60 s |
| Persistence | a failed AOF rewrite | a failed RDB save or AOF write |

- Blocked is a count and never warns, because a queue consumer waits in BLPOP by design.
- On a replica, the lag levels are higher. A quiet master pings only every 10 seconds, and the
  replica drops the link after 60. A link that is down, or a replica that is not online, is
  critical.
- The recent hit ratio needs 20 lookups a second (`HIT_MIN_RATE`), because one miss would swing a
  smaller count. Else the ratio since the start judges, with 100 lookups at least.
- Clients with no `maxclients` shows the count only, and the chip is `partial`.
- A refused INFO leaves the Memory, Clients and Persistence chips, each "Not available".
- Persistence shows only with AOF on, `rdb_saves` above 0 or a failed save, because
  `rdb_last_save_time` is the start time on a server that never saved.
- `serverDetails` links the identity line to the INFO window ("All INFO fields"). The tree has no
  separate row for the server's state.
- The spec's `countNoun`, `detail.clientLabel`, `detail.appLabel` and `queryLog.words` give the
  shared view Redis's words: clients, commands, Address and Name. The third mode is Slow log.

## How to change the common things

- **Read another INFO field.** Add its INFO name to `RD_GAUGES` or `RD_COUNTERS` in
  `redis.monitorModel.ts`. The wire carries each number already. A text field also needs its name in
  `TEXT_FIELDS` in `redisMonitorInfo.ts`.
- **Send another command.** Read it through `#read` in `redisMonitor.ts`, so it runs on the
  monitor's connection with no `SELECT`, and give its NOPERM a grant text.
- **Change a chip's level.** Edit the constants in `redis.monitorModel.ts`.

## Related

- [monitoring](monitoring.md): the map and the shared rules
- [monitoring-view](monitoring-view.md): the shared view, History and the stop of a row
- [redis-connections](redis-connections.md): the generation and its connections
- [redis](redis.md): the map of the Redis pages
