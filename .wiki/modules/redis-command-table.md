---
title: The Redis command table (the tokenizer, the table, the classifier, the plan)
type: module
covers:
  - src/shared/providers/redis/redisTokens.ts @72d8999a41ca
  - src/shared/providers/redis/redisCommandTable.ts @c72b25516da5
  - src/shared/providers/redis/redisCommandData.ts @a1380d8c8a43
  - src/shared/providers/redis/redisCommandRefusals.ts @a87afae93cdf
  - src/shared/providers/redis/redisCommandTypes.ts @cb89433eba46
  - src/shared/providers/redis/redisCommandKeys.ts @606655135b67
  - src/shared/providers/redis/redisClassify.ts @e02fdf639fe8
  - src/shared/providers/redis/redisStatements.ts @6922ba070899
  - src/shared/providers/redis/redisRedactionMarks.ts @ef36ad6c13af
  - src/sidecar/providers/redis/run/redisCommandPlan.ts @fe25b73c0645
  - src/sidecar/providers/redis/run/redisServerCommands.ts @4605fdc69c22
  - src/sidecar/providers/redis/run/redisRunAdjust.ts @a0df6b829cfd
  - src/sidecar/providers/redis/run/redisRedaction.ts @c1d40e14a373
  - src/sidecar/providers/command/commandRedaction.ts @8ce9bfd3c550
edges:
  - {type: uses, target: redis.md}
  - {type: uses, target: redis-console.md}
  - {type: uses, target: redis-writes.md}
  - {type: uses, target: redis-transport.md}
  - {type: tested-by, target: ../../src/shared/providers/redis/__tests__/redisTokens.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/redis/__tests__/redisCommandTable.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/redis/__tests__/redisClassify.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/run/__tests__/redisCommandPlan.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/run/__tests__/redisServerCommands.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/run/__tests__/redisRunAdjust.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/run/__tests__/redisRedaction.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/redis/__tests__/redisStatements.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/run/redisConsoleParse.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/run/redisCommandTable.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The Redis command table

This page covers how a console text becomes a command the app can class. It covers the tokenizer, the
command table, the classifier and the plan of a text. It also covers the check against the server's
own list and the form a stored copy of a command takes. The run of a planned text is on
[redis-console](redis-console.md). Read it before you add, refuse or mark a command.

The trap: a key or a value can be any word, `COUNT`, `STORE` or `DB` too. Code that reads an
option must walk the arguments word by word from the command's name. It must not search for the
word.

## Where the code is

| File | What it holds |
|---|---|
| `src/shared/providers/redis/redisTokens.ts` | `tokenizeRedisText`: a text as redis-cli reads it. Pure. |
| `src/shared/providers/redis/redisCommandData.ts` | `REDIS_COMMAND_ROWS`: the commands the console runs, one a row. |
| `src/shared/providers/redis/redisCommandRefusals.ts` | The refused commands and the refused containers, with reasons. |
| `src/shared/providers/redis/redisCommandTable.ts` | `lookupRedisCommand`, `REDIS_REFUSAL_WORDS`, `isRedisTableWord`. |
| `src/shared/providers/redis/redisCommandKeys.ts` | `redisKeyPositions`: the places of a command's keys. |
| `src/shared/providers/redis/redisClassify.ts` | `classifyRedisCommand`: one command's class, keys and marks. |
| `src/shared/providers/redis/redisStatements.ts` | `redisStatements` and `pickRedisStatement`: the statements of a text. |
| `src/sidecar/providers/redis/run/redisCommandPlan.ts` | `planRedisText` and `checkPlanAgainstServer`. |
| `src/sidecar/providers/redis/run/redisServerCommands.ts` | The server's `COMMAND` list, its cache and `redisServerKeys`. |
| `src/sidecar/providers/redis/run/redisRedaction.ts` | `redactRedisText`, `hideConfigSecrets`, `redisCredentialLines`. |
| `src/sidecar/providers/command/commandRedaction.ts` | `commandSecrets` and `redactCommandText` for each command engine. |

The tokenizer, the table and the classifier are in `shared`, so the console's editor in the
client reads the same rules as the sidecar.

## The tokenizer

`tokenizeRedisText` reads each line as redis-cli's `sdssplitargs` does.

- White space before an argument is space, tab, LF, CR, VT or FF.
- A bare word ends at a space, a tab, an LF or a CR. It has no escapes.
- A quote inside a word starts a quoted part, and that part ends the argument.
- Double quotes take `\xHH`, `\n`, `\r`, `\t`, `\a` and `\b`. A backslash before any other
  character keeps that character.
- Single quotes take `\'` only.
- A closing quote needs white space or the end of the line after it. An open quote is an error.
- Text over U+007F is its UTF-8 bytes.
- A literal U+0000 is an error, because redis-cli ends a line at NUL. A lone surrogate is an
  error, because UTF-8 cannot hold half a pair.
- Each line starts clean, so a line break in quotes leaves the quote open.
- A line holds its UTF-16 `start` and `end`, and an error holds its `at`, for the editor's marks.
- `redisCliQuote` writes a byte string that the tokenizer reads back to the same bytes.

## The command table

- A row of `REDIS_COMMAND_ROWS` is the name, the class `read` or `write`, the key rule and the
  marks. The key rule is the server's `first, last, step`, or a rule for a command with movable
  keys.
- The marks are `slow`, `blocking`, `allowAdmin` and `byArgs` (`redisCommandTypes.ts`).
- `allowAdmin` marks each row that the servers flag `admin` or put in `@dangerous`. This holds for
  a write such as SORT or RESTORE too.
- `redisCommandRefusals.ts` holds each refused command with its reason. A subcommand of CLIENT,
  CLUSTER, FUNCTION, MODULE or SCRIPT that no row holds takes its container's reason.
- `lookupRedisCommand` reads a name as bytes with an ASCII-only fold to upper case. A name with a
  byte over 0x7F is no command.
- A container's subcommand is the second word, such as `CONFIG GET`. A module command is its flat
  name, such as `JSON.GET`.
- A command in neither list is `unknown`, and the app sends nothing.
- The words of each reason are in `REDIS_REFUSAL_WORDS`. They name no argument the user typed,
  because an argument can be a password.
- `isRedisTableWord` says whether the table knows a first word. A log names a first word only
  when it is a table word, because any other first word may be a secret.
- The class decides whether a read-only profile runs the command. It refuses a `write` before the
  app opens a connection. See [redis-writes](redis-writes.md#when-a-write-may-run).

## The places of a command's keys

- `redisKeyPositions` gives a command's key places from its key rule.
- It walks `STREAMS`, SORT's `STORE`, GEORADIUS's `STORE` and a key count word by word.
  XREADGROUP's `CLAIM` option is walked too.
- A key count past the arguments is cut to the arguments first. A typed `ZUNION 999999999 k` then
  builds no huge list.
- `redisServerKeys` asks the server with `COMMAND GETKEYS`, which does not run the command. The
  write review on [redis-writes](redis-writes.md) uses it.

## The classifier

`classifyRedisCommand` gives one command's table name, class, keys and marks, or its refusal. It
does not rewrite an argument. The arguments decide these things:

- SORT is a write only with `STORE`. With no `STORE` it is a slow read.
- `MEMORY USAGE` takes `SAMPLES` from 1 to 50, written as the server writes a number.
- A `DB` word after COPY's destination reaches another database, so the classifier refuses it.
- SRANDMEMBER, HRANDFIELD and ZRANDMEMBER take a negative count down to -10,000
  (`RANDOM_COUNT_LIMIT`). A negative count repeats members, so the server would build that many
  replies from any key.
- `LRANGE`, `ZRANGE` and `ZREVRANGE` of `0 -1` read a whole key, so they are `slow`. ZRANGE with
  `BYSCORE` or `BYLEX` is not.
- A `COUNT` over 5,000 on SCAN, HSCAN, SSCAN or ZSCAN is an adjustment (`count-cap`). The bound is
  `RD_SCAN_COUNT.max`.
- A blocking command's time is an adjustment (`block-time`). XREAD and XREADGROUP block only with
  `BLOCK` before `STREAMS`.

`applyAdjustments` (`src/sidecar/providers/redis/run/redisRunAdjust.ts`) makes each adjustment in what
the run sends, and says so in a notice:

- A `COUNT` over the bound is sent as 5,000 (`count-cut`).
- A block time is at most the time left of the limit less 500 ms, and at least 1 ms
  (`block-cut`). The server's own empty answer then comes before the deadline.
- A time of `0` waits with no end, so it becomes that time. `BLOCK` is in ms, and a pop's time
  is in seconds.
- A time that is not a number is left for the server's own error.
- A command that reads a whole key adds the `slow-read` notice one time for a run.

## The plan of a text

`planRedisText(text)` is synchronous, so a refused line does not wait for the network.

- A plan is one command, or one MULTI block: MULTI, one or more commands, EXEC, and nothing after.
- Two commands outside a block are refused with "Run one command at a time, or put them in a
  MULTI ... EXEC block."
- These blocks are refused: a block with no command, an argument on MULTI or EXEC, a second MULTI
  or EXEC inside, and a command inside that waits with its arguments. DISCARD is a refused command.
- One refused command refuses the block.
- The block's class is `write` when one of its commands is a write.
- A write plans as a write: every caller of `planRedisText` runs writes.
- A plan's facts are the class, the command name and `destructive`. `destructive` is true for a
  write whose arguments alone give a review reason (`redisReviewStatic`).
- A bad line is refused by its number and the tokenizer's error. The plan does not put the text
  in the refusal, because the text can hold a password.

## The statements of a text

- `redisStatements` makes one statement of each command line. A MULTI line and the lines through
  its EXEC are one statement. A MULTI with no EXEC runs to the end of the text.
- `pickRedisStatement` picks what a Run sends. With a selection, it is the selection, or nothing
  when the selection holds no command. With no selection, it is the statement under the caret.
- The Run route and the editor's marks both use these two functions, so the editor marks what the
  route runs.

## The check against the server

- `parseServerCommands` reads a bare `COMMAND` reply in RESP3 or RESP2, with each container's
  subcommands. It skips a row of another shape.
- `checkAgainstServer` refuses a command the server does not know, a read the server flags
  `write`, and an admin command that has no `allowAdmin`. SORT is not refused as a read, because
  it has `byArgs`.
- In a block it also refuses a command the server flags `no_multi`, and one flagged `blocking`
  that waits with its arguments. XREAD with no `BLOCK` runs in a block.
- A server with no subcommands in its list (6.2) gives a subcommand its container's entry. The
  container's admin flag then refuses a write subcommand and lets a read subcommand such as
  `CLIENT INFO` pass.
- With no list, the table decides alone. A server or a proxy that refuses `COMMAND` gives no list.
- `checkPlanAgainstServer` is the step the run calls before the send.
- `RedisServerCommandsCache` reads `COMMAND` one time for a profile revision and shares the read
  with each caller that asks during it. It keeps 32 lists.
- A failed read keeps nothing. A `RedisConnectionError` fails the caller too, so a run against a
  server that is down does not connect a second time.

## The stored form of a command

`redactRedisText` is Redis's entry in `REDACTIONS` (`commandRedaction.ts`). The log's row, an
assistant's trail and the review card keep this form:

- one line for each command;
- a known name in upper case, and an unknown name as `<N bytes>`, because a pasted password reads
  as a name;
- a key quoted as redis-cli reads it, cut at 256 bytes with `<+N bytes>` for the rest;
- a credential as `<hidden>`: AUTH, `HELLO ... AUTH`, MIGRATE's `AUTH` and `AUTH2`, ACL SETUSER's
  password rules, and `CONFIG SET` of a secret name;
- each other argument as `<N bytes>`.

Other rules of the same files:

- A text the tokenizer cannot read keeps its byte count only.
- `hasHiddenRedisParts` (`redisRedactionMarks.ts`) finds the three marks in a stored text.
- `hideConfigSecrets` writes "hidden by Monghoul" over a secret's value in a `CONFIG GET` reply.
  The names are `requirepass`, `masterauth`, `masteruser`, the two TLS key passwords, and Valkey's
  `primaryauth` and `primaryuser`.
- `redisCredentialLines` gives the lines of a text that send a credential. A line that does not
  parse counts. It reads a quoted word of a broken line as itself. It also finds
  `SENTINEL SET <master> auth-pass` and `sentinel-pass`, which the command table does not hold.

## The secrets of a command

`commandSecrets(providerId, text)` gives the words that a run's error message must not show,
because a server can echo an argument in its error.

- Redis's list is each argument of two or more characters as the server reads it, decoded. So
  `"\x70assword"` is hidden as `password`.
- The list also holds the guess of `guessedSecrets`, which splits on blanks and knows no escape.
  A line the tokenizer cannot read keeps the guess only.
- An argument over 1,024 characters (`SECRET_CHARS`) is not held. It is a value, the server echoes
  it cut, and a held secret of 1 MiB makes each scrub take seconds.
- A secret with CR or LF is held with spaces too, because the server writes them as spaces.

## The table against real servers

- `tests/fixtures/redis/command-snapshot-redis74.json`, `command-snapshot-redis8.json` and
  `command-snapshot-valkey8.json` hold each fixture server's bare `COMMAND`.
- The unit test (`src/shared/providers/redis/__tests__/redisCommandTable.unit.test.ts`) checks the table against
  the three snapshots with no server. Each name is real. No read is a command the server flags
  `write`. Each read the server flags `admin` or `@dangerous` has `allowAdmin`. Each fixed key
  range is the server's. Each `blocking` command has its time place.
- RedisJSON on Redis 8 reports the first key of `JSON.MGET` only. The test knows this difference.
- `tests/fixtures/redis/command-gaps.json` records the commands a server lists that the table
  does not hold, so a new command shows in review.
- The live test (`tests/integration/providers/redis/run/redisCommandTable.integration.test.ts`) checks each
  snapshot against its server. It also checks `COMMAND GETKEYS` against the table's key places
  for one sample of each command with movable keys.
- `tests/integration/providers/redis/run/redisConsoleParse.integration.test.ts` sends each quoted form as SET and
  reads it back with GET, on RESP3 and RESP2. It also gives lines to each server's redis-cli or
  valkey-cli as `RPUSH` and compares the stored list with the tokenizer's arguments.

## How to change the common things

- **Add a command the console runs.** Add a row to `REDIS_COMMAND_ROWS` with the server's key
  range. Add `allowAdmin` when a server flags the command `admin` or `@dangerous`. Run the unit
  test: it names a wrong range or a missing mark.
- **Refuse a command.** Add a row to `REDIS_REFUSED_ROWS` with a `RedisRefusalCode`. For a new
  reason, add the code to `redisCommandTypes.ts` and its words to `REDIS_REFUSAL_WORDS`. The
  words must name no argument.
- **Add a rule that reads an argument.** Put it in `classifyRedisCommand` and walk the options
  from the command's name, as `countOverBound` and `blockOptionAt` do.
- **Record the snapshots again.** Run the live table test with `MONGHOUL_RD_RECORD=1`. It writes
  the snapshots and `command-gaps.json`. Format them with Biome, because the tests compare the
  parsed JSON.
- **Hide one more credential.** Add its place to `redactRedisText` and to `redisCredentialLines`
  in `redisRedaction.ts`, and a case to `redisRedaction.unit.test.ts`.

## Related

- [redis](redis.md): the map of the Redis pages
- [redis-console](redis-console.md): the run of a planned text, and the console in the client
- [redis-writes](redis-writes.md): what a console write asks the user
- [redis-transport](redis-transport.md): the RESP codec and the command provider table
- [redis-ai-access](redis-ai-access.md): an assistant's commands, and the masked text it reads
