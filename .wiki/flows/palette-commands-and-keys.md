---
title: The palette's commands, its target tab and its own keys
type: flow
covers:
  - src/renderer/workspace/currentTab.ts @77542ce3132f
  - src/renderer/features/commandPalette/commandPalette.commands.ts @92b5d6fb9c5d
  - src/renderer/features/commandPalette/commandPalette.helpers.ts @209944290cbe
  - src/renderer/features/commandPalette/commandPalette.controller.ts @7cb0d7bc1990
  - src/renderer/features/commandPalette/commandPalette.dispatch.ts @b6930ab4f439
  - src/renderer/features/commandPalette/items/commandPalette.ranking.ts @1901158de560
  - src/renderer/features/commandPalette/commandPalette.filters.ts @33caea53b8f8
  - src/renderer/features/commandPalette/commandPalette.typeFilter.ts @defc7908e7e8
  - src/renderer/features/commandPalette/items/commandPalette.cached.ts @7f8c2e299d6a
  - src/renderer/features/commandPalette/commandPalette.types.ts @373ffd367106
  - src/renderer/features/commandPalette/commandPalette.messages.ts @f8b74cfe1f7e
  - src/renderer/data/queries/catalog/sqlCachedObjects.ts @4d7b68c37d6f
  - src/renderer/workspace/providers/openProviderDraft.ts @0950b0ebcffc
  - src/renderer/features/commandPalette/commandPalette.actions.ts @0e31d5bff3b9
  - src/renderer/keybindings/types.ts @ba7f2000cefd
  - src/renderer/keybindings/commands.ts @4dafd886d038
  - src/renderer/keybindings/runEvent.ts @0a3f46bce671
  - src/renderer/keybindings/keybindingProvider.tsx @40cee179755a
  - src/renderer/hooks/useGlobalCommands.ts @a5d6e380ad72
  - src/renderer/results/views/resultCommands.tsx @af7ce9ff8e63
  - src/renderer/results/resultViewer.views.ts @61a8d502fe30
  - src/renderer/features/commandPalette/useCmdkSelection.ts @48231728264f
  - src/renderer/data/refreshCollection.ts @8f785c4147bc
  - src/renderer/features/commandPalette/usePaletteKeys.ts @806f0eb45f4a
  - src/renderer/results/resultViewer.view.tsx @de1d48014433
  - src/renderer/results/views/tableView/useTableKeyboard.ts @ce3e7845ae0e
  - src/renderer/results/views/treeView/useTreeKeyboard.ts @092b860e8017
  - src/renderer/features/commandPalette/commandPalette.notes.ts @59d231f695c7
  - src/renderer/features/commandPalette/commandPalette.navigate.ts @9781de5b48a8
  - src/sidecar/workspace/tabs/tabSearch.ts @e7a445ceb90e
edges:
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: ../decisions/palette-preview-reads-only-cached-data.md}
  - {type: related, target: ../pitfalls/render-order-is-ranking.md}
  - {type: related, target: ../pitfalls/two-window-listeners-share-one-key-press.md}
  - {type: related, target: document-multi-select.md}
  - {type: related, target: detached-windows.md}
  - {type: related, target: ../modules/logs-modal.md}
last_verified: 2026-12-22
confidence: high
---

# The palette's commands, its target tab and its own keys

The command palette (⌘K or Ctrl+K) finds tabs, database objects and commands, and its `>` mode lists
commands only. Read this page before you add a row type, a command or a key to it. It covers the row
types, how a command finds the tab it acts on, how a run is checked, the cached SQL objects, and the
palette's own keys.

The trap: the palette fixes a command's tab when it opens, and the tab can change before the user
presses Enter. So a run checks the tab again and runs nothing when it changed. A command that has
nothing to act on returns `false` for a palette run only. For a key press it returns `true`, or the
WebView acts on the key.

| Question | Section |
|---|---|
| What is a row, and who reads its kind? | [The rows](#the-rows-a-union-on-kind) |
| Which tab does a command act on? | [The current tab](#the-current-tab) |
| What do Enter and Mod+Enter do on a saved query? | [Rows of a saved query](#rows-of-a-saved-query) |
| How does the palette find drafts and SQL objects? | [SQL drafts](#sql-drafts-and-saved-queries), [Cached SQL objects](#cached-sql-objects) |
| Why is a command not in the list? | [Which commands the palette lists](#which-commands-the-palette-lists) |
| Why did a command not run? | [How a run is checked](#how-a-run-is-checked) |
| How do the result commands reach the grid? | [The `result.*` commands](#the-result-commands) |
| Which keys does the palette have? | [The palette's own keys](#the-palettes-own-keys) |

## The rows: a union on `kind`

A palette row is a `PaletteCandidate` (`commandPalette.types.ts`), a discriminated union. `kind`
tells the members apart: `openTab`, `closedTab`, `favorite`, `connection` (every engine, and its
`providerId` names a SQL or Redis one), `mongoDatabase`, `mongoCollection`, `sqlObject`,
`redisDatabase`, `redisKey` and `command`. `category` is the group that lists a row, and three
kinds share `collection` and `database`.

- Every member has `id`, `connectionId`, `connectionName`, `label` (the title that the list prints
  and `scoreItem` scores) and the optional `providerId`, `isPinned`, `unavailableReason` and `code`.
  The rest belongs to the member. A tab has its `tabId`, a favorite its whole `favorite` row, a SQL
  object its `object` and a Redis key its `key`. A command has `commandId`, `keys`, `targetTitle`,
  `targetTabId`, `scope` and `scopeConnectionId`.
- The builders set `label`: `commandPalette.items.ts` for tabs, favorites, MongoDB rows and SQL
  profiles, `commandPalette.cached.ts` for SQL objects, `commandPalette.redisItems.ts` for Redis
  and `commandPalette.commands.ts` for commands. A tab or a favorite with no title takes its
  database, then its connection.
- The readers switch on `kind`: `rowActions`, `copyTextFor`, `navigateTo`, `buildPreview`, the path
  and the haystack in `commandPalette.helpers.ts`, the recents in `commandPalette.ranking.ts`, the run of a row in
  `commandPalette.dispatch.ts`, and `iconFor` in the view.
- The preview reads a MongoDB description for a `mongoCollection` or a `mongoDatabase` only.
- The tests build rows with `tests/helpers/client/paletteRows.ts`, one
  builder for each kind.
- An object row draws its kind as the icon of the sidebar. The kind is the title of the icon and a
  hidden word in the accessible name of the row (`objectKindOf`). A visible kind tag shows only
  where two lookalike kinds share the list. The pairs are a function and a procedure, a view and a materialized
  view, a SQL table and a MongoDB collection (`taggedKindsOf`).

## The current tab

`currentTabId(shell, detachedTabId)` in `workspace/currentTab.ts` gives the tab that the commands of a
window act on. In a detached window it is the tab of the window. In the main window it is the
active tab of the active panel. A detached tab is in no panel, so its type and title come from the
list of open tabs.

## Rows of a saved query

`rowActions` gives a saved query the actions Open query, Assign connection (Mod+Enter) and Copy
code. A note has no Assign connection. Mod+Enter calls `navigateTo` with `secondary`, which opens
the `pick-connection` modal with `purpose: 'assign'`. The picker assigns the pick and opens no tab.
A query with no connection shows as "No connection (was Prod)", and Enter opens the picker.

## SQL drafts and saved queries

`tab.search` (`src/sidecar/workspace/tabs/tabSearch.ts`) reads `$.code` and `$.dbName` of a query tab. For
a SQL draft it reads `$.request.text` and `$.request.database`, and for a Redis console
`$.console.text` and `$.database`. So the palette and `tab_search` find an open or closed draft by
its text and show it as `code`.

- The items builder takes the database of a draft from the request. It takes the name and the
  colour of the connection from the summaries of every engine (`providerProfilesListQuery`),
  because `profilesQuery` holds MongoDB records only.
- The preview draws the text of a draft and a SQL saved query as SQL. It badges the saved query
  `favorite · SQL query` and says that it opens as a draft that does not run.
- A saved query that this build cannot read is listed with its reason (`unavailableReason`).
- `favorite.save` works on a draft. `#` locations are the databases of MongoDB and Redis. `@`
  objects are the cached SQL objects in the next section.

## Cached SQL objects

The `@` Objects group holds every PostgreSQL, ClickHouse and SQLite object that the listings of the
sidebar cached. The palette reads them locally and never from the server.

- **The shared local index.** `cachedSqlObjectsQuery` (`queries/catalog/sqlCachedObjects.ts`) reads
  `providerCatalog.listCachedResources` for each engine with its palette kinds (`PALETTE_KINDS`):
  - PostgreSQL: tables, foreign tables, views, materialized views, sequences, functions, procedures
    and types.
  - ClickHouse: tables, views, materialized views and dictionaries.
  - SQLite: tables and views.

  The value is `{ objects, coverage, truncated }`. The read stops at 10,000 objects
  (`MAX_SQL_OBJECTS`) or 4 MiB of row text, which is `MAX_INDEX_BYTES`. An engine after the bound still reads a first
  page of one row, so its coverage comes back. A profile that the cut index holds nothing of reads
  as incomplete, not as never listed. A stale cursor (`CATALOG_TOKEN_INVALID`) starts the read of
  that engine again once. A second one keeps what the read has and sets `truncated`. The server
  leaves out the system places that the tree of a profile hides. The rows of Redis come from the
  cached databases and the pins.
- **Rows.** `buildObjectCandidates` (`commandPalette.cached.ts`) gives one row for each object, with
  the ID `object:<providerId>:<connectionId>:<locator key text>`. The title of a routine carries its
  arguments. A SQL pin marks its cached object. A pin with no cached row is its own row with
  coverage `never`. A pin whose state is `unavailable` says "Resource unavailable" and has no Enter
  verb. The row is a `sqlObject` member of the union.
- **Actions** (`rowActions`, `navigateTo`). For a table, a view or a dictionary, Enter is Open
  Browse. Its draft runs once, because `openProviderDraft` marks it fresh. Mod+Enter is Open SELECT
  draft, the same call without the mark (`openSqlDraft`), so it runs nothing. For a routine, a
  sequence or a type, Enter is View details. That opens the `postgresql-resource-details` window in
  the window that holds the palette, and it invokes nothing. Mod+C copies `qualifiedName`, with the
  input types of a routine, as Copy Name does in the sidebar. `select` runs nothing for a row with
  no Enter verb, so the palette stays open.
- **Type filter** (`commandPalette.typeFilter.ts`). `typeFilter` sits beside `connectionFilter`, and
  both reset on open and close. The engine of a row is its `providerId`, else the engine of its
  connection summary, else none. A row with no connection is left out of a type. `filteredItems`
  applies both filters, so the counts and the cap line read the same rows. A type change clears a
  connection of another engine (`reconcileConnection`). The connection filter lists the profiles of
  every engine from the summaries. The type select is hidden when every profile has one engine.
  Commands never pass through it.
- **Notes** (`commandPalette.messages.ts`, wired in `commandPalette.notes.ts`). Above the results of
  a search the note says "Search covers cached items." in two cases. One is a cut index. The other
  is a SQL profile in scope with a `never`, `partial` or `stale` parent. That case needs a SQL object
  or a SQL connection in the rows on screen (`sqlMatched`, over `visibleResults`). A schema that was
  never expanded is `never`, so the note must not show over a search of MongoDB rows only. When one
  profile is the target, the note offers Open catalog. The note names the kinds that the `missing`
  list of a coverage entry holds, in the order of the tree: "Functions and types are not cached
  yet." The empty note names them too. Open catalog emits `navigateToConnection` with no refresh, so
  it lists nothing. A detached window offers no button. When a search finds nothing, the text is
  "No matching cached items.", "This catalog is known empty." or "Nothing is cached for this
  connection yet." A failed index read offers Retry, which invalidates the local query only.
- **Invalidators.** `providerCatalog:invalidate` of a SQL listing, `providerProfiles:invalidate`,
  and `providerCatalog:coverage`. A failed or cancelled PostgreSQL or ClickHouse listing sends
  `providerCatalog:coverage`, and so does every SQLite listing. The palette does not invalidate the
  query on open.

## Which commands the palette lists

A catalog entry can carry `Command.tabTypes`, the tab types that it acts on (`keybindings/commands.ts`).

| Command | `tabTypes` |
|---|---|
| Close tab | every type |
| Clone tab, Save favorite | query, markdown, provider-query |
| Run query, Stop query, Explain query, Format code (`editor.format`), Export results | query, provider-query |
| Run all statements | provider-query |
| Review pending changes | query, provider-query |
| Open Database Map | query, provider-query, database-map |
| Refresh collection, the `result.*` commands that `RESULT_COMMAND_IDS` lists | query |

Refresh collection refreshes the collection of the current query tab when the palette runs it. The
log commands (`logs.*`) have no `tabTypes`.

- At open, `buildCommandResults` takes the current tab. A command with `tabTypes` lists only when
  that tab has one of its types. It fills `targetTitle` (the title of the tab) and `targetTabId`.
- The second line of the row and the "Runs on" section of the preview name the tab.
- A connection filter narrows the commands too. `commandsOfConnection` hides a command whose tab is
  on another connection.
- The log commands list while the handlers of the app root are registered. A scoped one names the
  connection of the active tab, and does not list over a tab with no connection. Its Enter opens the
  Logs window with that scope. A detached window has no log commands. See
  [modules/logs-modal](../modules/logs-modal.md).
- `HIDDEN` in `commandPalette.commands.ts` names the commands that never list, such as Close dialog,
  Go to tab 1–9 and the palette's own keys.

## How a run is checked

1. `runPaletteCommand` (`commandPalette.helpers.ts`) closes the palette, then asks `targetHolds`. It
   compares `currentTabId` with `targetTabId` again. A changed tab shows the toast "The active tab
   changed. Open the palette again." and runs nothing.
2. `keybindings.runCommand` calls `executeCommand`, which passes `runEvent()`: a `KeyboardEvent` of
   the type `monghoul:run`. A handler tells it from a key press with `isRunEvent(e)`.
3. A handler that has nothing to act on returns `false` for a run. The palette then shows the toast
   "That command is not available right now." Close tab and Execute query do this in
   `useGlobalCommands`: no panel or no query tab gives `false` for a run.
4. The same handler still returns `true` for a key press, so Ctrl+R and Ctrl+W never reach the
   WebView.

## The `result.*` commands

The dispatcher holds one handler for each command, and split view puts two result views on the
screen. So the own key hook of the focused view (`useTableKeyboard`, `useTreeKeyboard`) acts on a
chord, and the palette has no handler to call. The chord matching of the table is
`results/grid/useGridKeyboard.ts`, which the grid of every engine uses. It ignores a key from a
menu that the grid draws in a portal. A SQL draft provides `CurrentResultViewer` from its
`isCurrentTab` (`providerReadResult.tsx`), so its grid registers the commands too. The palette does
not list them over a SQL draft, because their `tabTypes` name `query` only.

- `resultViewer.view.tsx` provides `CurrentResultViewer` as `isCurrentTab`
  (`resultViewer.views.ts`, read from `workspace.getShell`). It is true only in the result viewer
  of the current tab.
- The table or the tree calls `useResultCommands(run)`. While `CurrentResultViewer` is true, it
  registers the `RESULT_COMMAND_IDS`. Its handler declines each key press, which goes on to the key
  handler of the focused view. It calls `run(id)` for a run from the palette or a menu.
- Both key hooks route a chord and a palette run through one `runResultCommand`. It answers `false`
  when nothing is selected, no cell is focused or there are no rows.
- When a chord is declined, the dispatcher does not let the WebView find bar open. `result.search`
  declines each key press, so this keeps Ctrl+F from opening the browser bar.
- `result.export` (Export results, no chord) is not one of them. `useGlobalCommands` and the
  detached window register it for a `query` or `provider-query` tab. It emits `exportResultHotkey`
  with the tab. The MongoDB result viewer and the SQL draft each listen for their own tab. They open
  the export menu of the result header, or show a toast that says why they cannot.

## The palette's own keys

`usePaletteKeys` (called from the mount point of the palette) registers these commands while the
palette is mounted. They are in the category Command Palette and the `palette` context.

| Command | Key |
|---|---|
| `palette.category.next`, `palette.category.previous` | Tab, Shift+Tab |
| `palette.preview.toggle` | Mod+Y |
| `palette.row.copy` | Mod+C |
| `palette.row.secondary` | Mod+Enter |
| `palette.note.action` | Mod+O |
| `palette.type.next` | Alt+T |

- `palette.note.action` runs the Open catalog or the Retry of the note (`runNoteAction` in
  `commandPalette.notes.ts`), because Tab cycles the categories and never reaches the button of the
  note. The button shows the bound key. The command declines when no note offers an action.
- `palette.type.next` moves the type filter to the next engine, then to All types, for the same
  reason. The footer names its key while the type select shows.
- The footer prints a verb with only its first letter in lower case (`footerLabel` in
  `commandPalette.actions.ts`), so "open SELECT draft" keeps its keyword.
- The `palette` context has priority 5 in `CONTEXT_PRIORITY`, the highest. `whenOverlap` (in
  `commands.ts`) lets it overlap no other context, so Mod+Enter in the palette never takes the
  chord of Execute query. The provider and the catalog test share `whenOverlap`.
- The Hotkeys modal lists and rebinds them, and the footer prints the bound chords. The `>` list
  does not show them.
- Copy declines when the user selected text in the search box, so the box copies its own text.
- Escape stays `app.closeDialog` through the escape claim. The own branches of the view skip a key
  press while an IME composition is open, and they keep Tab in the palette when Tab is unbound.

## Selection, copy path and filter

- The controller owns the selection. The best row, once shown, becomes the selection (an effect
  latches it), so a background change that removes it cannot move Enter to the row below.
  `selectionLost` is true when that row left the list. A text, prefix, category or filter edit
  selects the best row again. An arrow or the pointer selects that row. A `>` typed over the recents
  is a prefix edit with no term change, and it resets the row too.
- cmdk 1.1 selects its first row by itself: after a search change when its value is empty and a row
  mounts, and when the selected row unmounts. `features/commandPalette/useCmdkSelection.ts` passes on
  only the changes that an arrow key or the pointer makes. It applies the value of the controller
  again after any other change. cmdk applies a controlled value only when the prop changes, and it
  trims the value, so a trailing space applies the same value again. The view runs Enter itself, on
  the row of the controller. A modified Enter that no command took runs nothing.
- From the palette, Refresh collection refreshes the collection of the current query tab, which its
  row names, and never the focused row of the sidebar (`makeRefreshCollectionHandler` with
  `tabOnly`).
- `pathPart` in `commandPalette.actions.ts` quotes a name with a character other than letters,
  digits, `_` and `-` as a JSON string: `shop."order.items"`. A PostgreSQL or ClickHouse object
  copies as Copy Qualified Name of the sidebar does, quoted by the rule of the engine
  (`qualifiedName`, `qualifiedClickhouseName`).
- Enter on a MongoDB database only reveals it. Mod+Enter refreshes. See
  [detached-windows](detached-windows.md) and [sidebar](../modules/sidebar.md).
- The connection filter (`commandPalette.filters.ts`) and the type filter reset on every open. Rows
  of equal score order by row ID.
- An Enter inside an IME composition runs no row: the key handler of the input returns before the
  selection hook sees it. The best-row effect still moves while the text composes, which runs
  nothing. A view test pins it.

## Stop, Explain and the SQL draft keys

`query.stop` and `query.explain` list over a `query` and a `provider-query` tab. Stop has
Mod+Shift+. and Explain has Mod+Shift+E. Mod+. is not taken, because it is Monaco's Quick Fix. The
Stop key takes Monaco's Replace with Next Value. Format code keeps Mod+S on a SQL draft.
`query.execute` (Run query) takes a `provider-query` tab too. Explain on a draft runs `EXPLAIN` of
its statement. On a MongoDB tab it emits the `explainHotkey` event, which the toolbar of the tab
answers with its own Explain.

`query.runScript` (Run all statements) lists over a `provider-query` tab only, with the default key
Alt+X. Mod+Shift+Enter is not taken, because it is Monaco's Insert Line Above. Like Explain, it
starts no second run while a run of the tab is on, and a held key runs once. `query.reviewChanges`
(Review pending changes) has no key. It emits `reviewChangesHotkey` for a MongoDB query tab or a SQL
draft.
