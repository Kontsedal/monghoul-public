---
title: ClickHouse writes (the run, the outcome, the mutation wait and the write card)
type: module
covers:
  - src/sidecar/providers/clickhouse/writes/clickhouseWrites.ts @8bf51baa45a4
  - src/sidecar/providers/clickhouse/run/clickhouseExecutor.ts @f893765858d9
  - src/sidecar/providers/clickhouse/transfer/clickhouseImportExecutor.ts @1dc7e1845522
  - src/sidecar/providers/clickhouse/transfer/clickhouseTableImport.ts @e71fb869dc06
  - src/sidecar/providers/clickhouse/run/clickhouseSqlAdapter.ts @d5eb6c6a3667
  - src/sidecar/providers/sql/writes/sqlWriteRules.ts @b5d703d16427
  - src/sidecar/providers/sql/writes/sqlRecordedWrite.ts @c1e3ceefcc08
  - src/sidecar/providers/sql/writes/sqlWriteEffects.ts @d93d1d9cd4a4
  - src/sidecar/providers/writes/writeReceiptResult.ts @147dcdb8fdb9
  - src/sidecar/providers/run/abortReasons.ts @fd43d72d12bf
  - src/shared/providers/clickhouse/clickhouseReviewReasons.ts @ebdcf50a0217
  - src/shared/providers/clickhouse/clickhouseTreeAction.ts @a7f1314e4f5b
  - src/renderer/features/sqlQuery/resultArea/providerQuery.result.ts @521dbf7ee554
edges:
  - {type: uses, target: clickhouse.md}
  - {type: uses, target: clickhouse-transport.md}
  - {type: uses, target: clickhouse-statements.md}
  - {type: related, target: postgresql-writes.md}
  - {type: related, target: write-protection.md}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/writes/__tests__/clickhouseWrites.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/writes/clickhouseWrites.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/writes/clickhouseWriteFacts.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/writes/clickhouseWriteReceipts.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/writes/clickhouseWriteAcceptance.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/mcp/clickhouseMcpWrites.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/writes/clickhouseDatabaseActions.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# ClickHouse writes

This page covers a ClickHouse write from the user's text. It holds the rules that refuse a write,
the steps before the send and the settings it sends. It also holds how the answer becomes an
outcome, the wait of a mutation, and the write card in the draft. Which statements are writes,
and their review reasons, are on [clickhouse-statements](clickhouse-statements.md).

The trap: ClickHouse has no transaction and writes block by block, so the send is the point of no
return. An error after the send can come after some blocks were saved. Only a write that fills
no rows may say that nothing changed.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/clickhouse/writes/clickhouseWrites.ts` | `ClickhouseWrites.run`, `sendOnLease`, `writeSettings`, `refusedBeforeStart`, the texts. |
| `src/sidecar/providers/clickhouse/run/clickhouseExecutor.ts` | `executeWrite` and `mutationTableOf`. |
| `src/sidecar/providers/sql/writes/sqlWriteRules.ts` | `sqlWriteRefusal` and `profileRecheck`, shared with PostgreSQL. |
| `src/sidecar/providers/sql/writes/sqlRecordedWrite.ts` | `recordedWrite`: the receipt registers, then the write runs. |
| `src/sidecar/providers/clickhouse/run/clickhouseSqlAdapter.ts` | The review reasons' labels and the tree actions' prechecks. |

## When a write may run

- The executor checks `sqlWriteRefusal` again, after the route: the class, a write executor and
  receipts, a read-only profile, and a write-protected or destructive write
  that came with no review.
- `recordedWrite` registers the receipt, and `ClickhouseWrites` sends the write.
- A server user whose own `readonly` is 1 or 2 is refused after the lease, with
  `SERVER_USER_READONLY_TEXT` and `WRITE_DISABLED`. Nothing is sent.
- A tree action and a table design check the same server user before the confirm
  (`clickhouseActionPrecheck`, `designPrecheck`).
- A database's Drop and Rename refuse the profile's own database, and Drop refuses a database
  that holds an object. `ClickhouseCatalog.databaseFacts` reads both in one read.

## Before the send

The order is fixed: the lease, the server user's `readonly`, the deadline, the final recheck, the
receipt's `executing`, then `commit-pending`, then the send.

- Nothing is awaited between the final recheck (`profileRecheck`) and the send.
- A refusal at any of these steps sends nothing. The outcome is `not-dispatched`, or
  `rolled-back` when the receipt already said `executing`, because a receipt cannot move back.
- A Stop while the write waits for a permit is `not-dispatched`.

## The request

- One POST with the operation ID as `query_id`. The settings of the lease come first, then
  `writeSettings`, then the run's own settings.
- `writeSettings` sends no `readonly`, `wait_end_of_query = 1` so the answer comes after the whole
  statement, the time limit and `timeout_overflow_mode = throw`.
- An `ALTER TABLE` sends `mutations_sync = 2`. An INSERT sends the operation ID as
  `insert_deduplication_token` and `async_insert = 0`, because the server's default can be on and
  an async insert answers before its rows are in the table.
- A settings constraint (452) on `max_execution_time`, `insert_deduplication_token`,
  `async_insert` or `input_format_parallel_parsing` drops that setting and sends once more. An
  unknown `input_format` setting (115) on an older server does the same. Nothing ran.
- `sendBlocked` guards each attempt, the first and every retry, with no `await` before the send:
  a Stop, a close of the lease, the time limit and the final recheck. A Stop that lands between
  a refused attempt and its retry sends nothing more, and the write ends `rolled-back` and
  cancelled. `beforeSend` has no side effect, so it can run before each attempt.
- An import batch carries its rows as the body, so the statement goes in the URL parameter
  `query`. Its settings and its time limit go over the profile's.

## After the send

- The executor does not mark the run committing, so Stop stays on after the send.
- At the send the coordinator marks the operation `setStopOnRequestOnly`. From there a Stop,
  MCP's `operation_cancel`, a newer run of the tab and the time limit end the write. A tab close
  and a profile edit wait for the answer.
- A Stop after the send sends the KILL, then aborts the request. A newer run's stop says
  `SUPERSEDED_AFTER_SEND_TEXT`, and the time limit says `TIME_LIMIT_AFTER_SEND_TEXT`.
- A disconnect, a delete and the shutdown end the generation. The write sends the KILL, then its
  request aborts, and the outcome is `unknown` with `CLOSED_AFTER_SEND_TEXT`. When the KILL ends
  the query first and the server answers code 394, the text is the same.
- The server does not stop a write when its HTTP request ends, so without the KILL it writes on
  to the end. The KILL can come late or fail, so the text says that the server may still run it.
- At the shutdown the contexts wait for the KILL before the SSH tunnels close.

## The outcome

| What happened | Outcome |
|---|---|
| 200 with no error in the answer | `committed` |
| 200 with an exception code, or a body that ends with an error | `unknown` |
| 200 whose body cannot be read | `unknown` |
| An error before start, on a write that fills no rows | `rolled-back` |
| Any other server error | `unknown` with `CLICKHOUSE_PARTIAL_TEXT` |
| A lost answer, the client deadline | `unknown` with `CLICKHOUSE_NO_ANSWER_TEXT` |
| A Stop or the time limit after the send | `unknown` with its stop text |

- A 200 can still carry an error: a server user whose profile sends progress headers gets the
  status early, and the error ends the body.
- `committed` counts `written_rows` for an INSERT only. A DELETE, an ALTER and DDL report 0 for
  what they changed, so their count is null.
- `BEFORE_START_CODES` are a syntax error, no grant, `readonly` and a settings constraint.
  `ONE_OBJECT_CODES` name the one object of a one-step write. They are an unknown table, column, function
  or database. They are also an object that exists, a name over the server's limit, a database that
  is not empty, a refused form, a table too large to drop.
- An INSERT of any form and a write in parts (`inParts`) are `unknown` on each server error. A
  materialized view can fail after its source took the row, and a function such as `formatQuery`
  raises a syntax error after earlier blocks were saved.
- 26.3 keeps the table and its saved blocks after a `CREATE ... AS (SELECT ...)` fails late. 26.8
  drops the table.
- `refusedBeforeStart` makes two more errors `rolled-back`, an INSERT too. A 452 that names a
  setting the request sent is one, because the server checks the settings before it runs the
  statement. A RENAME DATABASE to a name over the file-name limit is the other: it fails with 425
  and `errno: 36` at its first step.
- The text of a mutation adds "A mutation can go on after the wait ends."
  (`MUTATION_GOES_ON_TEXT`). A user with no grant on `system.mutations` gets no queued notice, so
  this text is all that says it.

## The mutation wait

- `mutationTableOf` reads the table of an `ALTER TABLE` UPDATE, DELETE or MATERIALIZE INDEX from
  the statement.
- A mutation whose wait ended at the time limit, at a stop or with a lost answer reads
  `system.mutations` once, within 2 s. The server answers code 159 or 394 for the first two.
- When the table holds a mutation that is not done and was made since the send, the outcome is
  `unknown` with `MUTATION_QUEUED_TEXT` and the notice `MUTATION_QUEUED`. An old failed mutation
  does not count.
- The outcome is not `committed`, because the match can be another user's mutation of the table,
  and a mutation can still fail on a part after the wait.
- "Since the send" is the server's `now()` less the seconds the app waited on its monotonic clock,
  plus one. The mutation is therefore found when the server clock is behind the app's clock.

## After the write

- After a committed or unknown write, `sqlWriteEffects` with the `clickhouse` listing tells the
  clients and ends every edit snapshot of the connection, because a statement can name any database.
  After DDL it marks the catalog stale and drops the stored Browse parts. `OPTIMIZE TABLE` is
  maintenance and leaves both.
- A repeated operation ID answers its receipt (`recorded`). The receipt's class follows ClickHouse's
  classifier, in `writeReceiptResult.ts`. Another input under the same ID is a conflict.

## The write card in the draft

- A ClickHouse write shows MongoDB's write card: the count of an INSERT, and "Not counted" for the
  others.
- A write the server refused before it started is titled "Nothing changed", not "Changes rolled
  back". An unknown write is "Write outcome unknown" with the reason, and a queued mutation adds its
  notice.
- The scenes are `Tab Views/Clickhouse Write Insert`, `Delete`, `Queued`, `Refused` and `Unknown`.

## An assistant's writes

`clickhouseMcpWrites.integration.test.ts` holds the rules. A plain write runs once with its receipt. A
mutation and a protected profile go to the user's review. The database allowlist refuses a write
that names another database, also through a table engine.

## How to change the common things

- **Send a new write setting.** Add it to `writeSettings`. Add it to `DROPPABLE` only when the
  write is safe without it.
- **Make a server code "nothing changed".** Prove on both servers that the code comes before any
  change, in `clickhouseWriteFacts.integration.test.ts`, then add it to `ONE_OBJECT_CODES`.
- **Add a stop text.** Add the constant in `clickhouseWrites.ts` and choose it in `stopText`.

## Related

- [clickhouse](clickhouse.md): the map of the ClickHouse pages
- [clickhouse-statements](clickhouse-statements.md): the classes and the review reasons
- [clickhouse-edits](clickhouse-edits.md): the grid's batches, which send through `sendOnLease`
- [postgresql-writes](postgresql-writes.md): the shared write rules
- [write-protection](write-protection.md): the review of a protected profile
