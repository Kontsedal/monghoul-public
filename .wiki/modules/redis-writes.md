---
title: Redis writes (console writes, key actions, bulk actions and write safety)
type: module
covers:
  - src/sidecar/providers/redis/run/redisReview.ts @10962062a735
  - src/shared/providers/redis/redisWriteReview.ts @2980fbd1d25a
  - src/sidecar/providers/redis/run/redisWrites.ts @14aba03b4356
  - src/sidecar/providers/redis/run/redisExecutor.ts @b3c7dcca87e4
  - src/sidecar/query/redisTabs/redisTabsRun.ts @8a016073184e
  - src/sidecar/workspace/tabs/redisTabRuns.ts @3633a24e8abe
  - src/renderer/workspace/providers/redis/redisWriteConfirm.ts @592f0b4d2454
  - src/renderer/workspace/providers/redis/redisRunPrepare.ts @bd511d141f30
  - src/renderer/features/redis/console/redisConsole.result.ts @e3b5735570d8
  - src/shared/providers/redis/redisKeyPlans.ts @602316030d57
  - src/sidecar/providers/redis/inspector/redisKeyCheck.ts @279bfa9e6de0
  - src/sidecar/query/redisTabs/redisTabsApply.ts @7035a7dfa182
  - src/renderer/features/redis/keyActions/redisBrowser.keyWrites.ts @25a51c484799
  - src/renderer/features/redis/keyActions/redisBrowser.keyRequests.ts @966a8dd23d0b
  - src/renderer/features/redis/browser/redisBrowser.listPort.ts @58a5dadb4e25
  - src/renderer/features/redis/keyActions/redisKeyForms.tsx @17a290ef3e60
  - src/renderer/features/redis/keyActions/redisNewKeyForm.tsx @873f6a7a2d30
  - src/renderer/features/redis/keyActions/redisKeyLock.tsx @9094a059a78a
  - src/renderer/features/redis/inspector/redisInspectorHead.tsx @905a25cb73ad
  - src/shared/providers/redis/redisBulk.ts @65eb742f5b21
  - src/sidecar/providers/redis/catalog/redisBulk.ts @f13ae727339e
  - src/sidecar/query/redisTabs/redisBulkRouter.ts @4d154c7c57ca
  - src/renderer/features/redis/browser/redisBrowser.selection.ts @332b8ecc4533
  - src/renderer/features/redis/keyActions/redisBrowser.bulk.ts @338b31c6a9fe
  - src/renderer/workspace/providers/redis/redisBulkConfirm.ts @81ddc949d0c9
  - src/renderer/features/redis/keyActions/redisBulkBar.tsx @1719b3d807bd
  - src/shared/providers/redis/redisCheckDraft.ts @fc001b2e59a7
  - src/renderer/workspace/providers/redis/openRedisCheck.ts @294f77caf896
  - src/sidecar/providers/redis/inspector/redisKeyPlanSchema.ts @0aeae0f34350
  - src/sidecar/providers/redis/run/redisReceiptResult.ts @2beb64157f88
edges:
  - {type: uses, target: redis.md}
  - {type: uses, target: redis-inspector-edits.md}
  - {type: uses, target: redis-console.md}
  - {type: uses, target: redis-key-browser.md}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/run/__tests__/redisReview.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/catalog/__tests__/redisBulk.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/run/redisWrites.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/inspector/redisKeyWrites.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/run/redisWriteSafety.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/keyActions/__tests__/redisBrowser.keyWrites.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Redis writes

This page covers the writes the user starts: a console write, a key action, a bulk action on
selected keys, and the rules that keep a write safe. The key actions are New Key, Set TTL, Remove
TTL, Rename and Delete. Read it before you change a write, its review or its outcome. Staged edits
of a value are on
[redis-inspector-edits](redis-inspector-edits.md), an assistant's on
[redis-ai-access](redis-ai-access.md).

The trap: Redis has no rollback and no commit step. A write with no reply after the send has the
outcome `unknown`, and no code may send it again.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/redis/run/redisReview.ts` | The review's reasons, the `TYPE` reads and the review text. |
| `src/sidecar/providers/redis/run/redisWrites.ts` | `runRedisWrite`: one write with its receipt. |
| `src/sidecar/query/redisTabs/redisTabsRun.ts` | The console's routes: `prepareWriteReview` and `execute`. |
| `src/sidecar/query/redisTabs/redisTabsApply.ts` | `prepareApply` and `applyPlan` for a key plan or a change plan. |
| `src/shared/providers/redis/redisKeyPlans.ts` | `RedisKeyPlan`, its commands and `redisPlanText`. |
| `src/shared/providers/redis/redisBulk.ts` | `RedisBulkAction` and the bounds `RD_BULK`. |
| `src/sidecar/providers/redis/catalog/redisBulk.ts` | `countPatternKeys` and `runBulkAction`. |
| `src/sidecar/query/redisTabs/redisBulkRouter.ts` | `redisBulk.prepare` and `redisBulk.run`. |
| `features/redis/keyActions/redisBrowser.keyWrites.ts` | The key actions in the window. |
| `features/redis/keyActions/redisBrowser.bulk.ts` | The bulk actions in the window. |

The renderer paths in the table are under `src/renderer/`.

## When a write may run

- A read-only profile refuses a write before anything runs. It reads no key and opens no
  connection for the refused write.
- An executor with no receipts model refuses each write (`WRITES_UNAVAILABLE_TEXT`), so such a
  write fails closed.
- `needsRedisWriteReview` asks a review for a destructive write and for a write-protected profile.
- A text the plan refuses stores its refusal with `profileForRefusal`, so it does not connect and
  asks no password. The executor refuses such a policy with `REFUSED_BEFORE_SEND_TEXT`.
- The window asks a password only after the route answers `PASSWORD_REQUIRED`. It then sends the
  Run one more time.

## The review of a console write

`redisReviewStatic` gives the reasons that the arguments alone show:

| Reason | Commands |
|---|---|
| Many keys or a range | `DEL` or `UNLINK` of more than one key, `XTRIM`, `LTRIM`, `ZREMRANGEBY*` |
| Stream state | `XGROUP DESTROY`, `XGROUP DELCONSUMER`, `XGROUP SETID`, `XSETID` |
| A whole value | `RESTORE` with `REPLACE`; `JSON.DEL`, `JSON.FORGET`, `JSON.CLEAR` of the whole document |
| `expire-now` | `EXPIRE`, `PEXPIRE` of 0 or less; `EXPIREAT`, `PEXPIREAT` not after the review's clock; `GETEX`, `SET` with a passed `EXAT` or `PXAT` |
| `field-expire-now` | The same for the `HEXPIRE` family, `HGETEX` and `HSETEX` |

- It also gives the keys that only the server can check: the target of `RENAME` and the keys of
  `MSET`. The others are the destination of a store form, `COPY` with `REPLACE`, and the key of `SET`.
- The review reads each option word by word, so a key named `REPLACE` is a key. The walk skips
  the value of `EX`, `PX`, `EXAT`, `PXAT`, `IFEQ`, `IFNE`, `IFDEQ` and `IFDNE`.
- `redisDynamicReasons` sends one pipeline of `TYPE` for at most 64 keys (`REVIEW_TYPE_READS`).
  A key that exists is a reason. The key of `SET` is a reason only when it holds another type.
- `SETEX` and `PSETEX` overwrite a key of any type, so the review checks them as it checks `SET`.
- `SET` with `NX` or `GET` asks no type question. `SET` of a key that a `DEL` or `UNLINK` of the
  same text deleted before it asks none too.
- `MSETNX` and `PFMERGE` replace nothing, so the review does not check them.
- An error reply to `TYPE`, or too many keys, gives `not-checked-existing`, so the user is asked.
- A `TYPE` read that cannot reach the server ends the Run with `REVIEW_READ_FAILED_TEXT` after
  5 seconds at most (`REVIEW_READ_MS`). Nothing is sent.
- `redisReviewText` writes one command a line, with each argument as escaped bytes. It cuts a
  value at 512 bytes and a key at 2 KiB, and it says what it left out.

## The token and the confirm

- `redisTabs.prepareWriteReview` reads the server's keys, and `execute` reads them again.
- The token binds the tab, its request revision, the profile's revision, the database,
  `redisExecutionDigest` and the sorted reason codes. The route consumes the token before anything
  registers.
- A write that became destructive after the review is `write-review-invalid`. The window asks the
  review one more time, and the second confirm starts with `REVIEW_AGAIN_TEXT`. A second such
  refusal shows a toast.
- A review that is no longer needed answers `write-review-not-needed`. The window sends the Run
  one more time with no token.
- `redisWriteConfirm` shows the app's shared confirm with the title "Write-Protected Connection"
  or "Destructive Write". It shows the connection, `db<n>`, the reasons and the exact commands as
  escaped bytes. It ends with "Redis cannot undo a write." and the button Execute Anyway.
- A protected block with no reason lists its commands by name (`commandNames`) and not as `MULTI`.
- Cancel sends nothing and keeps the text. A token near its end is asked again
  (`REVIEW_MARGIN_MS`), and the confirm shows again only when the facts changed.
- While the review reads the keys and the confirm is open, the console's phase is `reviewing`.
  The last reply stays, Run is off, and a second Run starts nothing.
- Each review flow holds its own `AbortController`. Stop aborts it, so no confirm opens after
  the key read, and a yes after the Stop sends nothing.
- `ConfirmProvider` answers an open confirm Cancel when a second confirm replaces it.

## How a console write runs

- `runRedisWrite` follows one order: register, lease, recheck of the profile, `executing`, one
  socket write, reply, settle. Nothing is awaited between the recheck and the send.
- A Redis command commits when the server runs it, so the receipt has no `commit-pending` phase.
  `ProviderWriteReceiptsModel.settle` takes `executing` for an engine in `NO_COMMIT_STEP`.
- A receipt keeps the command's name only and no reply. A write logs no returned count.

| What happened | Receipt | What the console shows |
|---|---|---|
| A reply | `committed` | The reply with a Committed badge. |
| An `EXEC` array with an error | `committed`, notice `block-failed` | Each reply in place and a Partly failed badge. |
| A block's reply cut at `item-limit` or `byte-limit` | `committed`, notice `block-reply-cut` | A warning, because a command past the cut may have failed. |
| An error reply, or a pop the server unblocked | `rolled-back` | The error. The server changed nothing. |
| A lost connection, the deadline or a Stop after the send | `unknown` | "Write outcome unknown" in the warning tone, Copy, Check keys and no Retry. |
| Nothing sent | `not-dispatched` | "Not sent", the NOT SENT pill and Retry. |
| A read-only or protected refusal | none | Not run. |

- A `value-limit` or `depth-limit` cut keeps each reply, so it adds no notice. A Stop during the
  lease ends before the `executing` step.
- A repeated operation ID answers from its receipt and sends nothing. The console then says "The
  write ran. Monghoul did not keep its reply."
- `RedisTabRuns.bindWriteReceipts` takes the receipts model. The startup sweep gives a tab whose
  receipt is `executing` the result `unknown`, with no Retry. A receipt still `registered` gives
  "Not sent" (`recoveredPhase`).

## Key actions

- A `RedisKeyPlan` has a kind. `expire` sends `EXPIRE`, `persist` sends `PERSIST` and `delete` sends
  `UNLINK`. `rename` sends `RENAMENX`, or `RENAME` with `replace`.
- `create` sends `MULTI`, the command of one first part, `EXPIRE` when a TTL is set, and `EXEC`. A
  string has its TTL in `SET NX EX`. JSON uses `JSON.SET NX`.
- The plans take the route of the inspector's edits: `redisTabs.prepareApply` and
  `redisTabs.applyPlan`, which parse `redisPlanSchema`. The sidecar builds the commands itself.
- `redisKeyCheck.ts` reads `TYPE` with no `WATCH` for a key action, because the action means the
  key and not a value. `none` is `gone`, and another type is `changed`.
- New Key sends `WATCH` and then needs `TYPE` `none`, so a TTL cannot land on an old key.
- `planReview` decides the review for each plan. Delete adds `delete-key`. `RENAME` onto a key that
  exists gets `rename-existing`. The token binds the subject `key:<type>:<key>` and the reasons.
- `applyAnswerOf` reads a 0 reply by the action. It answers `exists` for a name that is taken.
- `createRedisKeyWrites` runs one action at a time, and none while the draft applies. The
  draft's Apply waits while a key action runs. A key action runs at once and is not staged.
- **Rename** reads the review of `RENAME` first. With `rename-existing`, one confirm names the
  target, its button is "Replace <key>", and a yes runs `RENAME` with that token. With a free
  target, `RENAMENX` runs. Therefore `RENAME` does not run with no confirm, and a protected profile
  asks one time. A target made between the review and `RENAMENX` is reviewed one more time.
- **Delete** asks "Delete <key>?" with the button Delete Key, in the danger tone.
- Set TTL and Remove TTL keep a draft and read the key again. Rename and Delete ask the draft's
  guard (`pendingEdits.ask`) and discard the draft only after a commit.
- New Key and Rename refuse an empty key name. A key action refreshes or clears the inspector
  only when its own key is on view.
- `keyActionRefusal` says why a key takes no action now. A key that is too large, or whose value
  read failed, takes the key actions when its type is known. A changed key needs a Refresh first.

## Where the key actions are

- The head has Rename as an icon button. Its menu has Set TTL, Rename and, in a last section,
  Delete. An item that is off says why.
- A click on the TTL chip opens `RedisTtlForm` in place of the chips, because the app has no
  popover primitive. The form has a whole number and a unit, Set TTL, Remove TTL and Cancel.
- `RedisTtlPresets` gives buttons for 5 min, 1 hour, 1 day and 7 days. The form says "The time
  starts when you click Set TTL."
- Rename turns the name into `RedisRenameForm`, which reads text as Go to key does.
- The key list's menu holds Set TTL, Rename and Delete after the copy and pin rows. F2 and
  Delete in the list ask Rename and Delete.
- `createRedisKeyRequests` opens the key through the guard, as a click does, and runs the action
  after the read. Its form gives the focus back to the list. A refused action says why in a toast.
- `RedisNewKeyForm` takes the inspector's pane, with the list in view. It checks the plan's rules
  before the route, and a refusal shows under its own field. `redisInspector.write` tells it
  whether the tab may write with no key read.
- The form shows the commands that Create sends (`redisPlanText`), after the name and the TTL are
  valid. An unknown outcome opens the key through the guard, and a no keeps the form open.

## What a key action does to the list

- `redisBrowser.listPort.ts` adds a key only to a scanned list whose pattern and type filter
  match it. `redisGlobMatch` is Redis's glob on bytes. It goes back only to the last `*`, so its
  cost is at most the pattern's length times the key's length.
- A removal bumps `scanEpoch`, so the group trie is built again. A cursor on a removed row goes to
  the next row. A rename's cursor goes to the new name when the list shows it.
- A page of a scan action that ran during a removal leaves that key out. The next action clears
  that set.

## Bulk actions

- `RedisBulkAction` is `delete` or `expire` of a list of keys, or `pattern` with an optional
  type. `redisBulk.prepare` and `redisBulk.run` take the tab's ID, so a closed tab stops the run.
- A selection holds 56,000 keys and 40 MiB of names at most (`RD_BULK`), and no key twice. A tab
  cannot load more, so Select All and then Delete fits.
- Each bulk action asks, on any connection: `bulk-delete`, `bulk-expire` or `pattern-delete`. The
  token binds the tab, the profile's revision, the database, the kind and the action's digest.
- A pattern is `SCAN cursor MATCH p COUNT 1000 TYPE t` from cursor 0, each key one time by its
  bytes. The count stops at 15 seconds, 1,000,000 keys or 64 MiB of names. The run stops at 30
  minutes or the same key bounds. A count of 0 answers with no token.
- The run sends `UNLINK key` or `EXPIRE key seconds`, one command a key, in pipelines of 500.
  Therefore an ACL refusal fails one key and not the batch. Nothing is sent again.
- Stop ends the run between two batches. Twenty `NOPERM` refusals with nothing written end
  `denied`. A stop-class error such as `OOM` or `READONLY` ends `failed` with the server's words,
  after the run counts the replies of its batch. A lost connection ends `lost`, also after a Stop.
- The route runs one bulk action a tab and answers `CONFLICT` to a second. It reads the profile
  before each batch and stops on a new revision, read-only or new write protection.
- A selection's summary lists each refused key by its place. A pattern's lists the first 50.
- The run is one operation of kind `admin` and one log row, with no key, no pattern and no write
  receipt.

## The selection and the bulk bar

- A click selects one key and opens it. Ctrl or Cmd adds one key. Shift, also with an arrow,
  takes the range from the anchor, or from the cursor with no selection.
- Space toggles the cursor's key. Ctrl+A takes the shown key rows. Escape clears two or more. A
  modifier click does not open the inspector.
- `shown` is the selected keys that the list shows. The actions write those only. Scan more keeps
  the selection. A new scan and a profile edit clear it.
- The list has `aria-multiselectable`. Each key row passes `selected` from the set, so the
  inspected key is not announced as selected by itself.
- For two or more keys, `RedisBulkBar` shows the count with Set TTL, Delete and Clear, and the TTL
  form. It also shows the run with Stop, and the outcome with Scan and Dismiss.
- The list's menu has Select All Loaded Keys, the bulk rows on a key of the selection, and Delete
  Keys Matching Pattern. Delete with two or more keys selected asks the bulk delete.
- `redisBulkConfirm` shows the count, the commands of the first 5 keys, and "at least" for a
  count that stopped. It says that a pattern run deletes the keys that match when it runs.
- A delete takes the reached keys, less the refused keys, out of the list in one pass. Set TTL
  forgets the facts of the selected keys and reads the inspector's key again.
- A complete pattern run of the tab's own pattern and type scans again, because the filters do
  not prove which loaded keys went. Another end offers Scan. A lost answer is unknown, with Scan.
- No bulk action starts while another is in its review, confirm or run, or while a key action or
  the draft's Apply runs.

## After an unknown outcome

- A lost window reply (`isLostReply`) is an unknown outcome in the draft and the key actions.
  The line names the keys to check, the inspector reads the key again, and nothing is sent again.
  The line of a key action stays in view when the key it may have deleted or renamed is gone.
- A lost reply of a call that the route refused for want of a review is not unknown. The rule is
  on [redis-inspector-edits](redis-inspector-edits.md).
- The console offers Check keys for a write that may have run. `redisWrittenKeys` reads the keys
  that a text's writes name, with the family of each write.
- `redisCheckDraftText` gives `TYPE`, `PTTL` and one bounded read a key. It does not hold the
  write, because the console has no comment syntax.
- `openRedisCheck` opens the draft as a console for 10 keys at most (`CHECK_KEYS_MAX`) and runs
  nothing. The title is "Check <first key>", with "and N more". It cuts the key at 40 characters.
- The draft quotes a key with `redisCliQuoteText`, and the tokenizer reads it back to the same
  bytes. `GEOADD` and `GEOSEARCHSTORE` get the zset read. `PFADD` and `PFMERGE` get the string read.
- A Previous result of another window's run has Check keys off. This window's executed text wins
  over an edit of the text.

## How to change the common things

- **Add a destructive reason.** Add the code and its label to `REDIS_REVIEW_LABELS`, give it in
  `redisReviewStatic`, and add a case to `src/sidecar/providers/redis/run/__tests__/redisReview.unit.test.ts`.
- **Add a key action.** Add the kind to `RedisKeyPlan` and `redisKeyPlanSchema.ts`, its check to
  `redisKeyCheck.ts`, its 0 reply to `applyAnswerOf`, and its run to `createRedisKeyWrites`.
- **Change a bulk bound.** Edit `RD_BULK`. Keep `selectedKeys` at or over what a tab can load.
- **Prove a lost reply.** Use `tests/helpers/servers/redisLossyProxy.ts` in `redisWriteSafety.integration.test.ts`.
  The proxy counts commands, loses one reply, holds a block, or refuses `HELLO` to force RESP2.

## Related

- [redis](redis.md): the map of the Redis pages
- [redis-inspector-edits](redis-inspector-edits.md): staged edits of a key's value
- [redis-console](redis-console.md): the classifier and the console's run
- [redis-key-browser](redis-key-browser.md): the list that the key actions change
- [redis-data-transfer](redis-data-transfer.md): Import keys
