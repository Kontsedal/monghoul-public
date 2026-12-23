---
title: The Operation Logs window (src/renderer/features/modals/system/logsModal/)
type: module
covers:
  - src/renderer/features/modals/system/logsModal/logsModal.controller.ts @87e47929a9b0
  - src/renderer/features/modals/system/logsModal/filters/logsModal.filters.ts @a8747bad9241
  - src/renderer/features/modals/system/logsModal/filters/logsModal.views.ts @7b78df71cbd1
  - src/renderer/features/modals/system/logsModal/filters/logsModal.counts.ts @1280bd6e2a22
  - src/renderer/features/modals/system/logsModal/list/logsModal.nesting.ts @f1524be27532
  - src/renderer/features/modals/system/logsModal/detail/logsModal.steps.ts @7cd551eadb38
  - src/renderer/features/modals/system/logsModal/detail/logsModal.inspect.ts @45d735d1c446
  - src/renderer/features/modals/system/logsModal/list/logsModal.live.ts @f78582766fd2
  - src/renderer/features/modals/system/logsModal/logsModal.narrow.ts @75683236f198
  - src/renderer/features/modals/system/logsModal/logsModal.export.ts @b558c9528912
  - src/renderer/features/modals/system/logsModal/logsModal.words.ts @25ff42c8adc2
  - src/renderer/features/modals/system/logsModal/list/logsModal.selection.ts @97f1aed46390
  - src/renderer/features/modals/system/logsModal/list/logsModal.pickModes.ts @6c3711a12075
  - src/renderer/features/modals/system/logsModal/filters/logsModal.facetOptions.ts @7a22af125cbe
  - src/renderer/data/serverPush/serverPush.operationLogs.ts @cfc2cae33aa8
  - src/renderer/workspace/providers/openProfileEditor.ts @977fbaaa4220
  - src/renderer/features/modals/system/logsModal/logsModal.view.tsx @974dc2ecc983
  - src/renderer/features/modals/system/logsModal/list/logsModal.emptyList.tsx @211f19a17b43
  - src/renderer/features/modals/system/logsModal/detail/logsModal.narrowDetail.tsx @23ab54410222
  - src/renderer/features/modals/system/logsModal/filters/logsModal.filterChips.tsx @937016bb3b8c
  - src/renderer/platform/logCommands.ts @5cc910b3d6c9
  - src/renderer/features/commandPalette/commandPalette.operationLogCommands.ts @eb35fe409691
  - src/renderer/features/sidebar/menu/sidebar.actions.ts @91399da3364c
edges:
  - {type: uses, target: operation-logs.md}
  - {type: uses, target: connection-log.md}
  - {type: related, target: ../guides/client-architecture.md}
  - {type: related, target: ../flows/palette-commands-and-keys.md}
  - {type: tested-by, target: ../../src/renderer/features/modals/system/logsModal/__tests__/logsModal.controller.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/data/serverPush/__tests__/serverPush.operationLogs.client.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/logsModalConnections.client.integration.test.ts}
last_verified: 2026-12-23
confidence: high
---

# The Operation Logs window

The Operation Logs window lists what the app did on each connection, such as queries, writes,
exports and connects. Read this page before you change its list, its filters, its counts or its
export. It reads the activity routes of [operation-logs](operation-logs.md) and shows the connection
rows of [connection-log](connection-log.md). The controller is the read surface, and each block
below is a sibling module on the controller's `ctx`.

The trap: the list, the counts and the export read one filter, but the window hides the minor rows
by default. A count or an export that ignores `minorHidden` disagrees with the list.

## Where the code is

| File | What it holds |
|---|---|
| `logsModal.controller.ts` | The controller: the signals and the reads. |
| `logsModal.filters.ts`, `logsModal.views.ts` | The filter, `minorHidden`, `derivedViewId`, `viewAsFilters`, `WORK_CATEGORIES`. |
| `logsModal.counts.ts` | The counts of each option, `pickCounts`, `failedCount`, `hiddenMinorCount`, `changeKey`. |
| `logsModal.nesting.ts` | The open roots (`expandedIds`) and `visibleRows`. |
| `logsModal.steps.ts` | The step timeline of the selected row. |
| `logsModal.inspect.ts` | The detail's Connection block and `detailActions`. |
| `logsModal.words.ts` | The words: `outcomeSentence`, `summaryText`, `dayWords`, `clockTime`. |
| `logsModal.live.ts` | The hold of the first page and the "New activity" mark. |
| `logsModal.narrow.ts`, `logsModal.narrowDetail.tsx` | The narrow layout, and the detail that takes the list's place. |
| `logsModal.emptyList.tsx` | The words and the buttons of an empty list. |
| `logsModal.export.ts` | The export of the whole result. |
| `logsModal.selection.ts` | `stepSelection` and `clearListSelection`. |
| `logsModal.pickModes.ts` | The ticks of a bulk delete and the two sides of a comparison. |
| `logsModal.facetOptions.ts` | The options of the Connection, Collection and Database type controls. |
| `serverPush.operationLogs.ts` | The `operationLogs:changed` event. |
| `logCommands.ts`, `commandPalette.operationLogCommands.ts` | The Ctrl+K log commands. |

All `logsModal.*` files are under `src/renderer/features/modals/system/logsModal/`: the shared ones
at its root, and the parts in `detail/`, `filters/` and `list/`.

## Views, the filter and the preset

- The window has no view tabs. Every read uses the All view. `derivedViewId` names what the filters amount to: Type Connections is `connections`, and with Status Error it is `failed-connections`. That id serves the empty list's words and the saved place.
- A place saved with a view, and a preset that names a view (Ctrl+K's log commands), become Type and Status through `viewAsFilters`.
- A Type of the connection or catalog category lists flat (`mode: 'all'`), because in the roots mode a connection row that a query opened has a parent and is not listed. So does the "attempts of one run" filter (`parentOperationId`). Type Connections hides the Collection control unless it holds a value.
- `initialFilter` (`ModalPropsMap['logs']`) is a closed preset: a view, a connection, the first value of a list of providers, categories, actions or states, and a parent. It seeds the signals once, at construction.
- A restored place wins over the preset, so a window that comes back from under another modal shows the user's own filters.
- A preset names a run by its operation ID only, so `readParentLabel` reads the run's summary for the "Attempts of" chip. The selected attempt's record names its parent's log ID, and the parent's record names the summary.
- The Connection control reads `providerProfiles.list`, which holds every engine's profiles. A connection that is gone stays in the list with its label from the facets.

## Counts

`logsModal.counts.ts` reads `activityCounts` under the list's own filter and puts a count on each Status, Source and Type option, a zero included.

- The Type counts by category, because the route counts no action.
- A pick of connection or catalog work, or of the Automatic source, lists flat. So in a nested list those counts come from a second `activityCounts` of the same filter, flat (`pickCounts`). Each count then matches the list its pick gives.
- While the minor rows hide, that flat read leaves out the work categories. So Automatic's count holds the reconnects, and the live mark sees an attempt that ends under a held root.
- The count line's "N failed" is the Error count of the list's own read (`failedCount`), so it shares the list's scope. A count of every failed connection beside a short list reads as a contradiction.
- The Source control shows with AI history, with Automatic rows (the `system` origin), or with a value set.

## Minor rows hidden by default

Connection rows and catalog rows are minor work. Connection rows are test, open, reconnect and disconnect. Catalog rows are list, refresh and describe. They bury the queries and changes.

- `minorHidden` in `logsModal.filters.ts` is true while the switch `showMinorWork` is off, Type is all, no run filter is set and the Source is not Automatic. Nearly every Automatic row is a reconnect.
- Then `activityFilter` takes `WORK_CATEGORIES` (`logsModal.views.ts`) and `viewId` reads `work`. Its empty list says the rows are hidden.
- `hiddenMinorCount` is the connection plus catalog count of the list's own `activityCounts` read. The server counts the categories under the filter less its categories, so the number is what the switch adds.
- The switch is kept in the place, counts as a filter, and Reset turns it off.
- A query's attempts still show under its chevron, because the children read takes no filter.

## Nesting

`logsModal.nesting.ts` keeps the open roots (`expandedIds`, kept in the place) and builds `visibleRows`, the flat list the virtual list draws.

- The virtual list keeps each measured height by the entry's key (`getItemKey`), because an open root moves every row below it to a new index.
- Each open root on the page has one small controller in a `ctx.collection`, with one read of its first 50 children (`CHILDREN_PAGE_SIZE`). Closing a root, or a page turn, disposes the read.
- A larger group ends in "Show all N attempts", which sets the run filter.
- A root whose child still runs has no tick and no Delete (`hasActiveWork`), because the server keeps a group with an active row.
- The list is a `tree`. Right and Left open and close a root, and Left on a child goes to its root.

## Steps, attempts and the detail actions

- `logsModal.steps.ts` reads the selected row's steps, off in the select and compare modes, and builds the timeline on the row's own time scale.
- A step with no end on an ended row is cut, and one on a running row runs to the time now. Neither gets a duration.
- A running row's scale does not end before its start. So a row that started after the last tick of the 30 s clock still draws its bars.
- `logsModal.inspect.ts` reads a query's first attempts for the detail's Connection block. It also holds `detailActions`.
- A connection or catalog row offers Open connection settings, Copy summary and Show attempts for this connection, and no draft. Open connection settings needs a saved profile that still exists. An unsaved test offers Copy summary only.
- `openProfileEditor.ts` opens the editor on top of the window after it reads the profile, through `modalsWhileLive`, so a window closed during the read opens nothing.
- `logsModal.words.ts` holds the words: a stage prints as "Failed while signing in", a phase as a step title, an unknown word with a capital letter. `summaryText` copies the stored message, which the sidecar already redacted, and adds nothing.

## The filter bar, the rows and the detail

- **Filter bar.** The search, the Time select, "+ Filter" and the toolbar share row 1. "+ Filter" (`logsModal.filterChips.tsx`) is a `Menu` with one submenu for each filter. The submenus are Status, Connection and Type. Source, Database type and Collection show where they apply.
- A set filter is a chip. A click opens its options, and the cross sets it to all. `optionName` strips the count from the label of a counted option (Status, Type, Source). A connection or collection name prints as it is.
- Collection has no submenu, because a `Menu` has no search. "Collection…" shows `LogsSelectChip`, the shared searchable `Select`, open at once (`defaultOpen`).
- Row 2 has the count in the list's scope ("9 operations", "2,000 connection attempts"), "N failed", the "Show connections and object loads (N)" link or its chip, the "Attempts of" chip. "Reset all" shows with two or more filters. The storage size is in the settings panel.
- **More menu.** It holds Log settings, "Clear all logs…" and the exports.
- **Rows.** Two lines. The first has type, marks, target and attempts, then the state word (not for success), duration and `clockTime`. The second has the error first, else the request preview.
- The first root of each local day carries a `dayWords` label in the measured box but outside the `treeitem`, so the selection does not paint it. The row's name holds the date for a screen reader. A red mark in the list means a failure.
- **Detail.** `outcomeSentence` heads the pane ("Import failed after 8.41s", "Query succeeded in 90ms · 1 attempt still running"). A square swatch in the connection colour opens the context line, which ends with the date. Delete is in a menu. The attempts block is "Connection attempts" with "View attempt". The steps have an axis from 0 to `Timeline.spanMs`.

- **The request's layout.** `CodeBlock` (`logsModalBlocks.tsx`) takes `format`, and then shows the code laid out by `formatForDisplay` (`src/renderer/editor/displayFormat.ts`): `formatCode` for MongoDB code and `formatSql` in the engine's dialect for SQL. `codeLookOf` gives the language and the format of a provider. Redis gets plain text and no format.
- The detail gives `format` only for a whole request (`copyableRequest`), because a cut preview does not format. Code that fails to format, or is longer than 100,000 characters, shows as stored. The results are kept in a map of 200 entries, so `formattedNow` draws a text seen before laid out on its first render.
- The block's copy button copies the text on view. Copy Query and Open as draft take the stored text.
- AI Activity uses the same block. Its controller reads the row's engine from `providerProfilesListQuery` (`codeProviderId`), because `profilesQuery` holds MongoDB profiles only. A row with no known connection keeps the JavaScript colors and no format, and so does a query cut at the audit limit. Its pane is 420px wide, so it formats MongoDB code at 48 characters (`formatWidth`).

## The live list

`serverPush.operationLogs.ts` takes `operationLogs:changed`. The first event refreshes the list, the count, the facets, the counts, the detail and the children at once, and the steps of the named operations. Further events inside one second (`LOG_CHANGES_THROTTLE_MS`) merge their IDs into one more refresh. Each event also goes out on `events.operationLogsChanged`, not throttled. The first page, the facets and the counts also poll every 30 s. A later page does not poll.

`logsModal.live.ts` holds the first page while the user reads down it.

- Its read is off with `keepDataWhileDisabled`, so with no subscriber a refresh only marks it stale and the rows stay.
- A change of the list's rows then sets "New activity", which goes back to the live top. A later page does not move, so there a change sets the mark too.
- A change of the list's rows is one of three things. It is an event that names a row on screen, or an event that names none, such as a reconnect of the stream. It is also a change of the filter's counts under the same filter while the list holds. `changeKey` of `logsModal.counts.ts` holds the total and the states, nested and flat.
- So an event for a row outside the filter sets no mark.
- A hold that starts within a second of an event that touches the list starts with the mark, because that event's trailing refresh would land on the held list.
- A filter change, a new search or a page turn ends the hold, because a held read with a new key would show the old rows.
- One limit: at the retention cap, a new row can replace the oldest row of the same state in one refresh. The counts then stay the same, and no mark shows.

## The keyboard, shared with AI Activity

The arrow keys and Escape run `stepSelection` and `clearListSelection` (`logsModal.selection.ts`), which AI Activity runs too. The listener is `useLogListKeys.ts`, and `useKeepSelectedInView` beside it scrolls the selected row into view in both virtual lists. The page turns stay apart: Operation Logs turns keyset pages and AI Activity offset pages.

## The narrow layout

Below 640 px (`useContainerWidth` in the bridge) the window shows the list. A click or Enter opens the detail in its place with Back (`logsModal.narrow.ts`).

- The list stays mounted behind the detail, so Back keeps its scroll.
- The detail draws what the list row holds before its by-id read lands. See
  [a detail read must not blank the row](../pitfalls/a-detail-read-must-not-blank-the-row-it-already-has.md).
- Back takes focus when the detail opens, and the list takes it again on Back. Escape in the narrow detail goes Back first.
- A window opened on one entry (`initialLogId`, AI Activity's link) starts with its detail open, because the entry can be a hidden minor row with no row to click.
- Compare mode shows the comparison in the list's place once both sides are picked. There Back keeps side A and drops B, so the list comes back to pick another B. Exit comparison leaves the mode.

## Export

- Log settings opens the More menu. The "Include captured requests" tick comes next, above the two exports, and keeps the menu open (`keepOpen` on the row of the shared `Menu`). The tick is off at every open and is not kept in the place.
- `logsModal.export.ts` sends the list's filter, flat and with no page, to `exportActivities` with the save dialog's grant.
- While the minor rows hide, the controller's `exportFilter` leaves out the work categories, so the file holds every run's attempts. The route cannot pick a run's attempts alone, so the file holds the other connection and catalog rows of the filters too. The menu's hint says so.
- The CSV has `operationId`, `parentOperationId`, `attempt` and `reason`, so a flat file ties an attempt to its run.

## The Ctrl+K log commands

These commands open the window with a closed filter and do nothing else. Open Operation Logs shows
All. Logs for current connection shows All on a connection. Connection attempts for current
connection shows Connections on a connection. Failed connection attempts shows Failed connections.
They have no chord. `platform/logCommands.ts` maps each one to its filter.

- The sidebar's connection menus have no "Connection attempts" row. The scoped command opens the window with `{ viewId: 'connections', connectionId }`.
- When the connection is the one filter and it has no rows, the empty list says "No connection attempts for this connection yet" (each view has its own words) and offers Show all connections, not Reset.
- The app root registers the handlers (`useGlobalCommands`). A chord's run takes the active tab's connection. With no connection a scoped command declines, so the key goes on.
- The palette lists a command only while its handler is registered. A scoped row binds the active tab's connection when the palette opens and names it with its engine in the preview. A deleted profile makes the row unavailable.
- Enter checks the profile again (`commandPalette.operationLogCommands.ts`) and opens the window with the bound scope through the modal stack, because a chord's run cannot carry a scope.
- A detached window has no log commands.

## How to change the common things

- To add a filter: add it to `logsModal.filters.ts` and the place, then to `logsModal.filterChips.tsx`. Read it in `logsModal.counts.ts` and `exportFilter` too.
- To change what the minor rows hide: edit `WORK_CATEGORIES` in `logsModal.views.ts`. Check `hiddenMinorCount` and `exportFilter`.
- To change a row's words: edit `logsModal.words.ts`.
- To add a log command: add its id to `LOG_COMMAND_IDS` and its filter to `logCommandFilter` in `logCommands.ts`.

## Not covered by a live test

No live case runs the menu row for each engine against its container. No live case nests a real child under a query. The unit cases cover both.

## Related

[operation-logs](operation-logs.md), [connection-log](connection-log.md),
[guides/client-architecture](../guides/client-architecture.md) and
[flows/palette-commands-and-keys](../flows/palette-commands-and-keys.md).
