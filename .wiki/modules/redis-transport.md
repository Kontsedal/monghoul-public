---
title: The Redis transport (the RESP codec, one connection, the result types and the fixtures)
type: module
covers:
  - src/sidecar/providers/redis/client/redisReplies.ts @3f0f463397cb
  - src/sidecar/providers/redis/client/redisConnection.ts @f45ce79c8782
  - src/sidecar/providers/redis/client/redisErrors.ts @d6ddfaf4c07a
  - src/sidecar/providers/redis/run/redisResultSchema.ts @07f0526eeac6
  - src/sidecar/providers/profile/secretText.ts @d954da974dd9
  - src/sidecar/providers/assistant/resultProjection.ts @80590f93d566
  - src/sidecar/providers/command/commandProviders.ts @5b22673384a0
  - src/sidecar/providers/command/commandProviderTable.ts @902c89221f54
  - src/sidecar/providers/command/redisCommandAdapter.ts @14289bd6aba8
  - src/sidecar/providers/command/commandRedaction.ts @8ce9bfd3c550
  - src/shared/providers/command/commandRequest.ts @9b5e6eeea51b
  - src/shared/providers/tabular.ts @bd1b1878f842
  - src/shared/providers/redis/redisReply.ts @0967e1db0280
  - src/shared/providers/redis/redisResult.ts @78bad94239bc
  - scripts/harness/redis/harness.ts @94b4ddb539e6
  - scripts/harness/redis/checks.ts @0dacc9e471e7
  - scripts/harness/redis/run-harness.sh @8be64082d7eb
  - scripts/harness/redis/reply-server.ts @3ea8f73d43b4
  - scripts/fixtures/redis-native-server.sh @f7c577112c76
  - scripts/lib/demoSeeds/redisDemo.ts @6c78f36ce957
  - docker/docker-compose.redis-test.yml @a37d59512990
  - docker/redis/start.sh @09ee14707a8e
  - tests/helpers/app/testKeyValueProvider.ts @05fb1c820f80
  - src/sidecar/providers/__tests__/engineLists.unit.test.ts @3b8aec20eb68
  - scripts/lib/fixtures/redisFixtureControl.ts @26b974ad4fe3
edges:
  - {type: uses, target: redis.md}
  - {type: uses, target: redis-connections.md}
  - {type: uses, target: redis-console.md}
  - {type: uses, target: operation-logs.md}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/client/__tests__/redisReplies.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/client/redisConnection.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/client/redisTunnel.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/run/__tests__/redisResultSchema.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/assistant/__tests__/resultProjection.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/__tests__/commandDispatchAudit.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/testKeyValueProvider.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/redisDemo.integration.test.ts}
last_verified: 2026-12-24
confidence: high
---

# The Redis transport

Redis is a key-value store with no SQL. The app talks to it with its own client over `node:net` and
`node:tls`, with no driver, so that no byte and no digit of a reply changes. This page covers the
reply codec, one connection, the result types, the command provider table, the test fixture, the
Redis harness and the demo server. Read it before you change how a reply is read, a command is sent
or a result is stored. The pool is on [redis-connections](redis-connections.md).

The trap: one connection answers its replies in the order of its commands. A command that changes
how the connection answers would give each later reply to the wrong command.

## Where the code is

| File | What it holds |
|---|---|
| `redis/client/redisReplies.ts` | `RespReader`, `RedisReply`, `RespLimits`, `RespKeep`, `encodeCommand`. |
| `redis/client/redisConnection.ts`, `redis/client/redisErrors.ts` | `RedisConnection` and the three errors. |
| `redis/run/redisResultSchema.ts` | `decodeRedisResult`, the strict schema, `fitsStoredDepth`. |
| `assistant/resultProjection.ts` | `projectRedisResult`, an assistant's answer. |
| `command/commandProviders.ts` | The adapter's shape and `CommandRun`. The table is beside it. |
| `command/redisCommandAdapter.ts` | Redis's adapter and `redisRequestSchema`. |
| `command/commandRedaction.ts` | What a log keeps of a command text. |
| `src/shared/providers/` | `tabular.ts`, `redis/redisReply.ts`, `redis/redisResult.ts`. |
| `src/shared/providers/command/commandRequest.ts` | `CommandRequest`, `CommandProviderId`. |
| `scripts/harness/redis/` | The Redis harness, its checks and its runner. |
| `docker/docker-compose.redis-test.yml`, `docker/redis/` | The test fixture. |
| `scripts/lib/demoSeeds/redisDemo.ts` | The demo server's seed and its check. |

The paths with no `src/` or `scripts/` at the start are under `src/sidecar/providers/`.

## The reply codec

`RespReader` reads RESP2 and RESP3 into `RedisReply`, a tagged tree. The file opens no socket.

- A string is bytes (`Uint8Array`): a simple string, a blob string, an error and a verbatim
  string's text. A key or a value with `\x00`, `\xff` or invalid UTF-8 stays as the server sent it.
- A number is its text: an integer, a double (`inf`, `-inf` and `nan` too) and a big number. The
  codec parses no number, so a counter past 2^53 keeps each digit.
- RESP2's null bulk string and null array, and RESP3's null, are one `null` reply.
- An attribute stays on the reply after it. A container takes the attribute when it opens, so the
  attribute does not land on the container's first item. Two attributes in a row merge.
- The reader is incremental. Open containers wait on a stack, so the reader reads a reply that
  comes in many chunks one time. A loop closes the containers, so a deep reply needs no deep stack.
- A length over 512 MiB, or a byte that starts no RESP type, throws `RespProtocolError`.
- One top-level reply has three bounds (`DEFAULT_RESP_LIMITS`): 64 MiB on the wire, 1,000,000
  values, and 64 KiB for a line that is no blob. The reader checks a length or a count before it
  keeps the bytes. Past a bound it throws `RespLimitError`, so the sidecar keeps its memory.
- The keep mode (`RespKeep`) cuts a large reply inside these bounds and says where, in `cutBy`
  and `cut`. The console reads in this mode. See [redis-console](redis-console.md).

## One connection

`RedisConnection.open` dials TCP or TLS, then sends `HELLO 3` with `AUTH` and `SETNAME`.

- A server that answers NOPROTO gets `HELLO 2`. A server or a proxy that answers "unknown
  command" gets `AUTH` and `CLIENT SETNAME`, and the connection speaks RESP2.
- `AUTH` goes out when a user or a password is set. A user with an empty password sends
  `AUTH user ''`. Without it, such a user would connect as `default`, which can write on a stock
  server. A password with no user is the `default` user's.
- One deadline, `connectTimeoutMs`, covers the socket, TLS and HELLO. A signal that was stopped
  before the open ends it at once.
- `send` answers each reply in the order of the commands, an error reply included. Several
  commands may wait at once. `call` throws an error reply as `RedisServerError`.
- `pipeline` sends several commands in one write, so no other caller's command comes between them.
- `send` and `pipeline` encode the command before they add a waiter. An argument that does not
  encode leaves no waiter that would take the next reply.
- The connection drops a push frame, which answers no command. No connection of the app subscribes.
  A reply that no command asked for is a protocol failure.
- `send` refuses SUBSCRIBE, PSUBSCRIBE, SSUBSCRIBE, the three UNSUBSCRIBE forms, MONITOR, RESET and
  CLIENT REPLY with `RedisRefusedCommandError`, and sends no byte. A refused command in a pipeline
  refuses the whole pipeline.
- `close` ends the socket at once. Each waiting command fails with `RedisConnectionError`.
- A reply that the keep mode ends early, by items, bytes or depth, is the last reply the connection
  reads. The connection ends `closed`. After a `value-limit` cut the reader skips the rest of the
  string and goes on.

## TLS and keepalive

- TLS checks the certificate against the saved host (`serverName`), not the address the socket
  dials. A connection through an SSH tunnel's local port still checks the server's own name.
- A saved host that is an address sends no SNI. The check covers it too.
- `tls.skipHostCheck` skips the check that the certificate names the saved host. The CA still
  verifies the chain. With the system CAs, any certificate that a public CA signed passes.
- TCP keepalive is on, with `REDIS_KEEPALIVE_MS` (15 s) before the first probe. The operating
  system sets the probes. On Linux and macOS it finds a dead peer after about 10 minutes, so a
  read on a long-lived connection needs its own deadline.

## The errors

- `RedisServerError` is an error reply, with its `prefix` such as `ERR`, `WRONGTYPE` or `NOPERM`.
  The connection stays usable. A first word that is not upper-case letters gives the prefix `ERR`.
- `RedisConnectionError` says the connection is gone. Its `failure` is `connect`, `timeout`,
  `tls`, `closed`, `protocol` or `limit`.
- Each message passes `hideSecrets` with the password, so a WRONGPASS that echoes it keeps none.
- A reply past a bound fails its own command with `limit`. The commands behind it fail with
  `closed` and `bystander: true`, so a caller can send them again on a new connection.

## The shared result types

A Redis result fills the grid and the MCP envelope of a SQL result, but it is no `SqlResult`.

- `TabularPayload`, `SqlColumn`, `SqlCell`, `columnSignature`, `columnSignatureKey` and
  `sqlValueBytes` live in `tabular.ts`, which imports nothing. `sql/sqlResult.ts` re-exports them,
  and the `Sql` names stay. `SQL_RESULT_VERSION` and `tabularOf` stay SQL's.
- `RedisReplyJson` is `RedisReply` with each byte string as `{base64, size}`, and the same kind
  names. A byte string whose base64 holds fewer bytes than its size was cut (`redisBytesCut`).
- A container that the item cap cut carries `cut: {kept, total}`. A marker item at the end would
  break a map's pairs.
- `RedisResult` (version 1) shares `SqlResult`'s envelope fields, so a reader of the status, the
  error message or `rowsWithheld` needs no switch.
- A `RedisResult` holds the `reply`, an optional `table` for the grid, its `completeness` and a
  `RedisError` with the server's prefix. The `reply` is the truth. The `table` is a view of it.
- `projectRedisResult` builds an assistant's answer with no `table`, and that is no cut. Its
  rules over the MCP budget are on [redis-ai-access](redis-ai-access.md).

## The stored result and the tab row

`decodeRedisResult` reads `tab_results.result` of a `redis` tab. It writes nothing.

- No row is no result. Another version reads as `{ unavailable: 'version' }`. A row of another
  provider or shape reads as `{ unavailable: 'invalid' }`.
- The schema is strict. A byte string is canonical base64 of at most `size` bytes. A number is
  its text, by the reply reader's own patterns. A container's `cut.kept` equals its item count.
  The `table` takes the neutral columns of the format `redis-text` and hex bytes cells.
- The decoder checks the nesting with no recursion before the schema runs. `REDIS_STORED_DEPTH` is
  256 JSON levels: 127 nested arrays or 84 nested maps.
- The executor runs `fitsStoredDepth` before it stores. `depth-limit` is the completeness reason
  of a reply it cut by depth.
- A stored result of another engine reads as invalid. The tab row is on [workspace](workspace.md).

## The command provider table

A command engine has no SQL text, offsets, bound parameters, session or script, so it does not
join the SQL table.

- An adapter holds the provider ID, the display name, the request schema and an optional
  `CommandRun`. The run holds a synchronous `plan`, the policy, the review's reasons and change
  text, the run profile, the run and the receipt.
- The runtime builds `commandProviders` beside `sqlProviders` (`createCommandProviderTable`). Two
  adapters for one provider throw.
- `redisCommandAdaptersOf` gives the table Redis's adapter when the registry holds Redis. The
  adapter has no `run` when the table is built with no run deps.
- `redisRequestSchema` is strict. The text is at most `COMMAND_TEXT_BYTES` (1 MiB) of UTF-8, the
  database is an index as a Redis tab stores it, and the schema takes no SQL field.
- `commandDispatchAudit.unit.test.ts` holds that the command run path names no provider ID. The path
  is the table, the review store, the logs and the MCP trail.
- The run is on [redis-console](redis-console.md), the review on [redis-writes](redis-writes.md).

## The command request in the logs

- A log row and an assistant's trail keep a command request's text through `redactCommandText`.
- Redis's redaction is `redactRedisText`, by position. An engine with no redaction keeps the byte
  count only, such as `<18 bytes>` for `AUTH admin hunter2`. SQL's rules would keep the password.
- `nativeRequestSchema` takes the command request strictly, with no `parameters`. The logs
  service picks the arm by the request's `kind`, so a bound value is a SQL request's only.
- `commandSecrets` gives the tokens of a console line, the first too, of 2 to 1,024 characters. The
  log hides them in a run's error message, because a server can echo an argument.
- `withoutEchoedArgs` cuts Redis's echo of an unknown command's arguments, because Redis cuts a
  long argument there and `hideSecrets` cannot match it. See [operation-logs](operation-logs.md).

## The key-value test engine

`tests/helpers/app/testKeyValueProvider.ts` is a command engine with no Redis (`kv-test`). It proves
that the command path works for an engine that is not Redis.

- It is an in-memory store with `SCAN`, `GET`, `SET` and `FLUSHDB`. It refuses any other command.
- A test gives its adapter to `createTestApp` through `commandAdapters`. Its executor registers on
  the runtime's coordinator, so a run goes through the app's coordinator, receipts model and log.
- Its result is a `RedisResult`. The log keeps the request's byte count only.
- No production registry holds it. Only `commandRequest.ts` and the log's request schema name it.

## The engine list audit

`src/sidecar/providers/__tests__/engineLists.unit.test.ts` finds each source file that names two of
the three SQL engines and not Redis, as a quoted ID or as a `*_PROVIDER_ID` constant. A new engine
must join many such lists, and a missed one shows no error, so the test makes each list a decision.

- Each such file has a verdict in `AUDIT`: the SQL engines' own with a reason, or the work that
  joins Redis to it. A new file with such a list fails until it has a verdict.
- A listed file that names Redis, or does not name the two engines, fails until its entry goes.

## The test fixture

`docker/docker-compose.redis-test.yml` (project `monghoul-rdtest`) runs Redis 7.4.12, Redis 8.10.3 and
Valkey 8.1.11, pinned by digest, with an SSH server. `bun run test:redis:up` starts it and
`bun run test:redis` runs the integration suites.

- The plain ports are 26374, 26380 and 26390 on the loopback. Each TLS port is one higher.
- `docker/redis/start.sh` starts a server, runs the seed files through the CLI, and writes the
  seed hash to database 15. The health check reads that key.
- Before that write, the script checks facts, because the CLI's log does not mark each error. The facts are the
  key count of database 0, 200,000 keys in database 1, and the stream's two groups.
- The shared seed is `tests/fixtures/redis/seed.redis`. Database 0 holds a key of each type,
  binary keys, a 1.1 MB string and a hash of 100,000 fields. Database 1 holds 200,000 keys.
- Each server's own seed adds what only it has: hash field TTL on Redis 7.4 and 8, JSON on Redis
  8 and Valkey, and a vector set on Redis 8.
- The servers start with no image entrypoint, so Redis 8 and Valkey load their JSON module by
  `--loadmodule`. The DEBUG command is on, for the harness's RESP3 type check.
- Redis 8 asks each TLS client for a certificate, which is the mutual TLS case.
- The ACL users are `default` and `monghoul_` with `admin`, `writer`, `reader`, `readonly` and
  `scoped`. The readonly user's keys are read only. The scoped user reaches `app:*` keys only.

## The Redis harness

The harness proves that the client works from the compiled binary, with no `node_modules`.

- **Build it.** `bun run scripts/release/build-server.ts --redis-harness <target>` writes to
  `out/harness/redis/`.
- **Run it.** Set `HARNESS_REDIS_REQUIRED=1`, `HARNESS_REDIS_USER`, `HARNESS_REDIS_PASSWORD`,
  `HARNESS_REDIS_READER_USER` and `HARNESS_REDIS_READER_PASSWORD`. Then run
  `bash scripts/harness/redis/run-harness.sh <binary>`. `HARNESS_REDIS_PORT` is 26380 by default.
  The header of `checks.ts` lists the other variables.
- The runner passes a run only with the completion line and the exact count of PASS lines: 13
  plain, 14 with `HARNESS_REDIS_CA` and `HARNESS_REDIS_TLS_PORT`, 15 with `HARNESS_REDIS_OTHER_CA`
  too.
- Before the run, the runner scans the binary for the fixtures' credential markers and TLS key
  lines. The scan fails closed when the ClickHouse, PostgreSQL or Redis server key is missing.
- Windows CI has no Redis server, so the harness runs against
  `scripts/harness/redis/reply-server.ts`. It answers with Redis 8's recorded bytes, and cannot
  show mutual TLS or the HELLO fallbacks.
- macOS CI runs `scripts/fixtures/redis-native-server.sh`, and its `tls` file sets the count to 15 or 13.
  An arm64 runner takes Homebrew's Redis, and an Intel one builds the pinned source.
- A `CLIENT KILL` waits behind a command that holds the server, and the server finishes that
  command. So Stop's text says that the server may finish a slow command.
- The reader user gets NOPERM for `CONFIG GET databases`, so the database count has a fallback.

## The demo server

- `redis-demo` in `docker/docker-compose.demo.yml` is Redis 8.10.3 on `127.0.0.1:56399`, with no TLS and
  no saves. Its admin is `monghoul_demo` and its reader is `demo_reader`. `default` is off.
- The service names no `--loadmodule`: the image loads JSON, and a second load stops the server.
- `seedRedisDemo` seeds it over the app's `RedisConnection`. It runs `FLUSHDB` on databases 0 and
  1 only, then writes 327 keys in db0 and 1,200 keys in db1 (`REDIS_DEMO_KEYS`).
- `checkRedisDemo` reads the marker `demo:info` and samples of the seed, and fails on a stray
  database. `scripts/fixtures/seed-demo.ts` runs both.
- `redisDemo.integration.test.ts` starts a private container from the service's own image and command, and
  removes it after. It runs each fenced line of the guide's "Redis demo server" section
  (`.wiki/guides/demo-queries-redis.md`) through the app's console.

## How to change the common things

- **Refuse one more command on the wire.** Add its name to `REFUSED` in `redisConnection.ts`. A
  two-word command needs a case in `refusedCommand`, as CLIENT REPLY has.
- **Add a field to `RedisResult`.** Add it to `redisResult.ts` and to `strictResultSchema` in
  `redisResultSchema.ts`. A stored row with a field the schema does not list reads as invalid.
- **Add a command engine.** Add its ID to `CommandProviderId`, and add its adapter in
  `createCommandProviderTable`. Add its redaction to `REDACTIONS` in `commandRedaction.ts`, or its
  log rows keep a byte count only.
- **Change the fixture's seed.** Edit the seed file and the key count in the compose file's
  entrypoint. Then run `bun run test:redis:down` and `bun run test:redis:up`.

## Not built

The runner has no check that the binary is newer than the source. CI runs the binary in a folder of
its own, with no source beside it.

## Related

- [redis](redis.md): the map of the Redis pages
- [redis-connections](redis-connections.md): the profile, the endpoint, the pool, Stop
- [redis-console](redis-console.md): the tokenizer, the command table, the run
