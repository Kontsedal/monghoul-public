---
title: Redis through MCP (reads, commands, writes and an assistant's view of a console)
type: module
covers:
  - src/sidecar/mcp/access/mcpProviderGate.ts @02bc412f46de
  - src/sidecar/mcp/toolInfo/toolCategories.ts @4ea79a4a990c
  - src/sidecar/mcp/instructions.ts @539a4ff4d9fa
  - src/sidecar/mcp/tools/redis/redisTools.ts @4125ba8e2442
  - src/sidecar/mcp/tools/browsing/redisBrowsing.ts @a256025f1a1f
  - src/sidecar/mcp/tools/redis/redisScanKeys.ts @ce212dbc61e3
  - src/sidecar/mcp/tools/redis/redisKeys.ts @2fcf8317bfc5
  - src/sidecar/mcp/tools/redis/redisReadKey.ts @2af7dee75b70
  - src/sidecar/mcp/tools/redis/redisReadValue.ts @51703da1e572
  - src/sidecar/mcp/tools/query/redisQueryExecute.ts @a14ff4fa2a59
  - src/sidecar/mcp/tools/workspace/redisConsoleView.ts @4a278f39615f
  - src/sidecar/mcp/tools/workspace/tabTools.ts @c4d7e400adf3
  - src/sidecar/mcp/tools/workspace/tabReadTools.ts @0a1f1b1ff4ea
  - src/sidecar/mcp/activity/trailEngine.ts @c348322f9c52
  - src/sidecar/providers/redis/assistant/redisApprovals.ts @5d70d313acd3
  - src/sidecar/providers/run/operationResults.ts @1653f0c799a8
  - src/sidecar/providers/assistant/serverWideScope.ts @114693c7bea4
  - src/sidecar/providers/redis/assistant/redisServerWide.ts @0f4ca29be3a7
  - src/sidecar/providers/redis/assistant/redisAssistantWrite.ts @c9ccb0f03a8f
  - src/sidecar/providers/redis/assistant/redisAssistantResult.ts @0a55b50bb512
  - src/sidecar/providers/redis/run/redisRedaction.ts @c1d40e14a373
  - src/sidecar/workspace/tabs/redisTabRuns.ts @3633a24e8abe
  - src/renderer/features/aiActivity/mcpActivity.approvals.ts @703d00204383
  - src/renderer/features/aiActivity/reviewedTabs.ts @758a3778b1b9
  - tests/integration/providers/redis/redisMcpWrites.integration.test.ts @78e709c9090f
edges:
  - {type: uses, target: redis.md}
  - {type: uses, target: redis-console.md}
  - {type: uses, target: redis-writes.md}
  - {type: uses, target: redis-key-inspector.md}
  - {type: uses, target: mcp.md}
  - {type: tested-by, target: ../../src/sidecar/mcp/tools/browsing/__tests__/redisBrowsing.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/tools/redis/__tests__/redisScanKeys.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/tools/redis/__tests__/redisReadKey.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/tools/query/__tests__/redisQueryExecute.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/mcp/tools/workspace/__tests__/redisConsoleView.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/assistant/__tests__/redisApprovals.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/redisMcp.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/redisMcpWrites.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Redis through MCP

This page covers what an assistant can do with a Redis connection through MCP. It can list the
databases, scan keys, read one key, run a command or a `MULTI` block with `query_execute`, and
read or edit a console. The command rules are on [redis-console](redis-console.md). The write
rules of the user's own Run are on [redis-writes](redis-writes.md). Read it before you change a
Redis tool, its scope check or the claim of a review.

The trap: a console's text can hold a password. A path that shows a console to an assistant must
use the masked text, and so must a path that matches a text for one. A path that saves a text
from an assistant must put the typed credential lines back.

## Where the code is

| File, under `src/sidecar/` | What it holds |
|---|---|
| `mcp/access/mcpProviders.ts`, `mcp/access/mcpProviderGate.ts` | The features and the tools of Redis in MCP. |
| `mcp/toolInfo/toolCategories.ts`, `mcp/instructions.ts` | The `redis` category, the Redis instructions. |
| `mcp/tools/redis/redisTools.ts` | `registerRedisTools`: the two key tools and their words. |
| `mcp/tools/browsing/redisBrowsing.ts` | `resource_list` and `resource_describe` of Redis. |
| `mcp/tools/redis/redisScanKeys.ts`, `mcp/tools/redis/redisKeys.ts` | `redis_scan_keys`, the forms of a key. |
| `mcp/tools/redis/redisReadKey.ts`, `redisReadValue.ts` | `redis_read_key`, the shape of its answer. |
| `mcp/tools/query/redisQueryExecute.ts` | `executeRedisQuery`: `query_execute` of a Redis request. |
| `mcp/tools/workspace/redisConsoleView.ts` | The masked console, `searchMatchShown`, `updateConsole`. |
| `mcp/activity/trailEngine.ts` | `trailEngineOf`: the engine of a call's code for the trail. |
| `providers/redis/assistant/redisApprovals.ts` | `approveRedisReview`: the claim of a review. |
| `providers/redis/assistant/redisAssistantWrite.ts` | `assistantWriteReasons`, `redisEditRefusal`. |
| `providers/redis/assistant/redisServerWide.ts` | The commands that read the whole server. |
| `providers/run/operationResults.ts` | The Redis arms of `result_get` and of a receipt. |
| `workspace/tabs/redisTabRuns.ts` | `redisLatestOperation` and `heldResult`. |

## What MCP serves of Redis

- `MCP_FEATURES.redis` is `['catalog']`. The provider gate (`SERVES.redis`) passes three tools to a
  Redis connection: `redis_scan_keys`, `redis_read_key` and `query_execute`. `resource_list` and
  `resource_describe` answer for each engine and pass the gate too.
- The two key tools are in the category `redis`. They are of the class `read`, so the approval
  gate does not ask for them. Both are registered in each build.
- The category shows in the AI Access switchboard and in `discover_tools`, and the instructions
  have a Redis section.
- `tab_search` and `tab_get` name Redis tabs. The AI Access picker lists the cached indexes of a
  Redis profile through `listCachedDatabases`.

## The database list

- `resource_list` of a Redis connection reads the numbered databases live, with `refresh: true`.
  The read also fills the cache that the sidebar and the picker read.
- The answer is one page. Each item is `{ name, kind: 'database', keys, expires, countSource }`.
  A count is `null` where nothing counted. The scope filters the items.
- The answer does not name the profile's own database, the server's count or how far the counts
  reached. Each of those can name an index that the scope hides.
- A `dbName` is refused ("keys are not resources"). `schema`, `pageToken` and `showSystem` too.
- `resource_describe` of a `dbName` reads the cache only. `cached` is false before a listing.
  `dbName` is the canonical index text (`redisIndexOf`).
- A password the session does not have answers `PASSWORD_REQUIRED` in fixed words.

## `redis_scan_keys`

- The tool runs one Scan action through `RedisCatalog.scan`. It sends `SCAN` with the pattern and
  the type as data. It does not send `KEYS`.
- `dbName` is required, so the scope guard reads an index for each call.
- The bounds are `RD_MCP_SCAN`: `limit` new keys (200 by default, 1,000 at most), 256 KiB of key
  bytes, 200 calls and 2 seconds. The profile's COUNT is capped at 100.
- The COUNT of a call is not more than the keys the action has left. COUNT is a hint, so a batch
  can hold a few more keys than `limit`.
- A key over 2 KiB counts as the 256 bytes it lists (`listedKeyBytes`). One action holds at most
  about 4 MiB of real key names (`SCAN_HELD_BYTES`) and then ends with `bytes`.
- A key is `{ key }` for plain UTF-8 text with no control or format character, else
  `{ keyBase64 }`.
- A key over 2 KiB is `{ tooLong, size }` with its first 256 bytes as `keyPrefix` or
  `keyPrefixBase64`. `redis_read_key` does not take those names, so a prefix is not read as a key.
- The answer has the next cursor as text, `done`, `ended`, the call count and notes. The notes
  say an empty batch, a TYPE filter and that SCAN can repeat a key.
- A page over the 1 MiB answer budget is refused, not cut.

## `redis_read_key`

- The tool reads one key through the inspector's read, `RedisCatalog.inspect`. It sends no command
  of its own. See [redis-key-inspector](redis-key-inspector.md).
- The bounds are `RD_MCP_READ`. They are a page of 100 items by default, from 10 to 1,000, 512 KiB of a
  page, 32 KiB of a cell and 128 KiB of a string page. The inspector's route passes
  `RD_INSPECTOR_PAGE` to the same readers.
- The tool refuses a key over 2 KiB before any read (`KEY_READ_BYTES`).
- An answer over the 1 MiB budget is read again from the same cursor with half the byte bounds, at
  most 3 times. Then the tool answers `too-large` with the facts and no value, so no page is cut.
- A cursor other than `0` needs `expect`, the type of the earlier pages. A `changed` answer, and
  a cursor that no longer fits, say to read again from cursor `"0"`.
- The answer has the facts as text and the value as one of four shapes: `string`, `table`,
  `reply` or `none`. It also has the page, `extra` and `projection`.
- A `string` is `text`, or `base64` and `bytes`. A `table` has `columns` and `rows`. A cell is the
  exact text, `null`, or `{ base64, bytes }`. A cell cut at the bound has `cut: true`, and its text
  is then `{ text, bytes, cut }`.
- `extra` leaves out a stream's `XINFO STREAM`, because its first and last entries are outside
  the page. A stream's group and consumer names take the read's cell bound.
- A string page that ends inside a character holds those bytes back and moves `page.next` to
  them. A JSON text cut at the bound drops the cut character the same way.
- A type with no reader gives its info command only when the command table runs it.
- In a server's words, the key's text, base64 and quoted forms are replaced by `<key>`. A form
  under 3 characters is left as it is.

## `query_execute`: the request

- The request is `{ version: 1, providerId: "redis", kind: "command", database: "0", text }`.
- The text is one command or one `MULTI` to `EXEC` block. The console's own plan reads it, with
  `caller: 'mcp'`.
- A refused command and a syntax error answer `rejected` before any review, tab or lease. The
  words are the command table's and name no argument. See [redis-console](redis-console.md).
- `limits.resultLimit` is refused with `INVALID_REQUEST`. Redis takes no result limit, and the
  console cuts a reply at the item cap of `RD_CONSOLE_REPLY`.
- Under an allowlist that names some of the connection's databases, five commands answer
  `OUT_OF_SCOPE`: `SLOWLOG GET`, `ACL LOG`, `INFO`, `MEMORY STATS` and `CLIENT LIST`. They read the
  whole server, so they can show keys or counts of a hidden index.
- `serverWideScopeRefusal` in `providers/assistant/serverWideScope.ts` holds the check and the sentence.
  PostgreSQL's `pg_stat_activity` and ClickHouse's `system.processes` take the same refusal.
- The plan reads a command by its name, case folded (`redisCommandName`). A name that a server's
  `rename-command` gave is unknown to the table and is refused before any read. The plan cannot
  find a renamed command that has the name of another command the table knows.

## `query_execute`: the run

- The run goes through the console's run with an MCP owner, an `mcp` authorization of the
  connection and the index, and the origin `mcp`. The item cap is the result limit.
- With the mode `tab`, the run opens a console of origin `mcp` that holds the text, titled
  `MCP Command`. With the mode `headless`, it opens no tab. A call with no mode takes the AI Access
  setting `skipQueryTabs`. A retry of a known ID opens no second console. Only main can pass `origin` to `openConsole`.
- The coordinator's run digest hashes the exact text. Another text under a used ID answers
  `REQUEST_CONFLICT`.
- An ID of an earlier runtime answers from its write receipt. With no receipt it answers
  `OPERATION_EXPIRED`, because a read keeps no receipt.
- A receipt with another digest, or a receipt of the user's own write, answers `REQUEST_CONFLICT`.
  A call that a known ID or a receipt answers starts no run and reads no key's `TYPE`.

## `query_execute`: when a review opens

- A runtime with no write receipts, as in a test, answers a write with `CAPABILITY_UNAVAILABLE`. A read-only
  profile answers `WRITE_DISABLED`. Both refuse before any card.
- A destructive write and a write on a write-protected profile open a review in each policy. Any
  other write and a read follow the AI Access policy of `query_execute`.
- `assistantWriteReasons` reads a write's reasons first: the reasons from the arguments, then the
  reasons the server's keys give, with one `TYPE` read under a 5 second bound.
- A failed read of the keys does not refuse the call. A failed read, a password that is not saved
  or more than 64 keys give the reason `not-checked-existing`, so the user is asked.
- A write with any reason is destructive.
- The review opens a console of origin `mcp` titled `MCP Command (Review)`. The claim runs the
  console's stored text and not the call's arguments.
- The card names the command and no argument (`redisReviewStatement`, `redisReviewSummary`). A
  block reads `MULTI block`. The card's preview is the log's redacted line.
- A reviewed read has the risk `write`, the broker's lowest gated class. A destructive write has
  the risk `destructive`.
- A Redis card's hints are text, not reveal buttons (`hintsInCode`). The shared banner says
  Write-protected for a protected write with no destructive hints.

## The claim of a review

`providerApprovals.approveAndExecute` sends a `redis` tab to `approveRedisReview`. Each check
below runs before the claim. A failed check leaves the review pending.

- The tab is a readable console. A keys view or an unreadable tab says to open the tab.
- The tab's connection and database are the ones the review named, and the scope allows them.
- The console's request revision is the one the window saw. The profile's revision is the one
  the review captured.
- The `writeConfirmationDigest` of the stored text is the one the window sent.
- The stored text plans again with writes. A refused command answers `BAD_REQUEST` with "Undo the
  edit to approve the request."
- The server-wide check runs on the edited text, before the read of the keys.
- `redisEditRefusal` checks a write against the card and the profile. A write passes only when
  the card shows each of its reasons, and the notice on a protected profile.
- A card that shows `not-checked-existing` covers the four reasons that the server's keys give.
- When the text was not edited, the refusal says that the keys or the profile changed after the
  card opened. It does not say that the user edited the text.
- A write on a protected profile needs the card's tick. With no tick the claim answers
  `REDIS_OVERRIDE_NOT_TICKED_TEXT`. The window sends the tick (`mcpActivity.approvals.ts`).

After the checks:

- The claim and the registration of the run have no await between them. The run is the user's
  and is logged as MCP. Its outcome settles the review with the result that an assistant reads.
- A user's edit claims with `modifiedByUser` and no executed digest. The digest of an edit can
  hold a value the user typed, and `operation_get` shows it to the assistant.
- The receipt of a write keeps `policy.submittedDigest` and `modifiedByUser`. An unedited write's
  `executedDigest` from its receipt is its `submittedDigest` (`identityOf`).
- In the window, `approveConsole` flushes the console lane and reads the tab again. It refuses a
  stored text that is not the text this window showed, so Approve binds only a text the user saw.
- The console mounts `ReviewBanner` with `kind="redis-console"`. The banner says "command" and has
  no `Copy to new query`.
- The card's preview is redacted, so the console finds an edit itself. `editedFromReview`
  compares the console's text with the digest that `publishReviewedRequests` gives.
- The console's Run and its database wait while the review does (`blockRunUnderReview`). The hint
  says "This request waits for your review. Use Approve & Run to run it."

## The answer and the trail

- `operationResults.read` gives a Redis outcome through `assistantRedisResult`: a copy with
  `requestDigest` as `''`.
- The stored reply already hides the password hashes of an ACL reply, so the filter adds no mask.
- `projectRedisResult` cuts one byte string that passes the budget to the start that fits. It
  keeps the whole `size`, so the reply reads as cut. This applies to a whole reply, a container's
  first item or a map's first value.
- `result_get` takes no paging input for Redis. An assistant reads a part with a command.
- In the trail, `code` is the log's line: a key in redis-cli quoting and each other argument as
  `<N bytes>`. `summarizeMCPArgs` takes Redis's redaction by the `providerId`.
- `activity_list` names a Redis row's index from the row's stored request (`scopeKey` in
  `logTools.ts`), so a database allowlist hides the row.

## An assistant's view of a console

- `tab_get`, `workspace_get`, `tab_search` and `tab_clone` show a console's text with each
  credential line masked (`maskRedisCredentials`). A masked line is the stored form, such as
  `AUTH <hidden> <hidden>`, or `<N bytes>` for a line that does not parse.
- The stored text, the user's console and Copy keep the typed text.
- **Search rule.** `searchMatchShown` keeps a Redis row of `tab_search` only when its title or its
  masked text matches the query by SQLite's LIKE rules. The repository matches the typed text. With
  no such filter, a query such as `AUTH admin h` tells an assistant the password one character at
  a time, by a row that comes back or not.
- **Save rule.** `updateConsole` passes the new text through `restoreRedisCredentials`, which puts
  each masked line back as the typed line, in order. With no such step, an edit of the text that
  an assistant read writes the masks over the user's credential line.
- `workspace_update` saves a console's text by its `console.requestRevision`. A stale revision
  answers `REQUEST_CONFLICT` with the masked current text.
- `workspace_update` refuses a text over 1 MiB (`COMMAND_TEXT_BYTES`), as the route does. It
  refuses a key browser too, and the words name `query_execute` with `presentation.mode` tab.
- A console's `latestOperationId` is the run in flight, else the run of its stored result.
- `result_get` reads that stored result after the registry dropped the outcome
  (`RedisTabRuns.heldResult`). The digest is blank. The result is `suppressed` under a profile
  that keeps no result data on disk.

## The trail's engine

- `workspace_open`, `workspace_update` and `favorite_save` send a `code` and no `providerId`.
  `trailEngineOf` looks the engine up from the connection or the tab, so a Redis text takes the
  log's form.
- The engine goes to `summarizeMCPArgs` beside the arguments and not into them. A gated call's
  card and audit row take it too.
- A failed lookup, or a connection with no engine, gives `unknown`. The trail then keeps the size
  of the code only, because the SQL redaction would keep an `AUTH` argument. The lookup does not
  stop the call.

## How to change the common things

- **Add a command that reads the whole server.** Add its name to `REDIS_SERVER_WIDE` in
  `redisServerWide.ts`, and name it in the Redis section of `instructions.ts`.
- **Add a tool that shows a tab to an assistant.** Pass the tab through `withMaskedConsole` in
  `tabTools.ts` or `tabReadTools.ts`. A tool that matches a text must filter with `searchMatchShown`.
- **Add a tool that sends a `code` with no `providerId`.** Add it to `ENGINE_TRAIL_TOOLS`.
- **Change a bound of the key tools.** Edit `RD_MCP_SCAN` or `RD_MCP_READ` in
  `src/shared/providers/redis/redisLimits.ts`, and the tool's words in `redisTools.ts`.
- **Add a reason of a write.** Add the label to `REDIS_REVIEW_LABELS`. Add it to `KEY_LABELS` in
  `redisAssistantWrite.ts` when only the server's keys can give it.
- **Check the look of a review.** `bun run shot 'Redis Console/Under Review'`, and the scenes
  Under Review Edited, Under Review Write and Under Review Protected.

## Related

- [redis](redis.md): the map of the Redis pages
- [redis-console](redis-console.md): the plan, the command table and the console's run
- [redis-writes](redis-writes.md): the reasons and the review of the user's own writes
- [redis-key-inspector](redis-key-inspector.md): the read that `redis_read_key` uses
- [mcp](mcp.md): the MCP server, the approval gate and the trail
