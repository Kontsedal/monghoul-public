---
title: The PostgreSQL read executor (src/sidecar/providers/postgresql/run/postgresqlReads.ts)
type: module
covers:
  - src/sidecar/providers/postgresql/run/postgresqlReads.ts @75c7481f7135
  - src/sidecar/providers/postgresql/run/postgresqlStop.ts @142c3f025979
  - src/sidecar/providers/postgresql/client/postgresqlErrors.ts @254ae352380d
edges:
  - {type: uses, target: postgresql-leases.md}
  - {type: uses, target: postgresql-result.md}
  - {type: related, target: postgresql-driver.md}
  - {type: related, target: postgresql-parser.md}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/run/postgresqlReads.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/client/__tests__/postgresqlErrors.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/run/__tests__/postgresqlStop.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/run/postgresqlStop.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The PostgreSQL read executor

This page covers `PostgresqlReads.run`: it runs one read statement and answers one `SqlResult`. It
also covers how a Stop settles a run and how a server error becomes a `ProviderError`. The caller
has parsed and classified the statement and passes its exact text. Nothing appends text after it.

The trap: every setting of a run is transaction-local, and a client goes back to its pool only
after a cleanup that worked. A change that sends a session-level setting or skips the cleanup
leaks state to the next run on that backend.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/postgresql/run/postgresqlReads.ts` | `PostgresqlReads` (`run`, `session`), `PostgresqlTypeNames`, `settingCommand`. |
| `src/sidecar/providers/postgresql/run/postgresqlStop.ts` | `StepTracker`, `settleStop`, `cancelOnServer`, `RUN_STOPPED`. |
| `src/sidecar/providers/postgresql/client/postgresqlErrors.ts` | `providerErrorOf`. |
| `src/shared/providers/postgresql/postgresqlLimits.ts` | `PG_CURSOR_BATCH_ROWS`, `PG_CANCEL_GRACE_MS`, the other limits. |

## The run

`PostgresqlReads.run` takes a lease (see [postgresql-leases](postgresql-leases.md)), then runs
these steps on its client:

1. `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`. Notices are kept from here, at most 101, each
   cut as it comes. The extra notice lets the result say that it cut.
2. Transaction-local `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout`,
   as bound values. The first is the deadline's remaining time, and the deadline started before the
   run queued. The second is at most 5 s. The third is 30 s.
3. `beginRunSession`: the run label, UTC, ISO dates, ISO intervals, hex bytea,
   `standard_conforming_strings` on, and the schema's quoted search path.
4. `SAVEPOINT monghoul_run`.
5. SELECT, VALUES, TABLE and EXPLAIN read through a cursor in batches of at most 64
   (`PG_CURSOR_BATCH_ROWS`), each batch the rest of the cap plus the look-ahead row. SHOW runs as
   one extended-protocol query.
6. After the portal closes, the run checks that the statement left `client_encoding` UTF8, else the
   error is `22021`. One `pg_type` query then names the column types.
7. `fitResultBudget` checks the whole envelope, notices included, against 8 MiB. With the run's
   `edit` flag, `captureEdit` then reads the result's edit snapshot in the same transaction, before
   the cleanup. See [postgresql-edits](postgresql-edits.md).
8. The cleanup: ROLLBACK TO the savepoint after a failure, `pg_advisory_unlock_all()`, ROLLBACK,
   then DISCARD ALL outside the transaction.

Every setting is transaction-local, because a transaction-mode pooler can give each transaction
another backend. A session `set_config` in a SELECT is undone by the ROLLBACK, and a session
advisory lock by the unlock. DISCARD ALL clears what a ROLLBACK keeps, such as a PREPARE that a
PL/pgSQL function ran. Through a pooler, another client's transaction can push the DISCARD ALL to
another backend, so the unlock inside the transaction is what frees the run's locks.

- **A client goes back to its pool** only after a cleanup that worked. A cleanup that stalls ends at
  the grace, and then the client ends.
- **A failed BEGIN ends the client.** A client whose connection ended before the pool saw it fails
  its BEGIN and answers `CONNECTION_LOST` once. The next run opens a new client.

## Type names

`PostgresqlTypeNames` keeps the names of the types of each database for 60 s
(`PG_METADATA_CACHE_MS`), for at most 64 databases. The key is the connection ID, the profile
revision and the database.

- **The query names its operator** (`OPERATOR(pg_catalog.=)`), so a planted `=` on the run's search
  path cannot run in it.
- **A failed lookup keeps the rows.** Each column then shows its OID as its name, and the cleanup
  rolls back to the savepoint.
- **A write and a tab's session run** read the names with `resolveInTransaction`, in the savepoint
  `monghoul_types`. A failed read inside a transaction would abort it with `25P02`.

## Paging and the other modes

- **A window past the first row** (`rowOffset`) runs inside the run's savepoint. The run DECLAREs a
  `NO SCROLL` cursor over the exact text with its values, MOVEs past `rowOffset` rows on the server,
  and FETCHes the window through the same batched cursor. The cursor name comes from the operation
  ID (`pageCursorName`, at most 63 bytes), so it never meets a cursor of the user's own text.
- **`SET LOCAL cursor_tuple_fraction = 1`** runs first, because a DECLAREd cursor plans for its
  first rows otherwise.
- **The FETCH gets what the MOVE left of the deadline.** `shiftedPosition` moves an error position
  of the DECLARE text back into the user's text.
- **SHOW** is not paged on the server: the run cuts its few rows in memory.
- **`session(run, held, setting)`** runs a script's SET or RESET once on the script's held lease,
  outside any transaction. `settingCommand` builds the command: `set_config` with the name and the
  value bound, `RESET` of a name that matches `^[a-z_][a-z0-9_]*$`, or `RESET ALL`. The statement's
  own text is never sent. The result has no rows. The holder keeps the command and replays it after
  each reset. A Stop, or no answer by the deadline, ends the client at once.
- **A held lease** (`run(run, held)`) runs the same steps on the holder's client. The run ends its
  own transaction and sends no DISCARD ALL. See [postgresql-leases](postgresql-leases.md).

## Stops and timeouts

The coordinator stops a run through its signal. A `QueryTimeoutError` reason is the deadline and
gives an `error` result with `QUERY_TIMEOUT`. The server's own statement timeout gives the same. A
`PostgresqlRunStopped` or a `QueryCancelledError` reason names `user`, `superseded`,
`profile-change` or `shutdown`. Any other reason is a user stop. These give a `cancelled` result.

`versionGate`, when the caller gives one, gets the server's `server_version_num` from
`beginRunSession` after the session begins. A text it answers refuses the statement before it goes
out, as `STATEMENT_NOT_SUPPORTED`, and the cleanup rolls the transaction back.

A stop does not end the client at once. Each step of the run goes through a `StepTracker`. It
rejects the step with `RUN_STOPPED` at the stop and keeps its query as the one in flight.
`settleStop` then works within the 2 s grace (`PG_CANCEL_GRACE_MS`):

1. When the user's statement went out and a step is in flight, it sends the cancel through the
   lease's control client. The cancel runs in a transaction whose own `statement_timeout` is the
   rest of the grace (`cancelOnServer`). It matches the backend's PID, start and transaction start.
2. It waits for the step to end, closes an open portal, and runs the cleanup.
3. The lease stays held until all of it settles, so a late cancel cannot reach a later run on the
   backend.

When all of it worked, the result is `server-confirmed` and the client goes back. Otherwise the
client ends and the result is `client-disconnected`. A run whose statement never went out is
`not-dispatched`, also when Monghoul's own setup statements went out. After a stop the backend is
idle at once, and a session advisory lock that the statement took is free.

- **A step that settled before the stop needs no cancel.** The cancel command can wait behind other
  control commands. So it checks again when its turn comes, and once more before the signal. A
  settle that ended, or a step that ended meanwhile, sends no SQL.
- **A cancel that fails** does not end the client at once. The step still gets the rest of the
  grace, and a step that ends and cleans up in time is `server-confirmed`.
- **A stop or a timeout during the cleanup** of a run that ended is still the run's result. A
  timeout then gives `QUERY_TIMEOUT` and not `success`.
- **An idle `error` event** can come from `pg` when an ErrorResponse arrives with no active query.
  Every data and control client comes from `connectClient`, which listens, so the event cannot
  crash the sidecar. The grace ends a read whose error never arrives.

## Errors

`providerErrorOf` maps a server error to the application codes:

| SQLSTATE | Code |
|---|---|
| `42601` | `QUERY_SYNTAX` |
| `42501` | `PERMISSION_DENIED` |
| `42P01` | `RESOURCE_NOT_FOUND` |
| `3D000` | `DATABASE_NOT_FOUND` |
| `28xxx` | `AUTHENTICATION_FAILED` |
| `08xxx`, `57Pxx`, `25P03` | `CONNECTION_LOST` |
| `57014` | `QUERY_TIMEOUT` or `QUERY_CANCELLED`, by the run's deadline |
| any other | `DATABASE_ERROR`, a READ ONLY violation (`25006`) included |

- **`57014`** depends on the deadline, because the server's message is in its own language.
- **`RETRYABLE`** codes are `CONNECTION_LOST`, `QUERY_TIMEOUT` and `PROVIDER_BUSY`, and a
  refused connect's `CONNECTION_REFUSED` is retryable too.
- **A lease's own errors** keep their codes: `PROVIDER_BUSY`, `PROFILE_CONFLICT` and
  `STATEMENT_NOT_SUPPORTED`. A refused connect is `CONNECTION_REFUSED`, by the rule of the
  connection log (`refusedConnect` in `connectionFailure.ts`): the connection never opened, so a
  write on it is `not-dispatched`. A reset or timed-out connect is `CONNECTION_LOST`.
- **Only an error with a server severity has a SQLSTATE.** A socket errno of five capitals such as
  `EPIPE` is none. An error with no SQLSTATE is `CONNECTION_LOST` when its message says the
  connection closed, reset or ended, else `DATABASE_ERROR`.
- **Each text is at most 4 KiB.** The server's 1-based character position becomes a UTF-16 offset
  into the executed text. A position outside the text is dropped.
- **EXPLAIN checks the rights** of the statement it plans. The reader role cannot plan a DELETE.

## How to change the common things

- **A new run setting:** add it to the `set_config` call in `beginRunSession` (see
  [postgresql-driver](postgresql-driver.md)), not to this file.
- **A new SQLSTATE code:** edit `codeOf` in `postgresqlErrors.ts` and `postgresqlErrors.unit.test.ts`.
- **A new step in the run:** wrap its query in `step(...)`, so a Stop cancels it. Keep it inside the
  savepoint when it can fail.

## Related

[postgresql-leases](postgresql-leases.md), [postgresql-result](postgresql-result.md),
[postgresql-driver](postgresql-driver.md), [postgresql-parser](postgresql-parser.md),
[postgresql-writes](postgresql-writes.md).
