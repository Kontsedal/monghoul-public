---
title: ClickHouse transport (the HTTP request, the contexts and Test Connection)
type: module
covers:
  - src/sidecar/providers/clickhouse/client/clickhouseHttp.ts @1765c51f9082
  - src/sidecar/providers/clickhouse/client/clickhouseRows.ts @4df2dfe23560
  - src/sidecar/providers/clickhouse/client/clickhouseErrors.ts @63d4be0a73fe
  - src/sidecar/providers/clickhouse/client/clickhouseContexts.ts @a9f0fdbe8299
  - src/sidecar/providers/clickhouse/client/clickhouseTest.ts @8f88906c9835
  - src/sidecar/providers/clickhouse/run/clickhouseSummary.ts @d132839fdcb5
  - src/sidecar/providers/clickhouse/clickhouseProfilesRepository.ts @9c6d49075145
  - src/sidecar/providers/clickhouse/clickhouseConfigSchema.ts @1636507dc232
  - src/sidecar/providers/sql/profile/sqlProfilesRepository.ts @91805cefabce
  - src/sidecar/providers/run/admissionWait.ts @feed2d1ae29f
  - src/shared/providers/clickhouse/clickhouseConfig.ts @74b8963059f0
  - src/shared/providers/clickhouse/clickhouseLimits.ts @e7208d1fa37b
edges:
  - {type: uses, target: clickhouse.md}
  - {type: related, target: postgresql-leases.md}
  - {type: related, target: providers.md}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/client/__tests__/clickhouseTransport.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/client/__tests__/clickhouseRows.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/client/__tests__/clickhouseErrorBody.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/client/__tests__/clickhouseContexts.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/client/__tests__/clickhouseContextsGenerations.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/client/__tests__/clickhouseTest.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/client/clickhouseConnection.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/clickhouseProfileWrites.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# ClickHouse transport

This page covers how the sidecar talks to a ClickHouse server. It holds the HTTP request of a
statement, the byte reader of the answer and the server's errors. It also holds the contexts with
the permits, the probe and the tunnel of a profile, and Test Connection.

The trap: the credentials go in two headers and not in the URL, and a redirect is an error. A
change that follows a redirect sends the password to an endpoint whose TLS identity the app did
not check.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/clickhouse/client/clickhouseHttp.ts` | `sendRequest`, `sendChecked`, `requestUrl`, `tlsOptionsOf`, `serverErrorOf`, `withoutCredentials`. |
| `src/sidecar/providers/clickhouse/client/clickhouseRows.ts` | `readRows`: the byte reader of `JSONCompactEachRowWithNamesAndTypes`, and the exception block. |
| `src/sidecar/providers/clickhouse/client/clickhouseErrors.ts` | `parseServerError`, `CLICKHOUSE_CODES`, `ClickhouseStreamError`. |
| `src/sidecar/providers/clickhouse/client/clickhouseContexts.ts` | `ClickhouseContexts`: generations, permits, the probe, the tunnel, the idle end. |
| `src/sidecar/providers/clickhouse/client/clickhouseTest.ts` | `testClickhouse` and `clickhouseConnectError`. |
| `src/sidecar/providers/clickhouse/clickhouseProfilesRepository.ts` | The profile row codec for `provider_id = 'clickhouse'`. |

## One request

- `sendRequest` sends one POST. The statement goes in the body. The database, the `query_id`, the
  settings and the query parameters go in the URL.
- The user and the password go in the `X-ClickHouse-User` and `X-ClickHouse-Key` headers, as
  UTF-8 bytes (`headerBytes`).
- `redirect: 'error'` refuses a redirect, so the credentials go only to the endpoint whose TLS
  identity was checked. The message says that the server redirected, in place of Bun's
  `UnexpectedRedirect` text.
- Each request carries a `query_id`, a new UUID when the caller has none. A proxy can redirect a
  bare `/` to its web page, as `play.clickhouse.com` does. A read of a `readonly = 1` user can
  have no other URL parameter.
- A query parameter goes as `param_<name>`, apart from the settings, so a settings constraint
  does not drop one.
- An INSERT with a data body puts the statement in the URL parameter `query` and the data in the
  body (`requestUrl`).
- The server parses at most `max_query_size` bytes, 262144 by default. `querySizeSettings` sends
  a larger value for a text near it. The grid's batch stages and the edit capture use it.
- The header timeout runs until the headers arrive: the caller's time, else the profile's connect
  timeout. The caller's signal stops the request and its body at any time.

## TLS

- `tlsOptionsOf` gives Bun's `fetch` the CA file's PEM, or the system CAs when the profile has no
  CA file.
- The identity check names the saved host, also when the request dials a tunnel's 127.0.0.1 port.
  This keeps the check as strong through a tunnel.
- A `verify-ca` profile reads its CA file once a generation (`clickhouseCaPemOf`). The CA text
  goes to no log and no reply.

## The answer and its errors

- The answer gives the status, the query ID, the summary, the exception code and tag, the format,
  the time zone, the server's display name and the body as a stream.
- `serverName` comes from `X-ClickHouse-Server-Display-Name`. Behind a load balancer two requests
  can reach two replicas, and the Cluster Monitor's Kill compares them.
- A status other than 200 reads the server's error (`serverErrorOf`). It keeps 64 KiB of the
  body's head and tail and reads at most 16 MiB. The body can hold rows before the error, and rows
  do not become the message.
- `parseServerError` gives the code, its name, the message and a syntax error's 1-based position.
  It cuts the parser's "Expected one of" list. It keeps at most 4000 characters of a message.
- An answer with no exception code, such as a proxy's 502, keeps the first 200 characters of its
  body in the message. The password and a user name of 3 or more characters are hidden first,
  so no part of a password stays at the end of the cut.
- `withoutCredentials` hides the credentials only in such an answer, because a proxy can echo the
  request's headers. ClickHouse's own text names the user, and the name stays.
- A request with no answer is a `ClickhouseTransportError` with the reason `timeout`, `aborted`,
  `tls` or `network`. A TLS code such as `CERT_HAS_EXPIRED` says "The server's certificate was
  refused".

## The row reader

- `readRows` reads the body as bytes, not as a decoded string. The first line is the names, the
  second the types, then one JSON array a row.
- A string token that is not UTF-8 stays as bytes (`t: 'bytes'`). A leading U+FEFF is part of the
  value. A number token keeps its text and is not parsed.
- An array or object token keeps its exact JSON text. It is `lossy` when a byte in it was not UTF-8.
- A read that fails after its first rows ends the body with an exception block at the start of a
  line. The block is complete only when its footer's length matches, so a message that holds the
  word `__exception__` does not end it.
- The reader keeps at most 1 MiB of an exception block (`MAX_EXCEPTION_BLOCK_BYTES`) and reads a
  longer one as its head.
- A body that breaks with no exception block is a `ClickhouseStreamError` (`STREAM_BROKEN_TEXT`),
  not a complete result. The server closes the connection after a failed read, and the reset can
  drop the block.
- A line's limit counts no line end, also when a CRLF splits between two chunks. A line over the
  limit throws `ClickhouseRowTooLongError`, but a row that the read's window skips (`skip`) is
  dropped unread.

## The contexts

`ClickhouseContexts` owns the requests of each profile generation, as `PostgresqlContexts` owns
PostgreSQL's clients. A generation is one profile between two client-key edits. It holds no
client, because ClickHouse has no session. It holds the SSH tunnel, the CA text, the user's own
`readonly` and the permits.

- **Permits.** `lease` takes one of four permits, or waits in a queue, first in first out. A
  waiter reports its wait to the wait registered under its signal (`admissionWaitOf`). An abort
  of the caller's signal removes it from the queue. The caller gives the permit back with
  `release`, also when the request fails.
- **Outside the queue.** The Cluster Monitor's lease passes `outsideQueue`. It takes no permit and
  counts on its own (`outside`), so it does not wait and the user's four stay four. Its release
  wakes no waiter.
- **The probe.** The first request of a generation reads `getSetting('readonly')` with no setting
  in the URL. A user with `readonly = 1` sends no setting at all. Any other user of a read-only
  profile sends `readonly = 2` (`profileSettings`).
- **The tunnel.** It opens with the first request. Through it the request dials 127.0.0.1 and
  the TLS check names the saved host (`clickhouseEndpointOf`).
- **Failures.** A failed tunnel, CA read or probe is not kept, so the next request tries again.
- **The open row.** The first request of a generation that is not online writes one connection
  log row with its tunnel and connect steps. See [connection-log](connection-log.md).
- **Idle end.** A generation with no request of either kind in flight for 60 s ends
  (`CLICKHOUSE_IDLE_MS`). The tunnel closes and the root shows disconnected.

## Edits, deletes and the shutdown

- A generation keeps the client key it was made from: the host, the port, the user, TLS, SSH, the
  connect timeout and the secrets. A policy edit changes none of them and keeps the generation.
- A target of another client key opens a new generation, also before an edit's floor rises. An older
  revision of another key is stale (`StaleProfileRevisionError`).
- A client-key edit raises the floor. A caller that read an older revision is refused, and the old
  generation ends after its requests return. A waiter of the old generation starts its lease again:
  it goes to the new one, or it is refused when its revision is below the floor.
- A disconnect, a delete and the shutdown end the generation at once. Each request in flight aborts
  through `lease.signal`, and each waiter rejects with `CONNECTION_CANCELLED`.
- `lease.lifecycle` aborts only for these three. A read closes its data request on it, also after a
  user's Stop. A sent write sends its KILL first, because the server writes on when the request
  ends.
- A deleted profile keeps its `refused` and `floors` entries, so a caller that read it before the
  delete is still refused.
- `closeAll` waits up to `CLICKHOUSE_CLOSE_WAIT_MS` (2.5 s) for the requests in flight to give their
  permits back. A sent write holds its permit until its KILL answers, so the KILL keeps its tunnel.
  The runtime closes the contexts in the engine's `closeSteps`, after PostgreSQL's and before the
  SSH tunnels.
- After `closeAll` a new lease rejects with `CONNECTION_CANCELLED`, so no generation opens after the
  shutdown.

## Test Connection

- `testClickhouse` opens its own tunnel and sends one request with the profile's database and no
  setting. The request is `TEST_QUERY`, `SELECT version(), currentUser(), timezone()`. The test
  therefore works for a `readonly = 1` user too.
- It answers the version, the user, the database and the server's time zone. It opens no
  generation, writes no profile row and keeps no secret. The tunnel closes before it answers.
- `clickhouseConnectError` words a refused password (code 516), an unreachable host and a late
  answer. A refused certificate keeps the transport's text.
- An SSH failure and a host-key prompt keep their own error, so the route keeps the host-key code
  in the cause.

## The profiles

- `ClickhouseProfilesRepository` is the SQL codec of `sql/profile/sqlProfilesRepository.ts` for
  `provider_id = 'clickhouse'`. It has ClickHouse's config version and its strict schema
  (`clickhouseConfigSchema.ts`).
- The save rules, the secret intents, the revisions and the session secrets are PostgreSQL's. See
  [providers-profiles](providers-profiles.md).
- The password and the SSH password are envelopes under the same AAD labels as PostgreSQL's. An
  empty password stays empty.

## How to change the common things

- **Send a new header.** Add it in `sendRequest`, and keep the credentials out of `requestUrl`.
  Add a case to `src/sidecar/providers/clickhouse/client/__tests__/clickhouseTransport.unit.test.ts`.
- **Read a new answer header.** Add the field to `ClickhouseAnswer` and read it in `sendRequest`.
- **Change the permits.** Edit `CH_PROFILE_REQUESTS`. The queue and the idle end are in
  `permit` and `giveBack` of `ClickhouseContexts`.
- **Map a new server code.** Add it to `CLICKHOUSE_CODES`, then to `codeOfServer` in
  `clickhouseReads.ts` when it needs a shared code name.

## Related

- [clickhouse](clickhouse.md): the map of the ClickHouse pages
- [clickhouse-reads](clickhouse-reads.md): the reads that use a lease
- [clickhouse-writes](clickhouse-writes.md): the writes that send a KILL on the lifecycle
- [postgresql-leases](postgresql-leases.md): PostgreSQL's contexts
- [providers-generations](providers-generations.md): generations and floors of every engine
