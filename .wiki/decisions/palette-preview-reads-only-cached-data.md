---
title: The palette's preview pane may never fetch
type: decision
covers:
  - src/renderer/features/commandPalette/preview/commandPalette.preview.ts @628c184965e8
  - src/renderer/features/commandPalette/preview/commandPalette.previewState.ts @69e7ecd6ab66
  - src/renderer/features/commandPalette/preview/commandPalette.objectPreview.ts @c705f5fc8277
  - src/shared/providers/mongodb/mongoCatalog.ts @823d8127ea55
  - src/sidecar/providers/catalog/providerCatalog.ts @1f7fa954af3e
  - src/renderer/features/commandPalette/preview/commandPalettePreview.view.tsx @e86d876d73e9
edges:
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: ../pitfalls/render-order-is-ranking.md}
  - {type: related, target: ../flows/palette-commands-and-keys.md}
  - {type: documented-in, target: ../guides/client-architecture.md}
last_verified: 2026-12-23
confidence: high
---

# The palette's preview pane may never fetch

The command palette (⌘K or Ctrl+K) lists tabs, collections and connections, and its preview pane
shows details of the selected row. This page says why the pane shows only what the app already has
in a cache. Read it before you add a detail to the pane.

## The decision

The preview pane renders on **every arrow-key press**, with no delay, no debounce and no spinner.
That is only possible because everything it draws comes from a cache: the renderer's memory, or the
sidecar's local SQLite cache. **The pane may not reach a server, and `commandPalette.preview.ts` may
not issue a request.**

## Why it is affordable

The preview reads only the sidecar's SQLite cache, which the renderer reaches through tRPC on the same machine. Nothing in it reaches a MongoDB server.

The preview takes its data from these cache reads and from the shared queries the root already
holds:

- `providerCatalog.listCachedResources` gives the database and collection rows, and the pane's name lists. The palette subscribes to it for the rows. With no `providerId` it answers MongoDB only. `providerId: 'postgresql'` answers the PostgreSQL cache.
- `providerCatalog.describeChildren` gives the stats, the collection counts and the indexes of one list. It is a MongoDB route, and it refuses a profile of another provider with the `mongodbOnlyRefusal` error. The controller reads it only while the pane is open, for the list of the selected row: a collection's database, or a database's connection (`previewList` in `commandPalette.previewState.ts`).
- `getDbSchemas` gives a collection's stored fields, read for the same database.

`commandPalette.previewState.ts` holds the controller's preview wiring: `previewList` and the two reads above. It is a sibling module on the controller's `ctx`.

A SQL object row (PostgreSQL, ClickHouse, SQLite) reads nothing at all. Its row carries what the shared local index holds (`queries/catalog/sqlCachedObjects.ts`). That is the kind, the place, when the cache saw it and its parent's coverage. It is also a relation's row estimate and a routine's arguments. `commandPalette.objectPreview.ts` builds the pane from the row alone. It shows no definition text, because the object cache keeps none. The definitions are in `provider_descriptions`, which the palette does not read. Its footnote names what Enter runs. Browse runs its SELECT once, and Mod+Enter opens a SELECT draft that does not run. Enter on a routine, a sequence or a type opens its details window. That window is the one place that reads the server, on the user's choice. A source test pins that the module imports no editor and no client. The row carries its parent's `missing` kinds too, and the pane names them: "The functions and types of this schema were not listed." A pin with no cached row says only that the cache holds no row of it. The reason is that its parent may be listed.

So the preview kinds read these:

| Result | Read from |
|---|---|
| open tab | `tab.search` |
| closed tab | `tab.listClosedTabs` |
| favourite | `favoriteQueries.getAll` |
| collection | `describeChildren`, `getDbSchemas` |
| database | `describeChildren`, `listCachedResources` |
| connection | `profilesQuery`, `listCachedResources` |
| SQL or Redis connection | `providerCatalog.listCachedDatabases` with `filtered: true` (`paletteDatabasesQuery`): the tree's database filter and system rule apply, as to the object rows. A SQLite file shows no database count |
| SQL object, Redis key, Redis database, command | the row itself |

`commandPalette.preview.ts` takes all of it as arguments (`PreviewCatalog`) and issues no request.
When a list has not been read yet, the pane shows the name and no stats until the read lands.

The controller also reads shared caches that the root already holds, so they add no request. They
are `workspace.getShell`, for which panel a tab is in and which tab is the current one, and
`snippets.getAll`. With the second, the collection footnote quotes the starter query that Enter
writes, a custom default snippet included.

## The code cap

The pane also caps the code it draws. `previewCode` in `commandPalette.preview.ts` keeps at most 40 lines and 16 KiB of UTF-8, whichever ends first. It cuts before a character the cap would split. It reads at most the first 16 KiB of UTF-16 units, so a huge text is never encoded whole. `PalettePreview.code.truncated` makes the pane print "Only the start is shown. Copy takes the full text." under the code, and Copy still copies the full text.

## What the rule buys, and what it costs

**Buys:** the pane is always there. The alternatives are a delay, a key that opens the pane, or a
skeleton. Each one hides latency and makes the fast path (⌘K, three characters, Enter) worse. A
delay makes the pane flash as the user looks at it, and a key is easy to forget.

**Costs:** the pane can only ever show what the cache holds. A collection that has been synced but
never analysed has no `sizeStats` and no `schema`, and the pane says so in words rather than
rendering an empty box. Keep those words, because an empty pane under a real collection reads as a
bug.

## The two temptations to refuse

1. **Live document samples.** Running a `find` to show real rows means latency, new connections and
   side effects in a pane that must be instant. Show the code, not the result.
2. **Fetching the stats when they are missing.** It looks like a small fix, because one call fills
   the gap. But it is one call for each arrow press, also when the user moves through ten rows. If
   cached stats are not good enough, the fix is to sync earlier, not to fetch here.

## Also decided here

**No Monaco in the pane.** An editor model for each arrow press costs too much for forty read-only
lines.
The pane is a `<pre>` with CSS-counter line numbers. The pane highlights the **search match**, not
syntax: with three tabs called `shop:orders` on screen, what tells them apart is seeing which one
contains the `$lookup` you typed.
