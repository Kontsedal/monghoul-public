---
title: The Redis console (the run, the client, favorites and history)
type: module
covers:
  - src/sidecar/query/redisTabs/redisTabs.ts @546d4280a2d0
  - src/sidecar/query/redisTabs/redisTabsRun.ts @8a016073184e
  - src/sidecar/workspace/tabs/redisTabWrites.ts @423e7a8d256a
  - src/sidecar/workspace/tabs/redisTabRuns.ts @3633a24e8abe
  - src/sidecar/providers/redis/run/redisExecutor.ts @b3c7dcca87e4
  - src/sidecar/providers/redis/run/redisConsoleRun.ts @4e394c097af2
  - src/sidecar/providers/redis/run/redisReplyJson.ts @97f700fc59a7
  - src/sidecar/providers/command/redisCommandAdapter.ts @14289bd6aba8
  - src/sidecar/dataTransfer/export/redisResultExport.ts @964504ad2d1f
  - src/sidecar/sidebar/favoriteQueries.ts @09dad0bb859a
  - src/renderer/workspace/providers/redis/redisConsoleLane.ts @e8fbc6738103
  - src/renderer/workspace/providers/redis/redisRunPrepare.ts @bd511d141f30
  - src/renderer/features/redis/console/redisConsole.controller.ts @fa822d65a790
  - src/renderer/features/redis/console/redisConsole.resultViews.ts @8f79d29934f0
  - src/renderer/features/redis/console/redisConsole.ranCommand.ts @cc58a31c4718
  - src/renderer/features/redis/console/redisConsole.toolbar.ts @e6bb887bc402
  - src/renderer/features/redis/console/redisConsole.result.ts @e3b5735570d8
  - src/renderer/features/redis/console/redisConsole.reply.ts @59f779052570
  - src/renderer/features/redis/console/redisConsole.analysis.ts @6e1477b9e358
  - src/renderer/features/redis/console/redisConsole.completion.ts @fcec0174d909
  - src/renderer/features/redis/console/redisConsole.export.ts @5bce6e252d37
  - src/renderer/editor/redis/redisEditor.tsx @6953c65705d1
  - src/renderer/features/redis/console/redisConsole.view.tsx @743f7cb6660e
  - src/renderer/features/redis/console/redisConsoleResult.tsx @f8a63bc1a719
  - src/renderer/features/redis/console/redisConsoleReadResult.tsx @c141b15d742a
  - src/sidecar/sidebar/favoriteProviderFields.ts @35f858b1aea8
  - src/renderer/features/redis/console/redisConsoleError.tsx @5cbe3c266592
  - src/renderer/features/redis/console/redisConsoleNotices.tsx @a3ec82effeb7
  - src/renderer/features/redis/console/redisConsoleToolbar.tsx @53cda37bf2dc
  - src/renderer/editor/redis/redisCompletionProvider.ts @2f5a286c939c
  - src/renderer/editor/redis/redisLanguage.ts @2e22819a532e
  - src/renderer/features/redis/redisReplyDocument.ts @56fb88833075
  - src/shared/providers/redis/redisChart.ts @d23816da5a07
  - src/shared/providers/redis/redisResultExport.ts @3c7ba3cec0c7
edges:
  - {type: uses, target: redis.md}
  - {type: uses, target: redis-command-table.md}
  - {type: uses, target: redis-writes.md}
  - {type: uses, target: redis-connections.md}
  - {type: uses, target: redis-transport.md}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/run/__tests__/redisConsoleRun.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/run/redisConsoleRun.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/sidebar/redisFavorites.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/console/__tests__/redisConsole.controller.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/workspace/providers/redis/__tests__/redisConsoleLane.client.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/redisConsole.client.integration.test.ts}
last_verified: 2026-12-23
confidence: high
---

# The Redis console

The console is the `console` view of a Redis tab: an editor for commands over the reply of the
last run. This page covers the run in the sidecar, the console in the client, favorites, and the
history rows that open a console. Read it before you change how a console saves, runs or shows a
command. How a text is tokenized, classed and planned is on
[redis-command-table](redis-command-table.md). What a write asks the user is on
[redis-writes](redis-writes.md).

The trap: the stored result is bounded and can be cut, and each view and Export read it. No code
may run the command again to get more, because a command can be slow, can block or can write.

## Where the code is

| File | What it holds |
|---|---|
| `sidecar/query/redisTabs/redisTabs.ts` | The routes `openConsole`, `saveConsole`, `updateConsoleView`, `execute`. |
| `sidecar/query/redisTabs/redisTabsRun.ts` | The checks of a Run and the pick of its statement. |
| `sidecar/workspace/tabs/redisTabWrites.ts` | `RedisTabModel`: the console's open, text save and view save. |
| `sidecar/workspace/tabs/redisTabRuns.ts` | `RedisTabRuns`: the run's mark, the stored result, the events. |
| `sidecar/providers/redis/run/redisExecutor.ts` | `createRedisExecutor`: Redis on the query run coordinator. |
| `sidecar/providers/redis/run/redisConsoleRun.ts` | `runRedisConsole`: one run. It does not throw. |
| `sidecar/providers/redis/run/redisReplyJson.ts` | `consoleResultParts`: the stored reply and its table. |
| `workspace/providers/redis/redisConsoleLane.ts` | The console's save lane. |
| `workspace/providers/redis/redisRunPrepare.ts` | `prepareRedis`: the Run action for a Redis tab. |
| `features/redis/console/redisConsole.controller.ts` | The text, the database, the phase, Run and Stop, the favorite name. |
| `features/redis/console/redisConsole.resultViews.ts` | The shown result: its views, grid, chart and export. |
| `features/redis/console/redisConsole.ranCommand.ts` | What reads or repeats the command that ran: Retry, the refused line, Check keys. |
| `features/redis/console/redisConsole.toolbar.ts` | The toolbar model. |
| `features/redis/console/redisConsole.result.ts` | `redisOutcome`, `errorPanelOf`, `stopWordsOf`. |
| `editor/redis/redisEditor.tsx` | `RedisEditor`, `redisLanguage.ts`, `redisCompletionProvider.ts`. |
| `features/redis/console/redisConsole.view.tsx` | The layout: banners, editor, result area. |
| `features/redis/console/redisConsoleResult.tsx` | The result shell. `redisConsoleReadResult.tsx` draws a reply. |

`sidecar/` is `src/sidecar/`. The renderer paths are under `src/renderer/`.

## The tab and its saves

- `redisTabs.openConsole` adds a new console tab each time, at revision 1, titled `db{n} console`.
  It takes `text`, `title` and `favoriteId`. It does not take `origin`, because only MCP opens a
  console of origin `mcp`. The console runs nothing when it opens.
- `saveConsole` saves the text by its revision. A conflict answers the stored text and database.
- A database change clears the stored result in the same write and stops the run in flight. It
  renames the tab only when the title is still `db{n} console`.
- A database change records its revision. `RedisTabRuns.setResult` drops a result of an older
  revision, so the stopped run ends its mark and stores nothing.
- A text save broadcasts the whole stored `console` object and no `tab:invalidate`. A partial
  object would make a window's shallow merge drop the view, the chart and the split. A database
  change sends `tab:invalidate` too.
- `updateConsoleView` is last write wins and merges into the stored `console`.

## The Run route

- `redisTabs.execute` checks, before any registration: an open, readable console of a build that
  runs Redis and no pending assistant review of the tab. It also checks the saved revision, and
  offsets inside the saved text. It then picks the text with `pickRedisStatement` and plans it with `planRedisText`.
- A text the plan refuses still goes to the coordinator. The executor refuses it again and stores
  the refusal on the tab, so the error panel shows the table's words. Nothing reaches the server.
- A refused run is named by its first word when `isRedisTableWord` knows it, else `Redis`.
- A text with `<hidden>`, `<N bytes>` or `<+N bytes>` is refused with the reason `hidden-parts`
  before the profile read. The window asks with Send As It Is and sends one time with
  `sendHiddenParts`, because a literal value of that shape is legal.

## The run in the sidecar

- The runtime registers `createRedisExecutor` when the registry holds Redis, with `RedisTabRuns`
  as its tab writer. Redis's command adapter has a `run` only when the runtime gives its deps.
- It checks the text against the server's list first, raced against the run's signal. A refusal
  sends nothing and takes no lease. With no list the run goes on with the `not-checked` notice.
- It then leases a connection on the request's database with the coordinator's signal, which
  holds the deadline and Stop. A run that waits takes the lease with `blocking`.
- `applyAdjustments` cuts a `COUNT` over 5,000 and a block time past the time left, and adds the
  `slow-read` notice. The typed text stays the request. The bounds are on
  [redis-command-table](redis-command-table.md).
- One command goes with `send`. A block goes as MULTI, the commands and EXEC in one `pipeline`,
  and the EXEC reply is the run's reply. Both use the reader's keep mode.
- `consoleResultParts` makes the stored parts. Each error's text is scrubbed of the connection's
  password, the arguments a server echoes and the command's secrets.
- A notice holds numbers only, and no key or value. A result holds at most 8 notices of 256
  characters (`RD_CONSOLE_NOTICES`). `keptNotices` keeps each one time, the run's own first.
  The stored schema refuses a ninth notice, and the tab then reads its result as unavailable.
- The log row names the saved profile. A read's row holds the count of the kept items, a write's
  row the command. It holds no response, and no server words of an error when the profile keeps no
  result data.

## Ends of a run

- The deadline is `QUERY_TIMEOUT`. Its words give the limit in seconds and say to raise Command
  time limit (`timeoutText`).
- A Stop is `cancelled` with the stop's reason and its confirmation, which is `not-dispatched`
  before the send. A disconnect is `cancelled` with the reason `closed`. A disconnect before the
  lease reads as the user's Stop.
- An `UNBLOCKED` reply after a Stop is the Stop. A slow read that a Stop or the deadline ends adds
  `may-finish`: "The server may have finished the command."
- A refused connect, before the run holds a lease, is `CONNECTION_REFUSED`. A read's panel
  says Could not connect and offers Retry. A write is `not-dispatched` and shows Not sent. A lost connection is
  `CONNECTION_LOST`. Any other failure is `QUERY_FAILED`. A reply past the reader's bounds is
  `QUERY_FAILED` and is not retryable.
- A block that a queued command broke answers EXECABORT. The run names the command of the block
  and its own error.
- An error's prefix past 64 characters is dropped. A message is cut at 4,096 characters.
- A Stop or a deadline of a `blocking` lease first sends `CLIENT UNBLOCK <id> ERROR` from the
  browse connection, then the kill and the close. A run that does not block sends no unblock.
  `CLIENT UNBLOCK` takes no address, so it is for a standalone server. The lease and Stop are on
  [redis-connections](redis-connections.md).

## What a run stores

- `RD_CONSOLE_REPLY` bounds a reply: 10,000 items in each container, a cell of 1 MiB and 64 levels.
  It also allows about 8 MiB of stored JSON for the reply and 8 MiB more for its table.
- The reader's keep mode cuts a reply at these bounds and gives `cutBy`. A node costs 48 bytes
  (`NODE_COST`). The keep mode is on [redis-transport](redis-transport.md).
- A top-level error is the run's error. Its prefix is read after the scrub, and no reply is kept.
- A `CONFIG GET` reply hides its secret values. `ACL LIST` and `ACL GETUSER` hide the password
  hashes. Both hold for an item of an EXEC reply too.
- A flat reply gets a table. A list or a set is by position from 1, as redis-cli numbers it. A
  map is by key. A RESP2 flat array of pairs stays a list.
- A table cell is a scalar's exact text, or a `truncated` cell with the whole size of a cut
  value. The rows stop at 8 MiB of JSON (`byte-limit`). A list cut at 10,000 items says
  `row-limit`.
- A sorted set's score is a double on the server, so `ZADD` of `12345678901234567` reads back as
  `12345678901234568`. The app keeps the digits the server sends.
- `RedisTabRuns` writes the run's mark in `data.execution` with the console's text revision, and
  the result in `tab_results`. It writes nothing for a closed tab.
- When the profile keeps no result data, `storedRedisResult` keeps no reply, no table and no
  server words on disk. The session holds the whole result (`rememberProviderResult`) until the
  app restarts or the next normal result, so `tab.get`, the run events and Export read it.
- At startup, an open console with a run that a stopped sidecar left gets `QUERY_INTERRUPTED`. A
  write gets its result from its receipt.

## The save lane and the Run action

- `createRedisConsoleLane` is the console's save lane. The port gives it as `consoleLane()`.
- A text change waits 250 ms. A database change and `flush` go at once. One save runs at a time,
  with only the latest text, and each save names its base revision.
- A conflict stops the lane and keeps the local text until `resolveConflict` loads theirs or
  saves mine. A failed save keeps the text for the next flush.
- A record from elsewhere moves the base only while the lane holds nothing. The leave guard
  flushes the lane, so a close or a detach saves the last text or keeps the tab with the reason.
- The Run action's `prepare` sends a `redis` tab to `prepareRedis`. It reads the profile and
  drains the lane in three tries at most. The send calls `redisTabs.execute` with the saved
  revision and the editor's offsets. When the server refuses the password, the Run action asks for
  one and sends one time more.
- A margin button's Run is the controller's `runRange`. It does nothing unless the phase is `idle`.
- Stop, the lost reply and `adopt` are the Run action's own, as for a SQL draft. The tree's
  Command console row opens a new console (`openRedisConsole.ts`).

## The controller and the editor

- The phase is `running` while this window or the stored mark knows a run, `stopping` while a
  Stop is on the wire. It is `reviewing` while a write waits for the user's confirm. Run is off for
  an empty text and in each phase but `idle`.
- The controller analyzes the text 150 ms after the last change (`analyzeConsole`). The result is
  a Run button for each statement, none for a refused one, a mark on a refused command inside a
  block, and a token error with its line.
- `consoleSuggestions` completes a first word and a container's second word, with the class or
  the refusal reason. A completion replaces the whole word back to the last space.
- The controller loads the analysis and the completion modules on demand, because the command
  table would pass the boot budget. The completion list is empty until its module loads.
- `RedisEditor` is lazy. Its model path is `provider-query/redis/<connectionId>/<tabId>.redis`.
- The language ID is `monghoul-redis`. Monaco ships a basic `redis` language, and under the same ID
  its tokens would replace the console's rules.
- The editor uses the SQL editor's statement band and margin Run buttons
  (`createStatementMarks`). It has no format, no hover and no relation load.
- The completion provider answers nothing inside a quote. An empty editor shows a hint with the
  Run key (`consolePlaceholder`).

## The view and the toolbar

- `RedisConsoleView` is the review banner, the conflict banner, then the editor over the result
  area in two panels. Below 240 px (`FLOOR_PX`) the tab shows its title, its last command and
  its state in words.
- `RedisConsoleToolbar` maps the controller's `toolbar` to MongoDB's `QueryToolbarView`.
  `SURFACE_TOOLBARS` mounts it for `redis`. A key browser shows no toolbar.
- The model is `createProviderToolbar` with `explain` and `dateHelper` off. Run is named
  `Run command` or `Run selection`.
- The database select lists the cached `redisListDatabases` listing with the console's own
  database, in numeric order, as `db0`. The read uses `refresh: false`, so the toolbar sends no
  command to the server.

## The result area

- `redisOutcome` reads the stored result. A result of another database than the tab's is `never`.
  The other kinds are `notSaved`, `unavailable`, `cancelled`, `success`, and the error kinds
  `timeout`, `interrupted`, `refused`, `connectionLost`, `unknown`, `notSent` and `error`.
- `errorPanelOf` gives each error its title and pill: Command Error, Could not connect, Not
  available, Command timed out, Command interrupted, Connection lost, Not run, Not sent, and Write
  outcome unknown. The last one has no pill and no Retry, and takes the warning tone.
- Retry runs the command of the shown result again at the run's place. A result of an older text
  has no Retry. Copy writes the message. Show in editor selects the refused line.
- An empty console reads `Run a command to see its reply`. A run shows the spinner with the
  elapsed seconds, and `Stopping…` under it during a Stop.
- A stopped command shows the stop's words (`stopWordsOf`), the notices and Run again. A polite
  live region says the phase and the outcome.
- The view is the stored choice when the result offers it. Else it is Table for a flat reply and
  Tree for a container. Raw is offered for each reply.
- The header counts the top-level items. A cut container shows the server's total, a map counts
  `entries`, and a scalar counts as one value. The badges name the command, a write's outcome, the
  cut and `Previous result`. A failed or conflicted save marks the result previous.
- The `WARNINGS` of `redisConsoleNotices.tsx` show in the warning tone. A null item of the table
  reads `(nil)`.
- The Raw view shows the typed JSON with each digit and byte. A scalar reply also prints as
  redis-cli does: `(integer) 42`, `"text"`, `(nil)` (`scalarLine`).
- A null reply that a cut `BLOCK` explains reads "The server returned no entries before the time
  ran out."

## Export and the chart

- The header's Export menu calls `export.exportRedisResult`, which reads the stored result by
  its operation. It refuses a closed console, a replaced result and a reply kept off disk with no
  session copy. It also refuses a result with no reply, a flat format of a reply with no table, and a
  cut value the user did not confirm.
- CSV, TSV and Excel write the table. JSON is `redisReplyJsonText`: the version, the command's
  name, the database, the time, the reply as stored, the completeness and the notices.
- `consoleExportSource` names `partial` for an item, size or depth cut, with the kept count. The
  scope line then starts "Writes the 10,000 of 120,000 items the reply holds".
- The menu draws no Loaded and All toggle, because a reply has no next page. Export is
  off for a reply that counts 0 items, such as `(nil)`.
- A flat reply's table offers Chart after Raw. A nested reply or a scalar offers none, and a
  stored `chart` view falls back to the default.
- `redisChartDocuments` reads a text or mixed column as `integer` or `float` when each value is
  a canonical number, so an `HGETALL` of counters charts. The `entry` column keeps its category.
  A chart configuration names `entry` and `value`, so it applies to the next reply too.

## Favorites

- A Redis favorite is a `favorite_queries` row with `provider_id` `redis`, the console's
  `CommandRequest` as `provider_request`, and no view state.
- `addFromTab`, `syncFromTab`, `update` and `assignConnection` take a console. They refuse a key
  browser, an empty text, and a text with a line that sends a credential
  (`redisCredentialLines`). That refusal names the line numbers and no argument.
- A Redis row whose request does not parse reads as `unavailable: 'version'` or `'request'`. In a
  registry with no Redis, `favorite_list` hides each Redis row. A console links to its favorite through `tabs.favorite_id`. A clone has no link.
- `openFavorite` and `openFavoriteOn` open a Redis favorite through `openConsole` with its text,
  name, database and link. They run nothing. A console that has the link is shown in its place.
- The picker lists Redis profiles for a Redis favorite. It asks "Database number" with "from 0 to
  65535", and `redisIndexOf` reads `db3` as 3.
- An open on another connection than the favorite's opens an unlinked console, because the route
  links only the favorite's own profile. A moved favorite opens with the moved record.
- The toolbar's favorite controls flush the console lane first. A new favorite takes the
  console's title, or the first command cut at 60 characters while the title is the default
  (`favoriteNameOf`).

## History

- A Redis row's stored request is the redacted command, and it names the database index.
- The logs modal's Open as draft and AI Activity's Open in new tab open a console of the row's
  profile and index with that text. They run nothing.
- A text with hidden parts (`hasHiddenRedisParts`) adds a warning to replace them before a run.
- AI Activity's detail shows `db<N>` and the command. Its database filter reaches Redis rows.

## How to change the common things

- **Add a notice.** Add its code to `src/shared/providers/redis/redisResult.ts` and to
  `redisResultSchema.ts`, make it in `redisRunAdjust.ts` or `redisConsoleRun.ts`, and give it a
  tone in `redisConsoleNotices.tsx`. Keep it to numbers.
- **Add an error panel.** Add the kind to `redisOutcome` and its title and pill to `errorPanelOf`.
- **Add a field to the console's view state.** Add it to the `console` schema in
  `src/shared/providers/redis/redisTab.ts` and to `updateConsoleView`'s input.

## Related

- [redis](redis.md): the map of the Redis pages
- [redis-command-table](redis-command-table.md): the tokenizer, the table, the plan
- [redis-writes](redis-writes.md): the review and the confirm of a console write
- [redis-ai-access](redis-ai-access.md): an assistant's view of a console
- [redis-connections](redis-connections.md): the lease, Stop, deadlines and Ctrl+K
