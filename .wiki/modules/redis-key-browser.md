---
title: The Redis key browser (the tab, the scan, the key list and Go to key)
type: module
covers:
  - src/sidecar/query/redisTabs/redisTabs.ts @546d4280a2d0
  - src/sidecar/workspace/tabs/redisTabWrites.ts @423e7a8d256a
  - src/shared/providers/redis/redisTab.ts @4a749c623ebb
  - src/shared/providers/redis/redisLimits.ts @4d2e8acc9af9
  - src/renderer/workspace/providers/redis/openRedisBrowser.ts @9a1044db96dd
  - src/renderer/features/redis/redisTab.controller.ts @23bdc91dffa7
  - src/renderer/features/redis/browser/redisBrowserIntents.ts @eb71b36d2f47
  - src/renderer/features/redis/browser/redisBrowser.controller.ts @6a3ed55c313b
  - src/renderer/features/redis/browser/redisBrowser.filterBar.ts @4491c4a77d22
  - src/renderer/features/redis/browser/redisBrowser.types.ts @c4cc206e7aed
  - src/renderer/features/redis/browser/redisBrowser.scan.ts @4ca4deca76a5
  - src/renderer/features/redis/browser/redisBrowser.scanRun.ts @f618fef284d6
  - src/renderer/features/redis/browser/redisBrowser.keyList.ts @4e2e2484e440
  - src/renderer/features/redis/browser/redisBrowser.rows.ts @fa6817e22b35
  - src/renderer/features/redis/browser/redisBrowser.groups.ts @82859ff447a9
  - src/renderer/features/redis/browser/redisBrowser.facts.ts @ed2860494310
  - src/renderer/features/redis/browser/redisBrowser.menu.ts @1e950779aec6
  - src/renderer/features/redis/browser/redisBrowser.passwordAsk.ts @5ca62c992664
  - src/renderer/features/redis/browser/redisGlob.ts @d516f54411b7
  - src/renderer/features/redis/keyActions/redisKeyClipboard.ts @17f002b1765e
  - src/renderer/features/redis/redisKeyLook.ts @bcb7e42c4418
  - src/renderer/features/redis/browser/redisBrowser.view.tsx @8506a6651c89
  - src/renderer/features/redis/browser/redisBrowser.bridge.ts @76e74bc93463
  - src/renderer/features/redis/browser/redisFilterBar.tsx @9930080b28e7
  - src/renderer/features/redis/browser/redisKeyList.view.tsx @64864d85b4f4
  - src/renderer/features/redis/keyActions/redisKeyPaste.tsx @72b1e31a0e59
  - src/renderer/features/sidebar/rows/sidebarTreeNodes.tsx @a10aa39fff09
  - src/renderer/features/sidebar/rows/sidebar.rows.ts @9ea1e239a507
  - src/sidecar/providers/redis/catalog/redisKeyFacts.ts @76adb6b51723
  - src/sidecar/providers/redis/catalog/redisMatch.ts @2cc7e46a45b8
  - src/renderer/workspace/tabStrip/redisRevealTarget.ts @278024bf344a
edges:
  - {type: uses, target: redis.md}
  - {type: uses, target: redis-key-inspector.md}
  - {type: uses, target: redis-connections.md}
  - {type: uses, target: sidebar.md}
  - {type: tested-by, target: ../../src/renderer/features/redis/browser/__tests__/redisBrowser.controller.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/browser/__tests__/redisBrowser.scan.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/browser/__tests__/redisBrowser.scanRun.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/browser/__tests__/redisBrowser.rows.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/browser/__tests__/redisBrowser.groups.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/browser/__tests__/redisBrowser.facts.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/redis/browser/__tests__/redisBrowser.view.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/features/redis/browser/__tests__/redisFilterBar.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/features/redis/browser/__tests__/redisKeyList.view.client.test.tsx}
last_verified: 2026-12-22
confidence: high
---

# The Redis key browser

The key browser is the `keys` view of a Redis tab: a scan pattern, a list of the keys the scan
loaded, and the inspector of one key beside it. This page covers the tab, the scan, the list and
Go to key. Read it before you change how keys are scanned, listed or opened. The inspector's value and edits are on [redis-key-inspector](redis-key-inspector.md)
and [redis-writes](redis-writes.md).

The trap: the list never holds all the keys of a database. Every count the tab shows is a count of
loaded keys, and no code may show or imply a total.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/query/redisTabs/redisTabs.ts` | The tab's routes: `open`, `updateKeys`, and the console's routes. |
| `src/sidecar/workspace/tabs/redisTabWrites.ts` | `openRedisKeysTab` and `withKeysPatch`, under the workspace lock. |
| `src/renderer/workspace/providers/redis/openRedisBrowser.ts` | The one way to open the key browser from the client. |
| `features/redis/redisTab.controller.ts` | Reads the tab record and attaches the browser or the console. |
| `features/redis/browser/redisBrowserIntents.ts` | "Scan once" or "go to a key" for a tab. In memory only. |
| `features/redis/browser/redisBrowser.controller.ts` | The wiring of the parts below and the inspector. |
| `features/redis/browser/redisBrowser.filterBar.ts` | The filter bar's state: pattern, type, list mode and separator, their checks and their save. |
| `features/redis/browser/redisBrowser.types.ts` | The props and the api that the bridge and the view read. |
| `features/redis/browser/redisBrowser.scanRun.ts` | The running scan: one action, its ID, Scan more, Stop, Retry, and its end. |
| `features/redis/browser/redisBrowser.scan.ts` | The scan state, as pure functions: a page, the caps, the status line. |
| `features/redis/browser/redisBrowser.keyList.ts` | The rows, the filter of loaded keys, the open groups and the cursor. |
| `features/redis/browser/redisBrowser.rows.ts` | List items, `sidebarRowOf`, `dimLength`, `moveCursor`. |
| `features/redis/browser/redisBrowser.groups.ts` | The prefix trie of the Grouped mode. |
| `features/redis/browser/redisBrowser.facts.ts` | The type and TTL read for the rows in view. |
| `features/redis/browser/redisBrowser.menu.ts` | A key's menu. |
| `features/redis/browser/redisBrowser.view.tsx` | The layout: bar, find row, list pane, inspector pane. |
| `features/redis/browser/redisFilterBar.tsx` | `RedisFilterBar`, `RedisFindBar` and `RedisListHead`. |
| `features/redis/browser/redisKeyList.view.tsx` | The virtual list that draws each key with the tree's row. |

The renderer paths in the table are under `src/renderer/`.

## The tab

- A Redis tab has its own router, `redisTabs`, because `providerTabs` is typed on SQL.
- `redisTabs.open` takes `{ connectionId, database, panelId?, key? }`. It refuses a profile of
  another engine, and a connection whose provider the registry does not register for the catalog.
- One database of a connection has one keys tab. A second open focuses the open tab.
- A new tab has the title `db<n> keys`, the pattern `*` and the List mode.
- `redisTabs.updateKeys` saves four fields only: pattern, type, list mode and separator. The schema
  is strict, so no key, cursor or fact can reach the stored row.
- `withKeysPatch` keeps a field a newer build wrote. It drops a type or a separator that the patch
  leaves out.
- A tab saves only a separator from the profile's list (`redisTabSeparatorSchema`).
- `redisTab.controller.ts` keeps the last tab record until a new fetch lands. A tab parked longer
  than the query's cache time would lose its browser and its keys with no such record.
- The browser's and the console's controllers load with the first Redis tab shown
  (`loadRedisTabMembers`), so they are off the boot path. A failed load shows its reason and Retry.

## What a tab does when it opens

- A new tab scans one time, or reads the one key it was opened for. A tab that was open shows what
  it had. A restored tab reads nothing.
- The reason for the first scan is an intent in `redisBrowserIntents.ts`. No code stores it.
- `redisTabs.open` broadcasts `redisBrowser:intent` after the push that adds the tab: `goTo` for a
  pinned key, `scan` for a new tab.
- The intent names `windowId`, the detached window that holds the tab, or null. Only that window
  marks the intent. A window does not read its own shell for this, because the shell is stale
  right after a detach or a reattach.
- `openRedisBrowser` brings the named window forward.

## The scan

- One `redisScan` action runs at a time, with a new scan ID (`redisBrowser.scanRun.ts`). Only the
  running action's answer counts, so a late answer is dropped.
- A new scan, an edit of the profile and the tab's close end the running action. Each one sends
  `redisScanStop` and aborts the request.
- A key is kept one time, by its base64.
- One action ends at the cursor `0`, at a bound, or at Stop. The bounds are about 1,000 new keys,
  4 MiB of key bytes, 200 calls and 2 seconds (`src/shared/providers/redis/redisLimits.ts`).
- Stop sends `redisScanStop` and keeps the keys loaded so far.
- A pattern with one `*` goes to the server as `MATCH`. A pattern with more can hang an old
  server for every client (CVE-2022-36021), so `redisMatch.ts` asks the server's name and version
  first. Valkey and a Redis with the fix get `MATCH`. Any other server gets no `MATCH`, and the
  sidecar matches each key itself with the server's glob rules.
- A tab holds 50,000 keys and 32 MiB at most. The action that passes a cap is kept whole.
- Scan more, the Retry of a Scan more and a save of the bar use the pattern and the type of the
  last new scan (`scanned()`). They do not use text the user typed and did not send.
- The Retry of a failed new scan scans the bar's text again, as Scan does.
- The group trie grows inside one scan only (`scanEpoch` in `redisBrowser.keyList.ts`).
- An edit of the profile drops the keys.
- A profile with no saved password asks one time (`redisBrowser.passwordAsk.ts`). The action stays
  `scanning` during the prompt. A refused password is forgotten and the read throws
  `PASSWORD_REQUIRED`.
- The status line says each state and never a total (`scanLine`). It is a live region. Its link is
  Stop, Scan more, Retry or Scan. A complete scan and a capped list have no link.

## Three text boxes, three places

The tab has three text boxes. Each one is in a different place because each one does a different
thing. One box that scans, filters or opens a key by what the user types was rejected because the
same text would mean three things.

| Box | Where | What it does |
|---|---|---|
| Scan pattern | The tab's strip (`RedisFilterBar`), with a visible label | Sends a `SCAN` with `MATCH` to the server. |
| Go to key | A row under the strip (`RedisFindBar`) | Reads one key by its name. It never scans and adds no row. |
| Filter loaded keys | The list's head (`RedisListHead`) | Narrows the loaded list in the client. It reads nothing. |

- The Go to key row mounts only while it is open. The Go to key button in the strip's right group
  opens it, and Ctrl+G or Cmd+G opens it too. Escape closes it.
- The List or Grouped switch and the separator are on the list's head, because they change the
  list only.
- The type select has Other, whose field takes a module's type such as `MBbloom--`. A type outside
  the rule says so and scans nothing (`typeProblem`). A tab saved with such a type opens on Other.
- The filter applies 100 ms after the last key press, in any case. The status line counts the
  matches.
- The strip's right group also has New Key and Export. Their rules are on
  [redis-writes](redis-writes.md) and [redis-data-transfer](redis-data-transfer.md).

## Go to key

- The user types the key in the display form. `redisTextBytes` reads back every escape that
  `redisBytesText` writes, so a binary key can be typed. A bad escape says how to write a byte.
- `\u{d800}` is refused, because UTF-8 holds no surrogate. An empty box reads nothing.
- A loaded key's row gets the cursor, but only when the list shows that row.
- A missing key reads "No key with this name in db{n}."
- Copy Name writes a key's raw text. `redisKeyClipboard.ts` keeps that last raw name with its
  bytes. A paste of it into Go to key, Rename or New Key's Key writes the display form of those
  bytes (`redisKeyPaste.tsx`), so it names the same key. Any other paste reads as typed.
- A copy in a key field, or a copy in another app, forgets the last key name.

## The key list

- The list is flat items that a virtualizer counts. Each row in view is the sidebar's `SidebarRow`,
  drawn by the tree's `TreeItemComponent`. This is the rule that every engine shares one UI. Do
  not build a second row component.
- The container has `role="tree"`, with the cursor as `aria-activedescendant`. The rows carry
  `aria-posinset` and `aria-setsize` (`itemPositions`). The inspected key is the active row, and
  `aria-selected` says which keys the user selected for a bulk action.
- The type badge is the row's icon, in a slot of one width (`SidebarRowIcon` kind `keyType`), so
  the names start on one line.
- The name's prefix, up to its last separator, draws dim (`dimLength`, the label's `dim`).
- The row's end shows the TTL or a note. A short TTL is normal in Redis, so it has the neutral
  colour.
- A key shows `redisBytesTokens` text, cut at 256 tokens. Its title holds up to 4,096 tokens.
- A key with a byte that is not text draws in the binary colour.
- A pinned key in the sidebar keeps its own look.
- The menu key or Shift+F10 opens the menu of the cursor's key.

## Facts of the rows in view

- The list reports the keys in view. 150 ms after the range stops, one `redisKeyFacts` read takes
  up to 200 keys that have no fact.
- One read is in flight for a tab. A key that left the view is not sent.
- A failed read marks its keys "Details not read", with no retry. A new scan, F5 or an edit reads
  them again. Nothing polls.
- A read's answer does not land for a key that F5 or the inspector read while the read was out.
  The inspector's read is newer, so an applied edit is not undone by an older batch.
- The TTL shows in its two largest units and is read with `BigInt`.
- A gone key reads "Expired or deleted". A refused key reads "No permission to read this key".
- One word names a type (`typeWord`): `ReJSON-RL` reads JSON, and the title keeps the server's
  name.

## The Grouped mode

- `redisBrowser.groups.ts` puts each new key in a trie by its prefix bytes at the separator byte.
- The trie has 8 levels over the first 1 KiB of a key (`GROUP_DEPTH`, `GROUP_BYTES`).
- An empty segment reads `(empty)`. A key that ends with the separator shows whole.
- A group row is the tree's row. Its count suffix is its loaded count. A group has no context menu.
- Groups sort by text. Keys keep the scan order.
- The open groups belong to this window. A group that closes over the cursor's row gets the cursor.
- A profile with no separator offers the List mode only.

## A key's actions in the list

- A click or Enter on a key reads it through `redisInspector.read`. The answer also updates the
  row's fact.
- A new scan or an edit of the profile clears the inspector, but not while the key has staged
  changes. An answer for a key the user left is dropped.
- A key's menu has Copy Name, Copy Name as Base64, Pin or Unpin and Select All Loaded Keys. It also
  has Set TTL, Rename, Delete and Delete Keys Matching Pattern, which are on
  [redis-writes](redis-writes.md). Copy Name gives the UTF-8 text, or base64 when the name is not
  text.
- A read-only profile can pin. The strip says "Read-only" after the connection's name.
- The inspector's Pin is off for a gone key that is not pinned. A key pinned again after an unpin
  starts `unknown`.
- Reveal in Sidebar sends `revealSqlObject` with the tab's database (`redisRevealTarget.ts`). The
  active Redis tab highlights that database row.

## Widths

- Under 720 px (`ONE_PANE_PX`) the tab shows one pane: the list, or the details with a Keys button.
  A key that opens, or a read of the open key, turns the pane to the details.
- Under 240 px (`FLOOR_PX`) the tab shows `db{n}, N keys loaded`.

## How to change the common things

- **Add a control to the strip.** Edit `RedisFilterBar`. Put a control that changes the list only
  on `RedisListHead`.
- **Change what a row shows.** Edit `sidebarRowOf` in `redisBrowser.rows.ts`. If the tree's row
  cannot draw it, add the variant to the shared row (`sidebar.rows.ts`, `sidebarTreeNodes.tsx`).
- **Save one more field with the tab.** Add it to the `keys` schema in
  `src/shared/providers/redis/redisTab.ts`, to `redisTabs.updateKeys` and to `withKeysPatch`.
- **Check the look.** `bun run shot 'Tab Views/Redis Key Browser'`, and the scenes Scanned,
  Grouped, No Match, Scan Failed, Other Type and Go To. A scene that fills Go to key must click
  `[data-testid="redis-goto-button"]` first.

## Not built

The key browser has none of these:

- a Memory column in the list, which costs one call for each key;
- a Continue scan footer in place of the status row;
- a value column that takes the spare width.

Known gap: Copy Name gives the raw name, and Go to key reads a backslash in it as an escape when
the paste comes from another window.

## Related

- [redis](redis.md): the map of the Redis pages
- [redis-key-inspector](redis-key-inspector.md): what the right pane shows
- [redis-connections](redis-connections.md): the tree's databases and pins that open this tab
- `docs/features/redis.md` §23.3: the user-facing description
