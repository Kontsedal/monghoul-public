---
title: The Redis key inspector (the read of one key, the value views, TTL and layout)
type: module
covers:
  - src/sidecar/providers/redis/inspector/redisInspector.ts @732695b80680
  - src/sidecar/providers/redis/inspector/redisInspectorReads.ts @93646ccc685d
  - src/sidecar/providers/redis/redisReaders/common.ts @a12a24e6ae75
  - src/sidecar/providers/redis/redisReaders/hash.ts @416108c26403
  - src/sidecar/providers/redis/redisReaders/stream.ts @ca1e71c6d1a7
  - src/sidecar/providers/redis/redisReaders/json.ts @ecacc7305ce1
  - src/shared/providers/redis/redisInspector.ts @8f7c0e200d9e
  - src/renderer/features/redis/inspector/redisBrowser.inspector.ts @a0689a2cbba4
  - src/renderer/features/redis/inspector/redisInspector.value.ts @deab58ef1dcc
  - src/renderer/features/redis/inspector/redisInspector.band.ts @3474cdb8baa9
  - src/renderer/features/redis/inspector/redisKeyTtl.ts @23e87a95ccd5
  - src/renderer/features/redis/values/redisValue.bytes.ts @aa5215c826fa
  - src/renderer/features/redis/redisTable.ts @5732e5a90f67
  - src/renderer/features/redis/redisStreamTables.ts @9e691195e3d3
  - src/renderer/features/redis/redisColumnLook.ts @0ec200a49d58
  - src/renderer/features/redis/inspector/redisKeyInspector.tsx @24fcbe92477a
  - src/renderer/features/redis/inspector/redisInspectorHead.tsx @905a25cb73ad
  - src/renderer/features/redis/inspector/redisFactLine.tsx @d804719bc842
  - src/renderer/features/redis/inspector/redisBand.tsx @f88c5f8bd44e
  - src/renderer/features/redis/inspector/redisTtlValue.tsx @ac427b41c69b
  - src/renderer/features/redis/values/redisValueFooter.tsx @93188a54aa06
  - src/renderer/features/redis/values/redisStringValue.tsx @a303ef783406
  - src/renderer/features/redis/values/redisTableValue.tsx @7437e74ad891
  - src/renderer/features/redis/values/redisJsonValue.tsx @5b09606d9e90
  - src/renderer/features/redis/values/redisStreamValue.tsx @ca5e798f054c
  - src/renderer/features/redis/values/redisOtherValue.tsx @994e92daebb8
  - src/sidecar/providers/redis/redisReaders/list.ts @77524d9915c1
  - src/sidecar/providers/redis/redisReaders/other.ts @45536340506c
  - src/sidecar/providers/redis/redisReaders/set.ts @16b5040266a7
  - src/sidecar/providers/redis/redisReaders/string.ts @fe7acc880fc6
  - src/sidecar/providers/redis/redisReaders/zset.ts @a8ee5e4edae8
  - src/renderer/results/views/hexView/hexRows.ts @d49807cb9b24
  - src/renderer/features/sqlQuery/menus/providerTabular.menus.ts @ea4dad8ec28e
edges:
  - {type: uses, target: redis.md}
  - {type: uses, target: redis-key-browser.md}
  - {type: uses, target: redis-writes.md}
  - {type: uses, target: redis-inspector-edits.md}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/inspector/__tests__/redisInspectorReads.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/inspector/redisInspector.integration.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/redisInspector.client.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/inspector/__tests__/redisBrowser.inspector.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/inspector/__tests__/redisInspector.band.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/inspector/__tests__/redisKeyInspector.view.client.test.tsx}
last_verified: 2026-12-22
confidence: high
---

# The Redis key inspector

The key inspector is the right pane of the key browser. It reads one key through
`redisInspector.read` and shows the key's facts and a page of its value. This page covers the
sidecar's read, the value views for each type, the TTL, a gone or changed key, and the layout. Read
it before you change how a key's value is read or shown. Edits of a value are on
[redis-inspector-edits](redis-inspector-edits.md), and the key actions are on
[redis-writes](redis-writes.md).

The trap: a pipeline is not atomic. A key can go away or change its type between two commands of
one read, so each value read ends with a closing `TYPE`, and a later page sends `expect`.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/redis/inspector/redisInspector.ts` | The route: `read`, and `write` and `checkParts` for edits. |
| `src/sidecar/providers/redis/inspector/redisInspectorReads.ts` | `readRedisKey`: the rounds, the states, the attempts. |
| `src/sidecar/providers/redis/redisReaders/` | One reader for each type, and `common.ts` with the shared parts. |
| `src/shared/providers/redis/redisInspector.ts` | The request, the answer, the value and the page types. |
| `features/redis/inspector/redisBrowser.inspector.ts` | The inspector's state, its reads, the fact rows, the footer. |
| `features/redis/inspector/redisInspector.value.ts` | `mergePage` and the caps of a value. |
| `features/redis/inspector/redisInspector.band.ts` | `bandRows`: the note of the key and the outcome row. |
| `features/redis/inspector/redisKeyTtl.ts` | `ttlState` and `nextTtlChange`. |
| `features/redis/redisTable.ts`, `redisColumnLook.ts` | The result grid over a value's table, and how a cell draws. |
| `features/redis/redisStreamTables.ts` | The two tables of a stream below its entries: groups and consumers. |
| `features/redis/inspector/redisKeyInspector.tsx` | The pane: head, band, and the value view by type. |
| `features/redis/inspector/redisInspectorHead.tsx`, `redisFactLine.tsx` | The badge, the name, the buttons, the menu, the fact chips. |
| `features/redis/values/redis*Value.tsx` | The views: String, Table, Json, Stream, Other. |

The renderer paths in the table are under `src/renderer/`.

## The route

- `redisInspector` is a top-level router, because it shares one `ProviderPinsModel` with
  `providerCatalog`. `api.ts` builds the model one time and gives it to both.
- `read` is a mutation, so the key goes in the request body and not in the URL.
- `read` refuses a missing profile, a profile of another engine and a build with no Redis catalog.
- The cursor is text: a byte offset, an index or rank, a scan cursor, or a stream entry ID.
- A cursor other than `0` needs `expect`, the type of the earlier pages. A key of a new type then
  answers `changed`, and the reader of the old type sends no command.
- `pageSize` is 10 to 1,000. `path` is 1,024 characters at most.
- An `ok`, `changed` or `too-large` answer marks the key's pin available, and a `gone` answer marks
  it unavailable (`markPinOf`). A `denied` or `error` answer leaves the pin.

## The sidecar's read

- `RedisCatalog.inspect` runs `readRedisKey` on the browse connection inside `#asking`, so a
  refused typed password asks again. A server's error reply is a state of the answer, not a throw.
- Round 1 is `TYPE`, `PTTL` and `OBJECT ENCODING`, read by the key facts' own `factOf`. No value
  command goes out before the type is known.
- Round 2 is the size command, `MEMORY USAGE` with `SAMPLES 5`, the reader's value commands and a
  closing `TYPE`. The closing `TYPE` exists because `GETRANGE`, `LRANGE` and `HSCAN` answer an
  empty page for a missing key.
- A reader's own third read, such as `HPTTL` or `JSON.GET`, ends with a closing `TYPE` too. The
  reader throws `ReadStop` for a reply that ends the read.
- Each read has its own deadline. A gone or denied key takes one read and a value takes two. A
  reader's third read, a retry and a type change add more.
- The readers are pure over the replies. Their bounds are `ReaderContext.bounds`, which is
  `RD_INSPECTOR_PAGE` for the inspector (`src/shared/providers/redis/redisLimits.ts`).

## The states of an answer

- `gone` and `denied` come from round 1 with no value command.
- The first value command's error reply decides the rest. `NOPERM` is `denied` with the sized fact
  and the server's words. `WRONGTYPE` is `changed`. Another error is `error`.
- A closing `TYPE` of `none` or a null `MEMORY USAGE` is `gone`.
- A type change reads the new type's sized facts one more time and answers `changed` with `was`.
  A type that changes again during that read is read one more time.
- A reply over the reply codec's 64 MiB bound closes the connection. The hash, set, list, sorted
  set and stream readers ask again with a smaller batch. After the last attempt the answer is
  `too-large` with the sized fact. A reader's third read past the bound goes the same way.
- A path on a key that is not JSON answers `error`. A cursor that no longer fits the key answers
  `error` with "This page no longer fits the key. Refresh to read it again."
- The browse connection pipelines the reads of a generation. A reply past the bound fails only its
  own command with `limit`. The commands after it get a `closed` error marked `bystander`.
  `RedisBrowse.read` sends such a read one more time, so a scan beside a large value reads on.

## The readers

- **string.** `GETRANGE` of 1 MiB from the byte offset: one `bulk` of exact bytes, until `STRLEN`.
- **hash and set.** A page is one `HSCAN` or `SSCAN` batch, not cut, because the server's cursor
  names the end of the batch. `COUNT` starts at the page size. No reader sends `HGETALL`, `HVALS`,
  `HKEYS` or `SMEMBERS`.
- A batch over the 8 MiB page budget is asked again from the same cursor with the next smaller
  step of 1,000, 100, 10 and 1. A batch of one is kept, with each cell cut at 1 MiB.
- An empty batch with a live cursor asks on, up to 8 more calls (`EMPTY_BATCH_CALLS`). A field or
  member the batch gives two times shows one time.
- **hash field TTLs.** A third read, `HPTTL key FIELDS n ...`, in milliseconds. `-1` is a null
  cell. A field at `-2` went away after `HSCAN` and leaves the page.
- The read's state is `denied` for a refused `HPTTL` and `unavailable` for another error reply,
  as Redis before 7.4 and Valkey 8.1 give. It is `skipped` for field names over 1 MiB and `none`
  for an empty page. With no read, the page has no `ttl` column.
- **list and zset.** A page is `LRANGE` or `ZRANGE ... WITHSCORES` by index or rank, so a sorted
  set is ordered. A page over 8 MiB keeps the rows that fit and says `cut: 'bytes'`, and the next
  page starts after them. The next cursor comes from `LLEN` or `ZCARD`.
- A score is the server's text on RESP2 and RESP3, not a `Number`, so 17 digits stay exact.
- **stream.** A page is `XRANGE` from `-`, or after the cursor's entry ID with `(id`. `XINFO STREAM`
  and `XINFO GROUPS` go in the same read. `XINFO CONSUMERS` of each group is a third read.
- A stream's columns are `id` and the field names in the order first seen. A field that repeats in
  one entry is one more column of the same name. A name over 256 characters is cut.
- A stream page over 8 MiB keeps the entries that fit, at least one. Over 128 field columns the
  page is the `XRANGE` reply itself, written by `replyJsonOf` and held to the same budget.
- The read keeps 100 groups and 100 consumers a group at most, and `groupsCut` says when a bound
  cut them. A refused `XINFO GROUPS` is `denied` and another error is `unavailable`. The entries
  still show. `consumersState` says the same of the consumers.
- `XINFO STREAM` goes out on the first attempt only, because it holds the first and last entry.
- **JSON.** A `ReJSON-RL` key reads `JSON.TYPE` and `JSON.DEBUG MEMORY` in round 2. The memory is
  a guard. A refused `JSON.DEBUG` falls back to `MEMORY USAGE`.
- A document whose memory is 1 MiB or less is `JSON.GET key`: one `bulk` of the server's text. The
  sidecar does not parse it, so a 20-digit number keeps its digits.
- A larger object is a table of its top-level keys from `JSON.OBJKEYS key $`. A larger root of
  another type is `too-large`. A path reads one part with `JSON.GET key <path>` at any size. A
  text over 1 MiB keeps its first 1 MiB with `cut: 'values'`.
- **other.** No value command. The answer names a known module type's info command, such as `VINFO`.
- A cell (`bytesCell`) holds valid UTF-8 as its exact text, cut at a character boundary past 1 MiB.
  For bytes that are not UTF-8 it holds the hex of at most 512 KiB. The decoder keeps a leading U+FEFF.

## The read in the client

- A key's first read sends cursor `0`. Load more sends the page's `next` and `expect`.
- One read is in flight for a tab. A new read aborts the one before with an `AbortController`. A
  late answer is dropped by its generation. Stop aborts the read and keeps the value read so far.
- Another key's read holds the key on view for `KEY_HOLD_MS` (150 ms) at most, so the pane does
  not go empty between two keys. For that time `state` is still the key before, with `phase:
  'done'`, and the read of the new key is in flight. A fast answer takes its place in one step. A
  slow read shows as `reading` when the hold ends. The hold counts from the first key the user
  left. Refresh, Load more, Stop and a path read end the hold first, and then act on the new key.
  The same key again, a first key, and a key over a read that is not done read with no hold.
- A test that opens another key must wait for a new state, not only for `phase === 'done'`: the
  key before already has it.
- `mergePage` joins a string's pages as bytes. It joins a table's rows by the first cell, one time
  each: a hash's field, a set's member, a list's index, a sorted set's rank, a stream's ID.
- The columns of two stream pages join by name. The old rows get a null cell in a new column.
- A hash keeps the field TTL read of each row (`fieldTtlReads`), so a row of a page that read no
  TTLs does not show as a field with no TTL.
- A stream page past 128 field columns is a reply, and replies do not join. Load more shows the next
  page in place of the one before.
- The value stops at 50,000 rows or 16 MiB of a string. Load more is then off, and the footer
  says "The inspector stops here: read the rest with redis-cli."
- A Load more that answers `error`, `denied` or `too-large` keeps the pages read so far, with its
  words in the band. Load more is then off until Refresh (`moreRefused`). A Load more that throws
  keeps the pages too, and the user can ask again. A `gone` or `changed` answer drops the pages.
- Each answer also updates the list's fact of the key (`onFact`).

## The value views

`RedisKeyInspector` picks the view by the key's type and the value's shape. A value shows only for
an `ok` answer. The chosen tab is not saved. Another key, a new type or a path read drops it.

- **A string** has the tabs Text and Hex. A binary value opens on Hex. The default tab is fixed at
  the first page.
- The Text tab draws `redisValueTokens`: a line break, a tab and a backslash as they are. Other
  control characters, format characters and bytes that are not UTF-8 draw as escapes in the binary
  colour. A key's name uses `redisBytesText`, which escapes all of them.
- The rows are virtual, in segments of 2,000 tokens a line. While a next page exists, `shownBytes`
  holds back an incomplete UTF-8 character, so a text does not turn binary at a page edge.
- The Text tab shows the first 2 MiB with a note (`TEXT_TAB_BYTES`). The Hex tab shows each loaded
  byte. A string that holds a whole JSON document of 2 MiB at most gets a third tab, JSON.
- The Copy menu has Copy Value, Copy Value as Base64 and Copy Value Escaped. Copy Value writes the
  exact text of UTF-8 with no control but tab, LF and CR, else base64 with the byte count in the
  toast. The escaped form reads back through Go to key.
- A copy takes the bytes on view. A copy of a part says "Copied the first N bytes of M", its
  format, and "Load more to copy the rest." or, at the cap, "Read the rest with redis-cli."
- **A hash, a list, a set or a sorted set** draws in the shared result grid. `createRedisTable`
  gives the grid no tab record and no run, so nothing is saved and the grid has no rerun.
- `redisColumnLook` draws a text with a control character as escapes on one line, and bytes that
  are not UTF-8 as escapes with no `bytes` badge. An empty cell is a dim "(none)". The copies keep
  the exact cell, and a bytes cell copies as base64.
- A field TTL cell shows words such as "29m 52s" and does not count down. Its title holds the
  `PTTL` and its read time. A row of a page that read no TTLs draws a dim "Not read" with the
  reason. The header shows no type. `fitColumns="all"` fits each column to its loaded text.
- A warning strip over the grid says why a page is short (`tableNotes`). The reasons are a page that
  stops at 8 MiB, values cut at 1 MiB, or field TTLs that the server or the user's rights do not give.
- **JSON** has the tabs Tree and Raw. The tree is the shared `NestedDataViewer`, read by
  `readSqlJson`, so a number past 2^53 keeps its digits. Raw shows the exact text re-indented token
  by token (`prettyJsonText`).
- A cut or broken text has no tree and shows Raw with a note. A document over 1 MiB shows its
  top-level keys in the grid. The path field reads one part. Back and Refresh read the whole key
  again.
- **A stream** has the tabs Entries, Groups and Info. Entries is the grid, or the reply in the
  tree past 128 field columns. Groups holds the grid of the groups and the grid of their
  consumers, with notes for a refusal or a bound (`groupNotes`).
- Info is `XINFO STREAM` in the tree, and it shows only when the read has it. `replyDocumentOf`
  writes an integer as `{$numberLong}` and a double as `{$numberDecimal}`.
- **Another type** says "Monghoul has no view for this type. Read it in the console or with
  redis-cli." A known module type shows its info command with the key quoted by `redisCliQuote`,
  with Copy Command and Open in Console. Open in Console opens a console tab and runs nothing.

## The TTL

- `ttlState` gives four states from the `PTTL` of the last read, the client time of that read and
  the time now. They are "Expires in 4m 12s", "No TTL" for a negative `PTTL`, "May have expired"
  at zero, and "Unknown" for a fact with no readable `PTTL`.
- No state says that the key expired. Only a read can say it, and nothing reads at zero.
- The math is `BigInt`. A clock set back before the read shows the `PTTL` as read.
- `RedisTtlValue` holds the clock in its own state, so a tick draws one span. One `setTimeout`
  waits for the next change of the words (`nextTtlChange`): each second under an hour, each minute
  under a day, each hour above.
- The timer sleeps while the window or the tab is hidden. On return it reads the clock at once.
- An inspector read sends `PTTL` first, so Refresh and Load more start the countdown again from
  the server's value. The list rows and the hash field cells stay static.
- The fact line is `aria-live="off"`. "May have expired" shows in the warning colour, and a
  `status` element says "The TTL ran out: the key may have expired. Refresh to check."

## Gone, changed and failed reads

| State | Words | Button |
|---|---|---|
| `gone`, from a row | "This key no longer exists." | Close |
| `gone`, from Go to key | "No key with this name in db{n}." | Close |
| `denied` | "No permission to read this key." The title holds the server's words. | none |
| `changed` | "This key is now a {new}. It was a {old}." | Refresh |
| `error` | "The read failed. Redis said: {words}." | Refresh |
| `too-large` | "The value is too large to show here. Read a part of it with redis-cli." | none |
| The read threw | "The read failed. {error}" | Refresh |
| Stopped before the first answer | "Stopped before the key was read." | Refresh |
| The size moved while paging | "The key changed while you paged." | Refresh |

- The fact chips stay under `changed`, `too-large` and a `denied` value read, because the answer
  holds the key's facts. They do not show under `error`, or when the facts were refused too.
- Close (`closeInspector`) empties the inspector, keeps the list, and focuses the key list.
- Pin is off for a gone key that is not pinned. A pinned gone key can be unpinned.
- `keyActionRefusal` lets a too-large key take the key actions, so the user can delete it. It asks
  a changed key to Refresh first.

## The layout

- The split is `INSPECTOR_SPLIT` in `redisBrowser.view.tsx`: the inspector takes 55% by default
  and 75% at most. No split is saved. The pane is a `section` named "Key details".
- **The head** (`RedisInspectorHead`). The type badge sits before the name. The name is an `h2`
  with the prefix dim, two lines at most, and the full text in its title.
- The icon buttons are Rename, Refresh, Copy Name, Pin and the menu. Rename has its own button
  because it is frequent and deletes nothing. Refresh turns into Stop during a read, and into Stop
  loading during Load more. Pin says its state with `aria-pressed`.
- The menu holds Copy Name as Base64, Set TTL…, Rename… and Delete…. An off item says why.
- **The fact chips** (`RedisFactLine`). The order is TTL, Size, Memory, Encoding. The badge shows
  the type, so no chip does. A fact the key does not have is left out.
- The size reads in nouns, such as "30 fields". The memory reads "120.6 KiB in memory", and its
  title has the exact bytes and says Redis estimated them from 5 samples.
- The TTL chip has a button's ground and a clock icon. A click opens `RedisTtlForm` in place of
  the chips, because the app has no popover primitive. The form has the presets 5 min, 1 hour,
  1 day and 7 days. What it sends is on [redis-writes](redis-writes.md).
- A TTL the user cannot set stays a plain chip, not dimmed, with the reason in its title.
- **The band** (`RedisBand`). It holds the note, one outcome row and the draft strip. With no row
  it takes no space. The outcome row and the draft strip are on
  [redis-inspector-edits](redis-inspector-edits.md).
- A failed read shows two Refresh buttons on purpose. The band's button sits beside the sentence
  that says what failed. The head's icon stays, because hiding it would move the other icons.
- **The value toolbar.** One row holds the tabs, the JSON path, the edit buttons and the Copy menu.
- **The footer.** The count shows in the footer only. A table's pager takes the key's size as its
  total and Load more after the count (`tableFooterOf`). A string read in parts has
  `RedisValueFooter`. A last page shows the count it holds, because a scan's count can differ.

## How to change the common things

- **Add a view for a type.** Add a reader under `redisReaders/` and to `READERS` in
  `redisInspectorReads.ts`. Add the branch to `ValueOf` in `redisKeyInspector.tsx`.
- **Change a page bound.** Edit `RD_INSPECTOR_PAGE` in `redisLimits.ts`. The client's caps are
  `INSPECTOR_MAX_ROWS` and `INSPECTOR_MAX_STRING_BYTES` in `redisInspector.value.ts`.
- **Add a fact chip.** Add the row to `inspectorRows` in `redisBrowser.inspector.ts` and its label
  to `ORDER` in `redisFactLine.tsx`.
- **Check the look.** The scenes are the exports named `RedisKeyBrowserInspector...` in
  `src/renderer/stories/tabViews.stories.tsx`. The mock world answers `redisInspector.read`
  from `.storybook/fixtures/workspacesRedis.ts`.

## Related

- [redis](redis.md): the map of the Redis pages
- [redis-key-browser](redis-key-browser.md): the list that opens a key, and Go to key
- [redis-inspector-edits](redis-inspector-edits.md): staged edits of a value and the draft strip
- [redis-writes](redis-writes.md): Set TTL, Rename and Delete
- [redis-ai-access](redis-ai-access.md): the MCP read that uses the same readers
