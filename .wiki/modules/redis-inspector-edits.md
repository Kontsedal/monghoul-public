---
title: Redis inspector edits (the draft, the plan, the apply and the recheck)
type: module
covers:
  - src/shared/providers/redis/redisChangePlans.ts @71684e74bffe
  - src/shared/providers/redis/redisApply.ts @d45dcb613c13
  - src/sidecar/providers/redis/inspector/redisChangePlanSchema.ts @9d8d4ac47835
  - src/sidecar/providers/redis/inspector/redisApplyCheck.ts @bde0ed9eca13
  - src/sidecar/providers/redis/catalog/redisCatalogService.ts @49ff04228d93
  - src/sidecar/query/redisTabs/redisTabsApply.ts @7035a7dfa182
  - src/sidecar/query/redisTabs/redisApplyAnswer.ts @d1da0a92ed07
  - src/renderer/features/redis/inspector/redisInspector.edit.ts @af24cfb27bb8
  - src/renderer/features/redis/inspector/redisInspector.direct.ts @89481c72f2a6
  - src/renderer/features/redis/inspector/redisStagedChange.ts @6c88a6a41b0f
  - src/renderer/features/redis/inspector/redisInspector.editRules.ts @328af559f706
  - src/renderer/features/redis/inspector/redisInspector.editActions.ts @c8965ea3c4b7
  - src/renderer/features/redis/inspector/redisInspector.editForm.ts @eedb5c2ae59e
  - src/renderer/features/redis/inspector/redisInspector.cellEdit.ts @5b807aaa55a2
  - src/renderer/features/redis/inspector/redisInspector.recheck.ts @a43fac68dd86
  - src/renderer/features/redis/inspector/redisInspector.band.ts @3474cdb8baa9
  - src/renderer/features/redis/inspector/redisBrowser.edit.ts @34600673e82e
  - src/renderer/features/redis/values/redisJsonText.ts @a53842267c25
  - src/renderer/features/sqlQuery/edit/providerQuery.gridEdit.ts @a3989072a7a9
  - src/renderer/features/redis/inspector/redisEditBar.tsx @ea4e824d512d
  - src/renderer/features/redis/inspector/redisDraftStrip.tsx @da8951a3e344
  - src/renderer/features/redis/inspector/redisBand.tsx @f88c5f8bd44e
  - src/renderer/features/redis/values/redisTableValue.tsx @7437e74ad891
edges:
  - {type: uses, target: redis.md}
  - {type: uses, target: redis-writes.md}
  - {type: uses, target: redis-key-inspector.md}
  - {type: tested-by, target: ../../src/shared/providers/redis/__tests__/redisChangePlans.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/redis/inspector/__tests__/redisApplyCheck.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/query/redisTabs/__tests__/redisTabsApply.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/redis/inspector/redisApply.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/inspector/__tests__/redisInspector.edit.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/inspector/__tests__/redisInspector.direct.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/inspector/__tests__/redisInspector.editActions.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/inspector/__tests__/redisInspector.editForm.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/inspector/__tests__/redisInspector.cellEdit.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/inspector/__tests__/redisInspector.recheck.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/inspector/__tests__/redisDraftStrip.view.client.test.tsx}
last_verified: 2026-12-23
confidence: high
---

# Redis inspector edits

The key inspector edits the value of one key through a draft. The user stages changes, the window
builds one change plan, and the sidecar checks the key and writes one `MULTI` block. This page
covers the draft, the plan, the apply, the recheck and the views that stage a change. Read it
before you add an edit, or change what an Apply compares. The review, the token and the outcomes
of a write are on [redis-writes](redis-writes.md).

The trap: each change keeps what the inspector showed as its `before`, and the server compares it
before the write. A path that writes with no server compare can overwrite another client's
change.

## Where the code is

| File | What it holds |
|---|---|
| `src/shared/providers/redis/redisChangePlans.ts` | The change plan of one key and its commands. |
| `src/sidecar/providers/redis/inspector/redisChangePlanSchema.ts` | The strict parse of a plan in the sidecar. |
| `src/sidecar/providers/redis/inspector/redisApplyCheck.ts` | `checkRedisPlan`, `checkPlanParts`, `checkKeep`, `keptFieldTtls`. |
| `src/sidecar/query/redisTabs/redisTabsApply.ts` | `redisTabs.prepareApply` and `redisTabs.applyPlan`. |
| `features/redis/inspector/redisInspector.edit.ts` | `createRedisInspectorEdit`: the draft and its Apply. |
| `features/redis/inspector/redisInspector.direct.ts` | `createRedisDirect`: an edit that writes when it is saved (Stage edits off), its delete confirm and its Undo. |
| `features/redis/inspector/redisStagedChange.ts` | `RedisStagedChange` and `stagedKind`. |
| `features/redis/inspector/redisInspector.editRules.ts` | Which key and which cell the inspector may edit. |
| `features/redis/inspector/redisInspector.editActions.ts` | `editActionsOf`: the actions of a key and a row. |
| `features/redis/inspector/redisInspector.editForm.ts` | `createRedisEditForm`: the one open form. |
| `features/redis/inspector/redisInspector.cellEdit.ts` | The adapter of the table to the grid's cell editor. |
| `features/redis/inspector/redisInspector.recheck.ts` | `draftMatchesRead`, `draftUnchecked`, `rebasedDraft`. |
| `features/redis/inspector/redisInspector.band.ts` | The band's rows and `addedNote`. |
| `features/redis/inspector/redisBrowser.edit.ts` | The wiring of the draft, the guard and the routes. |
| `features/redis/inspector/redisEditBar.tsx` | `RedisEditBar`: the actions as buttons, and the form. |
| `features/redis/inspector/redisDraftStrip.tsx` | `RedisDraftStrip`: the staged list and its buttons. |

The renderer paths in the table are under `src/renderer/`.

## The change plan

- A plan holds the changes of one key of one type. Bytes are base64, and a score is text, so
  `0.10` stays `0.10`.
- A plan holds at most 100 changes and 1 MiB of text (`PLAN_CHANGES`, `PLAN_TEXT_BYTES`).
- The sidecar parses the plan strictly and builds the `MULTI` block itself. It does not take a
  client's text.
- The commands of each type:

| Type | Commands | The check's read |
|---|---|---|
| hash | `HSET` of the fields set, then `HDEL` of the fields deleted | `HMGET` |
| list | `LSET` by index. No item is added or removed. | `LLEN`, then `LINDEX` |
| set | `SADD` and `SREM` | `SISMEMBER` |
| zset | `ZADD` and `ZREM` | `ZSCORE` as text |
| stream | `XADD` and `XDEL`. An entry is not edited. | `XRANGE key id id` of a deleted entry |
| string | `SET key value KEEPTTL`, so the key keeps its TTL | `STRLEN`, then `GET` |
| JSON | `JSON.SET key $ value XX` of the whole document | `JSON.GET` |

- A plan that overwrites hash fields sets their field TTL again in the block. The check reads
  `HPEXPIRETIME`, and the block sends `HPEXPIREAT` before `EXEC` (`keptFieldTtls`). Only the
  server's "unknown command" means a server with no field TTLs. Any other answer, such as NOPERM
  under an ACL, stops the write with `FIELD_TTL_UNREAD`, because the edit would drop the TTLs.

## The apply on the server

- `redisTabs.applyPlan` runs the plan through the coordinator with no tab. Therefore the console's
  result and its run mark stay as they are.
- A write-protected profile needs a token. The token binds the tab, the subject `apply:<key>`,
  the block's digest and the sorted reasons.
- The confirm of a plan adds that Monghoul checks the values first, and that it does not see a
  value changed and set back.
- The executor passes `checkRedisPlan` as the write step's check. The check runs on the leased
  connection before the `executing` step.
- The check sends `WATCH key` first, then `TYPE` and the reads in one pipeline. WATCH comes first,
  so a change during the reads also makes `EXEC` answer null.
- A type of `none` is `gone`. Another type is `changed`.
- `LLEN` comes first because an index moves when the list changes. `GET` runs only when the
  length matches, so a value that grew is not read whole.
- An added stream entry has no compare. A deleted one is only checked to exist, because an entry's
  fields do not change.
- A compare that differs writes nothing and settles `not-dispatched`. The answer says "Another
  client changed the value you edited. Nothing was written.", or names a count of the values.
- An `EXEC` that answers null after the check is the late conflict: `rolled-back` with
  `writeOutcome: 'conflict'`.
- An add of a part that the key holds is `PART_EXISTS` and not a conflict.
- `applyAnswerOf` maps the stored result to a `RedisApplyAnswer`.

## How much the check reads

- The reads keep one byte more than the longest value the plan compares (`checkKeep`). A value
  that grew is cut, and a cut value differs.
- A value past the reader's 64 MiB bound is so a conflict and not a limit error.
- The keep is at least the reader's 64 KiB line bound, so an error line such as `NOPERM` keeps
  its words. `TYPE` goes with no keep. The string's `GET` reads in the keep too.

## The draft

- `createRedisInspectorEdit` holds the staged changes of the key on view, one change a part.
- A second stage of one part replaces the first. A value equal to its baseline unstages the part.
- One draft holds one key. A stage of another key is refused. A pin's Go to key asks first, and
  Scan keeps the key on view.
- `redisBrowser.edit.ts` registers the tab's pending edits. The window asks before the tab closes,
  another key opens, or Close empties the inspector.
- The inspector read's `write` is `allowed`, `read-only` or `unknown`. It comes from the route,
  which reads the profile's access mode. `unknown` means the route could not read the profile, or
  the window has no answer yet. An edit stays refused then, and a key that is still reading says
  "Wait until the key is read." first.
- A draft that removes the last field or member says that Redis deletes the key (`lastPartText`).
- Apply sends `redisTabs.applyPlan`. On `write-review-required` it asks `prepareApply`, shows the
  confirm, and applies one time with the token. The window names the operation of each Apply.
- The route keeps the calls it refused for want of a review (`ApplyRefusals`, the newest 256).
  After a lost reply, `prepareApply` with `refusedOperationId` answers `firstCallRefused`. Only
  then `reviewBeforeWrite` shows the confirm. A profile turned protected later stays unknown.
- After Apply:

| Outcome | The draft |
|---|---|
| A commit, also in part | Dropped, and the key is read again. A second Apply would repeat the write. |
| A conflict | Kept as stale, and the key is read again. |
| A changed type or a gone key | Kept as stale. |
| Unknown | Kept as stale, so Apply cannot send twice. It stays unknown after its read. |
| An error or a refusal | Kept. |

- A committed Apply keeps the parts it added (`addedPartsOf`), and the band says where they are.

## Stage edits off

A Redis profile can turn off Stage edits (`stageEdits: false`). An edit is then written when the
user saves it.

- The controller reads the setting from the profile's view (`stagesEdits`). A view that is not read
  yet stages.
- The form and the cell editor stage through `direct.stage`. It writes only while the draft holds
  no change and is not stale (`direct.saves`). Else it stages, and the band works as before.
- A write stages the one change and calls `edit.apply()`. The check, `WATCH`, the compare and the
  write-protected confirm with its token stay. A failed or refused write keeps the change staged.
- While the write or a read of the key runs, `direct.locked` turns the form's lock on with
  `REDIS_WRITING_TEXT`, so no edit opens on the old rows. Tab keeps the next row by its part (a
  field, an index or a member), and its cell opens when the read lands.
- A delete of a field, a member or an entry asks first (`removeConfirm`). The question says when
  the last field or member goes, so Redis deletes the key. A read while the question is open
  deletes nothing (`READ_AGAIN_DELETE_TEXT`).
- **Undo.** A committed change of one value (`hash-set` or `zset-set` of a part that was there,
  `list-set`, `value-set`) keeps its change. The band's "1 change applied." line offers Undo while
  it shows. Undo stages the reverse change, whose `before` is the value the write set, so the
  server's compare checks it. Its own line offers no Undo.
- The cell editor's and the form's word is Save, and the hint says "Enter saves.".

## The stale draft and the recheck

- A stale draft stages nothing and applies nothing. Copy draft and Discard stay on.
- A draft turns stale after a conflict, a changed type, a gone key, an unknown outcome, a
  profile edit, and a Refresh with changes pending.
- The read after a Refresh takes the stale state away when `draftMatchesRead` finds each staged
  part on view as the change was made from. A Refresh after a failed one checks again
  (`fromRefresh`).
- A profile edit, a conflict and an unknown outcome stay stale after a read.
- `draftUnchecked` is true when no staged part on view differs and one part is not on view. The
  strip then says "The read did not show every edited value. Check them reads those on the
  server." with the button Check them.
- Check them calls `RedisCatalog.checkParts`, which runs `checkPlanParts` on the browse
  connection: `TYPE` and the plan's reads, with no `WATCH` and no write, in `checkKeep(plan)`.
- A match makes the draft usable. A change, a gone key or another type makes it stale with the
  words. A failed check says why and can run again.
- `checkPlanParts` answers `exists` for an add of a part another client added. The draft stays
  usable with the words, as after Apply's `PART_EXISTS`.
- A Check them answer that a newer read overtook is dropped.

## Keep my changes

- After a conflict, and after the read of the new value is done, the strip offers Keep my
  changes. It shows only when `canRebase`. A failed read says "Refresh the key first."
- `rebasedDraft` takes each part's `before` from the read. A change that the new value makes moot
  goes. The draft is then usable, and nothing is written.
- Apply still runs `WATCH` and the server's compare after Keep my changes.
- Each staged line of a part another client changed says its value now, such as
  `(now "theirs")` or `(now deleted)`. Keep my changes counts the values Apply writes over.
- The band's outcome line refuses Keep my changes for: a part not on view, a key of another type,
  a list of another length and an unknown outcome.
- A list item has no name. For this reason Keep my changes refuses a list item that changed at its
  index (`KEEP_LIST_TEXT`), also when it now holds the user's value.
- An add of a hash field or a scored member that another client added with another value stays an
  add and is refused (`KEEP_EXISTS_TEXT`).
- `partOf` tells a part that is not loaded from a value the edit cannot hold: a cut cell, a binary
  cell, or a large string or JSON value. The second kind points to Copy draft and the console.
- A Refresh whose read showed a difference offers no Keep my changes. The offer comes after an
  Apply or a Check them that found a conflict.

## What the inspector may edit

- `keyEditRefusal` and `cellText` in `redisInspector.editRules.ts` turn the route's `write` and
  each cell into a refusal in words.
- A cell is editable when it is exact UTF-8 text with no cut. A binary or cut cell says "Edit it
  in the console."
- A string or a JSON document is editable when the whole value is read, is text and is under
  256 KiB (`EDIT_VALUE_BYTES`).
- A JSON key is edited as its whole document and not as a part read by a path.
- A text with a carriage return that is not part of an all-CRLF text is refused, because a text
  box turns it into a line break. An all-CRLF text keeps its CRLF.
- The actions of `editActionsOf`:

| Type | Value actions | Row actions |
|---|---|---|
| hash | Add Field | Edit Value, Delete Field |
| list | none | Edit Item |
| set | Add Member | Remove Member |
| zset | Add Member | Edit Score, Remove Member |
| stream | Add Entry | Delete Entry |
| string, JSON | Edit Value | none |

- An add refuses an empty name or member, and a name that is on view.
- Add Entry's form adds a field and value pair with `addPair`. The entry ID is `*`, two numbers, or
  a number and `*`, such as `5-*`.
- A JSON document's Edit Value opens pretty-printed (`prettyJsonText`) and writes the text compact
  (`compactJsonText`). A change of the indent only is "Nothing changed."
- Redis removes a JSON document that a path delete leaves empty, and Valkey keeps `{}`. The
  inspector writes the whole document, so its edits do not meet this difference.

## Where a change is staged

- `RedisEditBar` shows the value actions as buttons in the value toolbar, and the row actions
  after them. A row action acts on the one row of `grid.rowSelection` and says "Select one row
  first" with none.
- The row's context menu holds the same row actions, through the `extras` of
  `createTabularMenus`. `scope` on each `RedisEditAction` splits row actions from value actions.
- `createRedisEditForm` holds the one open form. A form with a multi-line field takes the value
  area when its start value has a line break or over 200 characters (`AREA_FORM_CHARS`). A short
  form is a row under the toolbar. Enter stages a one-line field, and Escape cancels.
- A hash value, a list item and a zset score open in the cell. `redisInspector.cellEdit.ts`
  adapts the table to `GridEdit`, the interface that the shared grid and the SQL editor read.
- The cell editor stages through `RedisEditForm.stageValues`, so the lock, `make` and the draft
  are one path with the menu.
- The row menu's Edit Value opens the cell editor. It falls back to the form only for a row that is
  not on the grid's page. Another refusal of the cell shows its words.
- The footer hint of a hash or a list says "Double-click a value to edit it; right-click a row for
  more." `HINTS` in `redisTableValue.tsx` holds the hints of the other types.
- A key the profile may not write shows no bar. Its row edits show off in the menu
  with the key's refusal, which comes before a cell's own.
- An action that is off says why in its `title`. An off button of the value toolbar keeps its
  focus with `aria-disabled`.
- A row edit clicked after the key turned read-only says why in a toast.
- A new table or another key that closes a cell edit with typed text says so in a toast: "The key
  was read again.", "Another key was opened." or "The details were closed."
- The cell editor's toolbar shows the edit's label in place of the type chip (`toolbarLabel`).

## The draft strip and the band

- `RedisDraftStrip` shows the count of pending changes, the staged list, Discard and Apply. The
  count is semibold in the warning colour, as the SQL strip's count.
- `stagedKind` gives `add`, `change` or `delete`. Each staged line starts with Added, Changed or
  Deleted and ends with Undo.
- The grid marks a staged cell and a deleted row (`markOf`). A part that is not in the loaded
  rows shows in the strip only.
- A stale draft shows its words with the buttons Copy draft, and Discard and Refresh. Copy draft
  shows only when the draft is stale.
- After a conflict or an unknown outcome the second button is Discard, because the Apply read the
  key again. An unknown outcome also offers Check key.
- The strip has no Review and no Stop: the plan's lines are the review, and a block cannot stop.
- The outcome of an Apply is the band's own row, with Dismiss. Dismiss clears both outcomes, so
  an older one does not show in its place.
- `addedNote` takes the grid's shown order, page size and page. A loaded part on another grid
  page says "The new field is on page N." with Show it. A part past the loaded rows says "The
  new field is not in the loaded rows." with Load more.
- A Load more does not end that line (`moreAt`). Another read does.
- An added part that the grid's filter hides says so.
- A stream entry with a `*` ID is the newest loaded entry after each page is read.

## How to change the common things

- **Add an edit action.** Add it to `editActionsOf` with its `scope`, its fields and `make`. Add
  the staged kind to `RedisStagedChange` and `stagedKind` when the action needs a new one.
- **Add a change to the plan.** Add it to `redisChangePlans.ts` and `redisChangePlanSchema.ts`,
  and add its read and compare to `redisApplyCheck.ts`. A change with no compare can write over
  another client's change.
- **Change a refusal's words.** Edit the constant in `redisInspector.editRules.ts` or
  `redisInspector.recheck.ts`. The views read the same constant for a `title`.
- **Prove a conflict.** `src/sidecar/providers/redis/inspector/__tests__/redisApplyCheck.unit.test.ts` drives the client
  against a fake RESP2 and RESP3 server. The lossy proxy's hold of the `MULTI` block proves the
  late conflict live.
- **Check the look.** `bun run shot` with Tab Views/Redis Key Browser Edit Json, Pending,
  Committed and Conflict.

## Not built

- A staged row for an added part inside the grid. The strip shows it.
- A list plan adds and removes no item. The console does that.

## Related

- [redis](redis.md): the map of the Redis pages
- [redis-writes](redis-writes.md): the review, the token, the outcomes and the key actions
- [redis-key-inspector](redis-key-inspector.md): the read that a draft compares with
