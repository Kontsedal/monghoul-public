---
title: The connection log rows (src/sidecar/operations/connectionAttempts.ts)
type: module
covers:
  - src/sidecar/operations/connectionAttempts.ts @c2814228bd13
  - src/sidecar/operations/attemptScope.ts @d0c4f3cfb500
  - src/sidecar/operations/generationAttempts.ts @b0d7b679a8f2
  - src/sidecar/operations/connectionFailure.ts @0900ee066738
  - src/sidecar/providers/profile/connectionSecrets.ts @1b47a6842df8
  - src/sidecar/providers/connectionTestLog.ts @f9a9ceb824c7
  - src/sidecar/providers/mongodb/client/connectionPool.ts @1390571d4e4e
  - src/sidecar/providers/clickhouse/client/clickhouseContexts.ts @a9f0fdbe8299
  - src/sidecar/providers/redis/client/redisConnections.ts @d96582cd5d9a
  - src/sidecar/providers/redis/client/redisGeneration.ts @01362632d24f
  - src/sidecar/providers/sqlite/host/sqliteContexts.ts @8acc124a1445
  - src/sidecar/providers/profile/providerProfiles.ts @5f893572e3c8
  - src/sidecar/providers/catalog/providerCatalogLog.ts @115d36601cdc
  - src/sidecar/providers/run/queryRunPhases.ts @c4248696c080
  - src/sidecar/providers/mongodb/client/failureOnlyOpen.ts @334ac23d5cb9
  - src/sidecar/providers/profile/secretText.ts @d954da974dd9
edges:
  - {type: related, target: providers.md}
  - {type: related, target: postgresql-leases.md}
  - {type: related, target: logs-modal.md}
  - {type: tested-by, target: ../../src/sidecar/operations/__tests__/connectionAttempts.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/operations/__tests__/generationAttempts.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/client/__tests__/connectionPoolAttempts.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/client/connectionOpenLog.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/client/openLogLifecycle.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/connectionOpenLog.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/operations/__tests__/attemptMessage.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/client/__tests__/failureOnlyOpen.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/catalog/catalogLog.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/run/__tests__/queryRunPhases.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/sqliteOpenLog.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/client/redisOpenLog.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/client/clickhouseOpenLog.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The connection log rows

This page covers the `connection` rows of the operation log: a test, an open, a reconnect and a
disconnect. It also covers the `catalog` rows and the step rows of a query. The Operation Logs
window that shows them is on [logs-modal](logs-modal.md). Read this page when you log a new opener,
or when a row has the wrong stage, parent or message.

The trap: a log row must not change what the caller sees. A failed log write, a slow log store
or a secret in a driver message must not change the answer of a connect.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/operations/connectionAttempts.ts` | `ConnectionAttemptLog`, `ConnectionAttempt`, `attemptMessage`, `ownStep`, `disconnectAttemptOf`, `CATALOG_FAILED`. |
| `src/sidecar/operations/attemptScope.ts` | The attempt scope in an `AsyncLocalStorage`: parent, origin and source. |
| `src/sidecar/operations/generationAttempts.ts` | `GenerationAttempts`: the rows of one generation for PostgreSQL, ClickHouse, Redis and SQLite. |
| `src/sidecar/operations/connectionFailure.ts` | `connectionFailureOf`: the driver's error to a stage word and a code. |
| `src/sidecar/providers/mongodb/client/failureOnlyOpen.ts` | The open of the MongoDB catalog, admin and monitoring clients. |
| `src/sidecar/providers/profile/connectionSecrets.ts` | The secret lists of a row. |
| `src/sidecar/providers/connectionTestLog.ts` | The `connection.test` row. |
| `src/sidecar/providers/mongodb/client/connectionPool.ts` | The MongoDB open and reconnect rows (`startAttempt`). |
| `src/sidecar/providers/catalog/providerCatalogLog.ts` | The `catalog` rows. |
| `src/sidecar/providers/run/queryRunPhases.ts` | `RunPhases`: the `queued`, `cancelling` and `committing` steps. |

`ConnectionAttemptLog` writes each row through `OperationLogsService`, the one owner of the log.

## Rules of every row

- A failed log write changes no answer of the caller. A failed begin, step or finish is logged, and the attempt goes on with no row.
- An opener of a client does not wait for its row to end. `ConnectionPool`, `GenerationAttempts` and `failureOnlyOpen` start the end and go on, so a slow log store slows no connect.
- The owner writes the end state before its first wait, so the row is ended when the open returns.
- `begin` returns a `ConnectionAttempt`. Its `step` brackets one stage (`tunnel`, `connect`, `identity`, `select-target`) around the raw driver call.
- `succeed`, `fail` and `cancel` end the row. `fail` of an aborted signal ends it `cancelled`. Else `connectionFailureOf` maps the driver's error to a stage word and a code, with one table for each engine.
- The stage comes from the error's own code, read inside the step that failed, before the opener words the error. A step stores only the times it saw.
- A TLS failure in the message's words is the `tls` stage, also when the socket code says `ECONNRESET`. A CA file that cannot be read is `tls` too.
- A MongoDB test ends at its own deadline when the driver keeps a server unreachable. The driver retries until its selection timeout, which equals the deadline.
- The deadline keeps the driver's last server error as its cause (`lastServerError` in `src/sidecar/providers/mongodb/catalog/connectionService.ts`). So a name that does not resolve is the `resolving` stage, TLS against a plain server is `tls` and a closed port is `tcp`. A selection error's reason is read the same way.

## Secrets in a message

- The secret list of a row holds what a driver's message can echo: the host, the user, the passwords, the SSH hop, a key's path and the TLS file paths. For MongoDB it also holds the URI and its parts. `connectionSecrets.ts` builds the lists and marks each password.
- `attemptMessage` hides a host, a user or a path as a whole word in any case, because a driver writes a host in lowercase.
- It hides a password with `hideSecrets` (`src/sidecar/providers/profile/secretText.ts`): where a message echoes it, and anywhere when it is no common word.
- It also hides the name after a DNS failure, any `name:port`, and IPv4 and IPv6 addresses.
- The recorder hides the message itself, so it gives the owner an empty secret list. The owner's own pass then blanks no more words of the message.
- `hideSecrets` does not hide a word of driver messages, such as `password` or `postgres`, in the
  prose. It hides that word only where a message echoes it as a value. Hiding it in the prose would
  blank the message and tell the reader the secret.

## Who owns the row: the attempt scope

`attemptScope.ts` keeps the parent, the origin and the source in an `AsyncLocalStorage`. A row reads the scope when it begins, in the first caller's turn.

- `QueryRunCoordinator` runs the executor inside a scope whose parent is the run's own row. So a connection that a query opens is a child of that query row.
- The MCP server runs each tool in `MCP_ATTEMPT_SCOPE`. A query that the tool runs enters its own scope.
- The sidebar's Connect uses `SIDEBAR_CONNECT_SCOPE`. MongoDB's Connect is `connectionTree.connect`. The SQL engines and Redis connect in the `providerProfiles.connect` route.
- A tab's warm open, when the user activates a query tab, uses `TAB_WARM_SCOPE` in `src/sidecar/query/mongodbTabs.ts`. It is the user's row from the editor with no parent.
- With no scope, a row has the `system` origin and the `background` source.
- An explicit `parentOperationId: null`, such as a test's, is no parent. Only an absent one takes the scope's.

## Tests, opens and reconnects

- **A test** is one `connection.test` row. Its operation ID is `test:` and the route's operation ID, so the Cancel of the modal ends the row `cancelled`.
- **An open** has the ID `connect:<connectionId>:<nanoid>`. The MongoDB registry key `connect:<connectionId>` is different and has no nanoid.
- **MongoDB.** `ConnectionPool.startAttempt` begins the row. The waiters of the same attempt make none, and a reuse of a pooled client makes none.
- A dead ping marks the profile lost, so the next connect is a `connection.reconnect` row. A disconnect or an edit (`close`) removes the mark.
- **The dead ping in the reconnect row.** The ping of a pooled client can wait up to the
  server-selection timeout. The reconnect row starts when that ping started, through `startedAt` of
  the begin. The ping is its first step, `identity` ("Checking the server"). Its outcome is `error`
  with the code of the ping, written by `stepBefore`. So the child row explains the query's time.
  The step's code does not become the row's stage.
- **A reconnect can outlive its query.** The attempt is shared. A query whose own timeout ends first ends its row, and the reconnect child goes on to its own end for the other callers. The Logs window shows such a running child under an ended root and counts the root as active work (`logsModal.nesting.ts`).
- **A reconnect** has the `system` origin, the `connection-lost` reason and the reconnect's number (`attempt`, at most 1000). Its parent is the run that needed the new client. Nothing that the lost client ran is sent again.

## Generation engines

PostgreSQL, ClickHouse, Redis and SQLite open through `GenerationAttempts`. A generation is the clients of one profile between two client-key edits.

- **PostgreSQL.** The first client of a generation that is not online begins the row. A client that opens while that row is in flight makes none, so a shared tunnel's failure is one row, the first caller's.
- **ClickHouse, Redis and SQLite.** The first request, lease or read of a generation that is not online begins the row. A lease inside a live generation writes none. Redis opens a connection for each lease, so this rule keeps it to one row for each generation.
- **The callers that join a row.** Such a client `join`s the row and ends its part with `leave`. The row ends when the owner and each joined caller ended.
  - A client that opened ends it `success` at once.
  - Else the owner's failure ends it `error`, then a joined caller's failure, else it ends `cancelled`.
  - So an owner that the user stopped does not hide a joined caller's auth failure. An owner that failed does not say the open failed on a connection that is online.
  - After the owner's end no new caller joins its row.
- **One open row for each online period.** A PostgreSQL generation lasts until a client-key edit. It goes offline when its last client closes, about 60 s after the last use (`METADATA_IDLE_MS`). The next client is a real TCP and tunnel open, so it writes an open row. A user who runs a query every two minutes sees an open child under each query. ClickHouse, Redis and SQLite do the same. Their generation ends after 60 s with no request.
- **PostgreSQL loss.** A client that gets an `error` event marks its generation lost, and the next client is a reconnect.
  - `pg` sends `error` only for a socket that closed with no `end()` call. Each `destroySocket` in the contexts comes before an `end()` in the same turn, so a Stop is no loss.
  - A Stop that the server cancels keeps the client open.
  - An idle client that gets `error` leaves its idle list at once, so the next run does not fail on it. That run opens the new client, and the reconnect row is its child.
  - The loss lasts the idle time of the clients (`lossMs`, 60 s). An open after that is an open of the user, because with no loss the idle clients would have closed by then.
- **A loss under a live generation.** An open that fails with a connection failure while the generation is online marks it lost and writes a failed `reconnect` row. Examples are a Redis lease or a new SQLite host after the server or the file went away. A query's own error writes none. ClickHouse makes no request in its open once the probe answered, so its lost server shows in the query's own row.
- **One failed open for each run.** After an open fails, another open under the same parent run writes no row. This holds on a new generation too, because a failed open can close its generation. A Redis run can open twice, a read and then its lease, so it shows one failed open. A new run writes its own row, and an open that works clears the mark.
- **The steps of these engines.** ClickHouse brackets the tunnel and the probe, which is the generation's first HTTP request, as `connect`. Redis brackets the tunnel, `connect` and `select-target`. A SQLite open is a file open in a host process, so it has no step. A shared tunnel or probe is a step only of the caller that made it (`ownStep` for Redis).

## The other MongoDB clients

The catalog, admin and monitoring clients open through `failureOnlyOpen`. A successful open writes no row. A failed one writes one `connection.open` row from the `system` origin and the `background` source, so the Failed connections view shows it. An abort, a missing password and an `OidcSignInRequiredError` write none, because none of them sent a credential to the server.

A Cluster Monitor on a server that is down writes no row for each poll. Each poll of the monitor stops at its first error (`pollLoop`'s `active` in `src/renderer/features/clusterMonitor/clusterMonitor.controller.ts` and the `slowQueries.*.ts` files in its `slowQueries/` folder). The monitoring reads have `retry: 0` in `src/renderer/data/queries/monitoring.ts`. So the tab writes a failed row once, when it opens or fails, and again only at a manual Retry. Two reads that open at once share one open (`MonitoringClientPool`), so they write one row.

## Connect and Disconnect

- The attempt scope section above says which route runs a Connect.
- The `providerProfiles.disconnect` route writes one `connection.disconnect` row for every engine,
  from the user and the sidebar (`disconnectAttemptOf`). It opens nothing, so it has no step.

## Catalog rows

`providerCatalogLog.ts` writes one `catalog` row through the same recorder. The row is the user's, from the sidebar, and its target is the saved profile with the object.

- **`catalog.list`**: the first page of a PostgreSQL or ClickHouse listing that reads the server (`refresh` and no `nextToken`). A later page and a cache read write none.
- **`catalog.refresh`**: a MongoDB listing or index refresh, and an explicit refresh of a SQLite file's listing or of Redis's databases.
- **`catalog.describe`**: a describe with `log`, which only the Details windows send. The editor's completion and the hover cards describe the same objects with no row.
- A catalog failure that names no code of its own has the code `CATALOG_FAILED`.
- A catalog row hides the profile's secrets in its error, through `profileSecrets.ts`. A page that answers a `listingError` ends the row `error`.
- An open the read starts is a child of the catalog row.

## Query phases

`RunPhases` in `queryRunPhases.ts` adds a run's `queued`, `cancelling` and `committing` steps to its query row. The coordinator marks each phase when it happens and writes the steps once, before the row ends. A run with no wait, no stop and no commit writes no step.

- `queued` is the wait for an admission slot.
- `cancelling` runs from the stop request to the end, and ends `success` when the run ended cancelled.
- `committing` runs from the commit to the end. A write whose outcome is `unknown` keeps it open.

## How to change the common things

- To log a new opener: call `ConnectionAttemptLog.begin` or `GenerationAttempts.open`, pass the secret list of the profile and bracket each stage with `step`.
- To add an engine error: add its codes to the engine's table in `connectionFailure.ts`.
- To add a secret a message can echo: add it to the list in `connectionSecrets.ts`.
- To log work that opens a connection: run it inside `withAttemptScope`, so the row gets its parent.

## Related

[logs-modal](logs-modal.md), [operation-logs](operation-logs.md), [providers](providers.md) and
[postgresql-leases](postgresql-leases.md).
