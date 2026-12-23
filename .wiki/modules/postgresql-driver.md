---
title: The PostgreSQL driver adapters and the run identity (src/sidecar/providers/postgresql/)
type: module
covers:
  - src/sidecar/providers/postgresql/client/postgresqlDriver.ts @40b36a0b8e65
  - src/sidecar/providers/postgresql/run/postgresqlRunIdentity.ts @cf24ef53fcce
  - src/sidecar/providers/postgresql/client/postgresqlTls.ts @92c2dc9ef4ae
  - scripts/harness/postgresql/driverChecks.ts @2e7e96f4653a
  - scripts/lib/fixtures/commitDropProxy.ts @5e2757b97053
  - src/sidecar/providers/postgresql/client/postgresqlConnect.ts @8ea5ac8636d2
edges:
  - {type: related, target: postgresql-parser.md}
  - {type: related, target: postgresql-result.md}
  - {type: related, target: providers.md}
  - {type: documented-in, target: ../guides/testing-fixtures.md}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/client/driverContract.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/run/runIdentity.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/client/__tests__/postgresqlTls.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/client/tlsSsh.integration.test.ts}
  - {type: uses, target: providers.md}
  - {type: related, target: ../pitfalls/pg-connect-hangs-under-bun.md}
last_verified: 2026-12-22
confidence: high
---

# The PostgreSQL driver adapters and the run identity

This page covers the adapters over `pg` 8.23.1 and `pg-cursor` 2.22.1, the run session and cancel
identity, and the TLS settings. The reads, the writes and Stop build on these shapes and read no
private field of either package. The sidecar reaches the driver through `PostgresqlContexts` and
Test Connection. See [postgresql-connections](postgresql-connections.md#the-contexts).

The trap: a session-level `SET` leaks to another client behind a transaction-mode pooler. Every
run setting must be transaction-local, and the client must be inside that transaction.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/postgresql/client/postgresqlDriver.ts` | `identityTypes`, `openCursor`, `runWriteCollector`, `PostgresField`. |
| `src/sidecar/providers/postgresql/run/postgresqlRunIdentity.ts` | `runLabelOf`, `beginRunSession`, `cancelRun`. |
| `src/sidecar/providers/postgresql/client/postgresqlTls.ts` | `postgresTlsOptions`, `postgresDialHost`, `postgresHostOf`. |
| `src/sidecar/providers/postgresql/client/postgresqlConnect.ts` | `connectClient` and the socket helpers every client uses. |
| `scripts/lib/fixtures/commitDropProxy.ts` | A TCP proxy that drops the answer to a COMMIT. |
| `scripts/harness/postgresql/driverChecks.ts` | The harness cycle through the adapters. |

## `postgresqlDriver.ts`

- **`identityTypes`** is a `CustomTypesConfig` for one query. A text value stays the server text.
  A binary value stays a `Buffer`. No global parser changes. A value is a string or null, never a
  Number, a Date or parsed JSON.
- **`openCursor(client, text, values)`** answers `{ readBatch, close }`. Rows are arrays, one cell
  per field. `readBatch(count)` answers `{ rows, fields }`. An empty `rows` means the result is
  done. `readBatch` refuses a count that is not a whole number from 1, because a count of 0 asks
  the server for every row.
- **A read with a byte budget** is `readBatch(count, budget)`. It measures each row as it arrives
  (it wraps `handleDataRow` of `pg-cursor`) and keeps no row past the budget. Then `overBudget` is
  true. One FETCH holds at most the budget and one row. The server still sends the batch.
  `postgresqlDriver.unit.test.ts` runs the real package, so a version bump of `pg-cursor` shows a break.
- **The fields** come from the first callback. `pg-cursor` gives the result as the third callback
  argument only while the portal is open, and after the end it calls back with no result. So the
  adapter keeps the fields of the first callback, and a zero-row result keeps its fields.
- **`close`** settles before the client runs the next query. A failed or cancelled read ends the
  cursor, because `pg` drops it at the ErrorResponse. The adapter notes the first error, and
  `close()` then settles at once, because `pg-cursor`'s own close would wait for a ReadyForQuery
  that never comes. The failed transaction holds the portal until ROLLBACK. A later read answers
  with the same error.
- **`runWriteCollector(client, text, values, cap)`** is a `pg.Query` with a `row` listener and no
  callback. With no callback `pg` keeps no row on its result, so memory stays bounded. The collector
  keeps the first `cap` rows, counts the rest in `returnedRows`, and the server drains to
  CommandComplete. `driverRows` must stay 0. The `command` and `rowCount` come from the command
  tag. A data-modifying CTE reports the tag of the outer statement.
- **The extended protocol** is always on, so the server refuses a text with two statements. The
  simple protocol would run both and answer an array of results that the collector cannot read.
- **`PostgresField`** keeps the name, the type OID, the type modifier, the type size, the table OID
  and the column number. Duplicate names stay in the order the server sent them.

## `postgresqlRunIdentity.ts`

A transaction-mode pooler can give each transaction another backend. One client's `SET` reached
the next client's transaction on the same backend (measured through PgBouncer). So a run sets its
formats and its label with `set_config(..., true)`, which lasts to the end of its own transaction.
Outside a transaction the setting lasts one statement.

- **`runLabelOf(operationId)`** answers `monghoul-run-` plus 22 characters of the SHA-256 of the
  operation ID (base64url). The label has a fixed length, so any operation ID fits in the 63 bytes
  that the server allows for an application name. An empty ID throws.
- **`beginRunSession(client, label, { searchPath, local })`** runs one statement. It sets the label,
  `TimeZone` UTC, `DateStyle` `ISO, YMD`, `IntervalStyle` `iso_8601`, `bytea_output` `hex` and
  `standard_conforming_strings` on. With `searchPath` it also sets `search_path`, and the caller
  quotes the names. It answers the backend PID, the backend start time in whole microseconds and the
  transaction start, as decimal text, and the server's `server_version_num` for the read's
  version gate.
- **The activity snapshot** that the statement reads would stay to the end of the transaction, and
  user SQL would read stale `pg_stat_activity` rows. So the read sits in the FROM clause, and the
  select list then calls `pg_stat_clear_snapshot()`.
- **`local: false`** keeps the settings for the session. A command outside a transaction block needs
  it. The caller resets them with DISCARD ALL or RESET ALL.
- **`cancelRun(control, run)`** runs `pg_cancel_backend` on the one `pg_stat_activity` row whose PID,
  backend start and transaction start all match. It does not match the label, because user SQL can
  run `SET application_name`. It answers `signal-sent` or `no-match`. A late cancel for an earlier
  run on the same backend finds another transaction start and answers `no-match`.
- **A two-step window stays.** The transaction can end between the check and the signal, and a
  pooler can give the backend to another client then. The window is microseconds wide, and the
  design accepts it. A sent signal does not prove the query stopped.
- **A run with no transaction of its own** (`PostgresqlMaintenance`) passes transaction start `0`.
  `cancelRun` then matches the label in place of the transaction start. The PID and backend start
  still pin the row to the run's own connection. The command there is one classified maintenance
  statement that cannot `SET application_name`, and DISCARD ALL or RESET ALL clears the label.
- **Stop does not use `pg`'s `Client#cancel`.** It is undocumented and reads the deprecated
  `activeQuery`.
- **`waitUntilActive`** in `tests/helpers/servers/postgresFixture.ts` waits until a backend is active before
  a test cancels it. A cancel that reaches an idle backend is dropped.

## Facts the writes and Stop need

- **A failed transaction's COMMIT answers the command tag `ROLLBACK`.** It is not an error. The
  writer must read the tag.
- **A deferred foreign key fails at COMMIT** with code `23503`.
- **A lost COMMIT reply is not a failure.** The client sees "Connection terminated unexpectedly".
  `pg_xact_status` of the transaction ID tells `committed` or `aborted`. A link cut before COMMIT
  gives `aborted`.
- **Stop needs a free pool server.** Through a transaction-mode pooler the control query waits like
  any query. The Stop code sets its timeout to the grace and uses the `client-disconnected`
  outcome when the wait does not end.
- **A cursor read runs in a transaction with no xid**, and after `close` the client is `idle`.
- **The grammar differs by version.** `MERGE` runs on 15 and 18. `MERGE ... RETURNING` and
  `RETURNING OLD/NEW` run on 18 only, and fail on 15 with `42601` or `42P01`.

## `postgresqlTls.ts` and the SSH tunnel

- **`postgresTlsOptions`** turns the TLS mode and the server identity into the `ssl` option of `pg`.
  The modes are `disable`, `require` and `verify-full`. `require` checks no certificate. `require`
  with a CA is refused, because libpq checks the chain then and this mode does not.
- **`postgresHostOf`** gives the one form of the saved host that the dial, the tunnel and the
  identity check share. It removes the brackets of an IPv6 literal. It refuses an empty host and
  a host with outer whitespace, because TLS would then use the dial host as the identity.
- **A DNS identity** goes through `servername`, in lower case and with no trailing dot. **An IP
  identity** goes through `checkServerIdentity`, because TLS has no `servername` for an IP address.
  An IPv6 zone such as `%eth0` belongs to the dial and not to the certificate.
- **`postgresDialHost`** answers the host the client dials. Through a tunnel it answers `127.0.0.1`.
  `pg` 8.23.1 replaces `servername` with the dial host when that host is a name, so a tunnel that
  listens on `localhost` would break the identity check.
- **The tunnel** is the one `SSHTunnelService` that every engine uses
  ([providers-generations](providers-generations.md)). `tlsSsh.integration.test.ts` opens TLS
  through it against the SSH server of the fixture.
- **Channel binding.** `pg` has `enableChannelBinding`, and it acts as a "prefer". Over TLS the
  client sends SCRAM-SHA-256-PLUS. Without TLS it sends plain SCRAM. So the URL parser in
  `src/shared/providers/postgresql/postgresqlUrl.ts` accepts only `channel_binding=prefer`.
  It refuses `require` by name, because the driver cannot enforce it.
- **With no CA file**, `verify-full` trusts Bun's bundled Mozilla roots, as the MongoDB driver does.
  The operating system store is not added. A server with a private CA needs the CA file.
- **`HARNESS_POSTGRESQL_CA`** in the harness goes through this adapter.

## Who reaches the driver

- **The sidecar entry** reaches `pg` and `pg-cursor` through
  `src/sidecar/providers/providerRuntime.ts` and `src/sidecar/providers/connectionTestLog.ts`.
  Outside this folder, only these files import from it, except for its `contract/` files, which load
  no PostgreSQL package. `tests/rules/acquisitionAudit.unit.test.ts` checks the list.
- **The worker entry** reaches no PostgreSQL code. The same test checks it.
- **The packaged smoke** (`scripts/release/smoke-packaged.ts`) needs two `pg` message texts in the
  binary and no `@electric-sql/pglite` text. A module name such as `pg-protocol` does not survive
  the minified build, so the markers are message texts.
- **Every client** comes from `connectClient`, because the connect of `pg` can hang under Bun. See
  [pitfalls/pg-connect-hangs-under-bun](../pitfalls/pg-connect-hangs-under-bun.md).

## The proxy and the harness cycle

`scripts/lib/fixtures/commitDropProxy.ts` is a TCP proxy for the live cases and the demo. It forwards every
byte, reads the client's messages, and closes the client socket at the first reply byte after a
simple-query `COMMIT`. Its `close()` also cuts a link before the COMMIT. It reads plain TCP only, so
the client uses `ssl: false`. The live cases start it on a free port. `bun run demo:commit-drop`
starts it on 54098 in front of the demo server. It lives in `scripts/lib/` so a script can use it.

Its ClickHouse mode takes `clickhouseWriteWatcher` in place of the COMMIT reader. It reads each HTTP
request and drops the answer to one whose URL holds `wait_end_of_query=1`. The app sends that
setting with every ClickHouse write and with no read. `bun run demo:commit-drop -- --clickhouse`
starts it on 58098 in front of the ClickHouse demo.

`scripts/harness/postgresql/driverChecks.ts` runs the cycle through the adapters: connect, read,
write, roll back and cancel. It also commits a write through the write executor and applies a grid
change through the mutation executor. It reads `HARNESS_POSTGRESQL_HOST`, `HARNESS_POSTGRESQL_PORT`
(default 25433), `HARNESS_POSTGRESQL_DATABASE`, `HARNESS_POSTGRESQL_USER`,
`HARNESS_POSTGRESQL_PASSWORD`, `HARNESS_POSTGRESQL_CA` for verified TLS, and
`HARNESS_POSTGRESQL_REQUIRED`. Without a server, a user or a password it skips, and with
`HARNESS_POSTGRESQL_REQUIRED=1` it fails. The PostgreSQL harness runs it, so a packaged binary
proves the driver cycle as well as the parser. See [postgresql-parser](postgresql-parser.md) for the
harness and [testing-fixtures](../guides/testing-fixtures.md) for the fixture.

## How to change the common things

- **A new session setting for every run:** add it to the `set_config` list of `beginRunSession`, and
  keep it transaction-local. Add it to `local: false` runs only when a command needs it.
- **A new TLS mode:** change `PostgresTlsMode` and `postgresTlsOptions`, then the profile form and
  `postgresqlTls.unit.test.ts`.
- **A new `pg` version:** run `driverContract.integration.test.ts` and `postgresqlDriver.unit.test.ts`, because the
  cursor budget wraps a method of `pg-cursor` and the collector depends on how `pg` keeps rows.

## Related

[postgresql-result](postgresql-result.md), [postgresql-reads](postgresql-reads.md),
[postgresql-leases](postgresql-leases.md), [postgresql-parser](postgresql-parser.md),
[providers](providers.md).
