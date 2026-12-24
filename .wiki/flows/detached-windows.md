---
title: Detached windows, how they see other writes, the leave guard and the palette there
type: flow
covers:
  - src/renderer/detached.controller.ts @8632e80bd52f
  - src/renderer/detachedWindow.tsx @6581b67ab740
  - src/renderer/workspace/providers/leaveGuard.ts @b16a0686b2fe
  - src/renderer/features/commandPalette/commandPalette.navigate.ts @9781de5b48a8
  - src/shared/detachedWindow.ts @1b3f3a8c6d33
  - src/renderer/data/serverPush/serverPush.workspace.ts @1660f0bd406a
edges:
  - {type: uses, target: tab-save-lanes.md}
  - {type: uses, target: run-action.md}
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: ../decisions/event-bus-atomic-events.md}
  - {type: related, target: ../decisions/palette-preview-reads-only-cached-data.md}
  - {type: related, target: palette-commands-and-keys.md}
  - {type: documented-in, target: ../../FEATURES.md}
  - {type: tested-by, target: ../../tests/clientIntegration/detachedWindow.client.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/__tests__/detached.controller.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/__tests__/detachedWindow.client.test.tsx}
  - {type: tested-by, target: ../../src/shared/__tests__/detachedWindow.client.test.ts}
last_verified: 2026-12-22
confidence: high
---
# Detached windows

A detached window is its own webview with its own olas root, `detachedController`, and it owns one
tab. A user gets one by moving a tab out of the main window, and Merge puts the tab back. It has the
main window's tab commands, its own command palette and a leave guard. The guard keeps a tab from
leaving a window with its latest text unsaved. Read this page before you add a hotkey, a palette row
or a way to close a tab. The trap: a detached window has no sidebar and no tab strip, so a command
that needs one has nothing to act on there. Each window also has its own query cache, so a write in
one window does not refresh another.

## How a window learns of a write in another window

The sidecar must send an event after the write, with `broadcastEvent`. Each window's root handles the
event and reads the data again. An invalidate in the window that wrote reaches that window only.

- The reason is in [event-bus-atomic-events](../decisions/event-bus-atomic-events.md#another-window-learns-of-a-write-only-from-a-broadcast).
- The steps to add an event are in [how-to-sidecar](../guides/how-to-sidecar.md#a-trpc-procedure-end-to-end),
  under "Tell the other windows".

## The leave guard

A tab leaves a window only after the window's save lanes flush it. The roots call `lanesSaved` and
`lanesSavedFor` in `workspace/providers/leaveGuard.ts`. A failed flush keeps the tab where it is, keeps
the text and toasts the reason. The full table of calls and toasts is in
[tab-save-lanes](tab-save-lanes.md).

| Where | Call | Result |
|---|---|---|
| the main root | `closeTab`, `closeTabs`, `detachTab` | the tab strip, the context menu and the `tab.close` hotkey call them. The lanes `release` a tab only after the sidecar closed or moved it; a second close while the first waits is the same close |
| the detached root | `reattach()` | answers the id of the window the sidecar closed, or `null` when the tab stayed |
| the detached root | `beforeClose()` | `false` when the text did not save |

A detached window shows a tab a newer version saved under its own title. The title code skips the
connection name for a query tab with `payloadUnavailable`, because such a tab names no connection.

A SQL draft's and a Redis console's title is `<connection> • <database>` with the connection color. It reads the profile summaries (`root.profileSummaries`), not the records, because
a profile that needs its password has no record. An unavailable draft keeps its own title.

The detached window fills the page's `#root` with `flex-1 min-h-0`, not `h-screen`. `#root` is a
flex column, so the server health banner above the route takes its own height and the window takes the
rest.

`detachedWindow.tsx` calls `root.beforeClose()` first in `onCloseRequested`. When it answers `false`,
the handler calls `event.preventDefault()` and the window stays open. After a reattach the lanes hold
nothing, so `beforeClose` answers at once. The merge button calls `root.reattach()` and closes the
window only when it gets an id.

The main window's own close drains the lanes with `flushAll` and does not wait for a choice.

## A window the sidecar closed

A profile delete closes the profile's monitor, user-management and map tabs, detached ones too
(`closeDetachedTab` in `windowOperations.ts`). The sidecar closes the tab soft, with no purge,
removes the window row and broadcasts `workspace:invalidate` with `closedTabId`. The detached root has
`windowClosed`. It is true when the loaded shell holds no window for the tab. `detachedWindow.tsx` then
closes its webview. `sidecarClosedRef` is set for a reattach and for this
close, so `onCloseRequested` sends no second `window.close`.

## The tab comes back saved

After a detach or a close that the sidecar did, `release(tabId)` makes the old window's lanes forget
the tab. The writes (`removeTabOptimistically`, `removeTabsOptimistically`, `detachTab`) answer what
the sidecar did, so a refused close keeps the lanes and the next save does not meet a false conflict.
After a reattach, the sidecar broadcasts `workspace:invalidate` with `reattachedTabId`. The main window's
`applyWorkspaceEvent` invalidates that tab's `tab.get`, so it reads the saved record and not the text
it held before the detach.

On the sidecar, `reattachTab` checks that the tab and the target panel exist before it writes. It refuses a stale panel id from an MCP `window_reattach` call, and nothing changes. The window row, the tab's panel and order, and the active panel are then one transaction. See [modules/workspace](../modules/workspace.md).

## The commands of a detached window

`detachedWindow.tsx` registers these hotkeys for its one tab:

| Command | What it does |
|---|---|
| `editor.format` | formats the code |
| `query.execute` | `root.runs().execute(tabId)`, the window's own Run action. See [run-action](run-action.md) |
| `favorite.save` | emits `saveFavoriteHotkey` for the tab |
| `query.stop` | `root.runs().stop(tabId)` |
| `query.explain` | a SQL draft with no run on: `root.runs().execute(tabId, { explain: true })`; a query tab: emits `explainHotkey` |
| `query.runScript` | a SQL draft with no run on: `root.runs().execute(tabId, { script: true })` |
| `query.reviewChanges` | a provider query tab or a query tab: emits `reviewChangesHotkey` for the tab |
| `result.export` | emits `exportResultHotkey` for the tab |
| `tab.close` | closes the window, through the guard in `onCloseRequested` |
| Ctrl+K | opens the window's own palette |

The panel and tab-strip commands have nothing to act on here. The toolbar is the one that
`surfaceToolbarFor(tab.type)` registers, as in the main window's tab panel.

The detached root seeds its Run action from `operations.listOperations`, so a run that started in
the main window shows and stops here.

## The palette in a detached window

`detachedController` has `ensureCommandPalette`, the same accessor name as the main root, so the
shared palette view attaches under either root. The palette child builds on the first Ctrl+K and
nothing of the sidebar is built for it.

Choosing a row runs `navigateTo` in `features/commandPalette/commandPalette.navigate.ts`. The palette
controller owns the call, and the bridge pushes only `onCloseCommand`.

- `makeNavigateEnv` builds the env from the window's own deps, so a SQL routine's, sequence's or type's View details opens its details window in the window that holds the palette. A detached window installs the modal catalog itself. Open catalog is not offered there, as the connection row is not.
- The window's current tab is its own tab (`currentTabId`), so a tab command there acts on it. See [palette-commands-and-keys](palette-commands-and-keys.md).
- `offersRow(item, detachedTabId)` filters the rows. A detached window leaves out the `database` and
  `connection` rows, because they only move the main window's sidebar.
- A row that opens or shows a tab in the main window then focuses the main window
  (`MAIN_WINDOW_LABEL`). Those rows are an open tab, a closed tab, a favorite, a collection, a SQL table or view, and a Redis key. A tab that lives in a detached
  window gets that window focused.
- A collection row in a detached window opens the query tab and does not reveal it in the sidebar.
- A fresh-tab mark lives in one webview, and the main window shows the tab. So a detached window's
  collection, Browse and saved query send `autorun: true` with `tab.addQuery` and
  `providerTabs.create`, and mark nothing (`openFavorite`'s `inMainWindow`). The sidecar's `workspace:tab-added` push carries it, and the main window's
  `applyWorkspaceEvent` marks the tab before the shell write. A detached root
  marks nothing. An assistant's tab is never marked, by the push's `source` or by the tab's own
  `origin`. `providerTabs.create` takes `autorun` on a Browse, or on a saved query's request with
  its `favoriteId`, and refuses it on free SQL text.

## The window options

`src/shared/detachedWindow.ts` holds the options once. `detachedWindowOptions(tabId)` serves a new
window, which the system places. `restoredWindowOptions(tabId, bounds)` serves a window restored at
start. `DEFAULT_DETACHED_WINDOW_BOUNDS` is the default size, and the sidecar re-exports it.
`DETACHED_ROUTE` is the hash route that `main.tsx` reads.

## The test seam

`createDetachedRoot({ tabId, deps })` takes an optional `deps`, as `createAppRoot` takes
`depsOverrides`. The client integration harness has `openDetachedRoot(tabId)`, which builds a
detached root over its own client to the test sidecar.
`tests/clientIntegration/detachedWindow.client.integration.test.ts` uses it.

A scene draws a detached window with `scene({ detachedTabId })`. The decorator builds
`createDetachedRoot` in place of `createAppRoot`, and `Scene` draws `DetachedWindow`, as `main.tsx`
does for the route. The workspace needs the tab's window row, and `detachedWorkspace(tab)` in
`.storybook/fixtures/workspacesWorkflows.ts` adds it. The scenes are `Workflows/Detached*`.

## Known limits

- `platform.focusWindow` focuses a window even when `unminimize` is refused, because the window
  permission for it is not granted.
