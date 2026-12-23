---
title: Tab save lanes, the code revision and the conflict choice
type: flow
covers:
  - src/renderer/workspace/providers/saveLanes.ts @82d39ed6341a
  - src/renderer/workspace/providers/providerCommands.controller.ts @96369bea1e73
  - src/renderer/workspace/providers/leaveGuard.ts @b16a0686b2fe
  - src/renderer/workspace/providers/commandPort.ts @c1e4eccdb79c
  - src/sidecar/workspace/workspaceRepository.ts @73aace176f90
  - src/renderer/features/mongodbQuery/queryTab.controller.ts @b0e6067a4f69
  - src/renderer/features/markdownViewer/useMarkdownViewerController.ts @5a37553495df
  - src/renderer/workspace/providers/redis/redisConsoleLane.ts @e8fbc6738103
  - src/renderer/workspace/providers/unsavedToast.ts @0f36a2a68c01
edges:
  - {type: uses, target: ../entities/WorkspaceRepository.md}
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: query-execution.md}
  - {type: related, target: run-action.md}
  - {type: related, target: detached-windows.md}
  - {type: related, target: mcp-approval.md}
  - {type: related, target: aggregation-builder-state.md}
  - {type: tested-by, target: ../../src/renderer/workspace/providers/__tests__/saveLanes.client.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/workspace/tabs.integration.test.ts}
last_verified: 2026-12-23
confidence: high
---
# Tab save lanes

A tab's text goes to the sidecar through a save lane. The lane keeps the writes in order, drops
none, and tells the user when another writer saved the text first. This page covers the revision
check on the server, the lane rules, the leave guard and the conflict choice. Read it before you add
an action that reads, moves or closes a tab. The trap: the sidecar runs the stored text, so an
action that does not `flush` first can use an older text than the one on screen.

## The revision check on the server

A query tab has `codeRevision` in its `data` payload. A row with no revision reads 0, so old stores
need no migration stage. `tab.setCode` takes `{id, code, expectedRevision?}` and answers a
`SetCodeResult` (`src/shared/types.ts`):

| Answer | When |
|---|---|
| `{status: 'saved', revision}` | the code was written, and the revision is now one higher |
| `{status: 'conflict', revision, code}` | `expectedRevision` differs from the stored one, so nothing was written and the stored text comes back |
| `{status: 'missing'}` | the tab is gone, it is not a query tab, or a newer app saved it (`payloadUnavailable`) |

`WorkspaceRepository.updateTabCode` does the read, the check and the write as one link of the tab's chain, so two writes cannot both pass the check. A write with no `expectedRevision` writes and raises the revision.

The MCP `workspace_update` tool takes an optional `expectedRevision`. A stale one answers `REQUEST_CONFLICT` with the current revision and code, and writes nothing. A call with none wins and moves the revision. The tool sends the new revision with the code in its `workspace:tab-updated` push, so a window that holds nothing takes it as its base. A window that holds unsaved text keeps its base and meets a conflict at its next save.

A `provider-query` tab (a SQL draft) has its own revision, `requestRevision`, and its own save. `WorkspaceModel.saveProviderRequest` runs through `WorkspaceRepository.updateProviderTabData`, one link of the tab's chain like `updateTabCode`. A stale revision answers `{status: 'conflict', code: 'REQUEST_CONFLICT', requestRevision, request}` with the stored request, and writes nothing. A request equal to the stored one answers `saved` with no write. The request lane below sends it.

## The lane rules

`createSaveLanes` keeps one lane per tab and kind. The kinds are the query code, the markdown content, the builder state and the request of a SQL draft. `track(tabId, work)` holds other writes of the tab, such as the toolbar's target writes, and `flush` waits for them whatever they answer.

- A lane has one snapshot in flight. A snapshot that arrives while one is in flight replaces the pending one, so the lane coalesces edits. A snapshot that was sent does not change.
- `flush(tabId)` resolves when every lane of the tab has saved its latest snapshot. It rejects when a lane failed or met a conflict. A failed lane tries its unsaved snapshot again first.
- A failed or conflicting save keeps the newest text in the lane as `unsaved`. That is the text typed while the save was on the wire, when there is one, else the sent snapshot.
- The code lane sends the revision it holds as `expectedRevision`. A `saved` answer moves that base to the new revision.
- `observeCode(tabId, revision)` moves the base up to the stored record's revision, but only while the lane holds nothing unsaved. Otherwise the next save reports the conflict.
- `acceptsRecord(tabId, revision)` is true when the lane holds nothing and the record is not older than the base. The query tab copies the record's code into the editor only then, so a refresh during a save or a late answer does not replace newer text.
- `latestContent(tabId)` is the last markdown text this window submitted. The markdown tab starts from it after a move or a remount, because the record can still hold the older text.
- `release(tabId)` forgets a tab that left the window: its code base, its markdown text, its builder state and its tracked writes. A tab that comes back reads its record, not a base or a text this window kept from before.
- `flushAll` flushes every tab. It does not reject.
- Every lane keeps why its last save failed, and clears it when a later save succeeds: `codeFailure`, `contentFailure`, `builderFailure` and `requestFailure`.
- `unsaved` maps each tab whose code, markdown or builder lane is failed to the reason. The tab strip marks those tabs Not saved, with the reason as the title, until every one of those lanes saved again. `unsavedEpisode(tabId)` counts the times the tab went from saved to not saved. A second failure, with the same reason or in the tab's other lane, does not count.
- `createUnsavedToast` (`unsavedToast.ts`) toasts the first failure of each episode, with the reason as the detail. The texts are "Could not save the query", "Could not save the note", "Could not save the pipeline" and, for a draft or a console, their own. A view arms it when it may toast, and takes the count at that moment as seen, so a view that mounts again does not repeat an old failure. The markdown tab arms it at its first save.
- The query tab stays quiet while its builder is open. One failed builder edit fails the code lane and the builder lane, and it gives one toast.

The editor answers `editorCodeSync` with `onChange` and the same text. `onCodeChange` does not submit a text that the editor buffer already holds, so the stored text is not saved a second time.

## Who owns the lanes

`providerCommandsController` is the root's command owner. It builds the lanes over the `tab.setCode`, `tab.setContent`, `tab.setBuilderState` and `providerTabs.updateRequest` procedures. It registers `flushAll` of the lanes and of the Redis console lane with `pendingWrites`, so the window's close path drains them. The main root and the detached root each attach one. The controller lives as long as the document. So a tab that suspends, a view that unmounts or a builder that closes does not end a save it started.

## The port

Controllers reach the lanes through `ctx.deps.commands.saveLanes()`, and the Run action through `ctx.deps.commands.runs()`. The port also gives `pendingEdits()` and `consoleLane()`. `buildDeps` in `root.ts` makes a fresh `CommandPort` for each root. The root controller calls `install` with an accessor for its command owner before it builds its tab collection, and the first call attaches the child. A second `install` throws, and `saveLanes()` throws before the first one. A test fills a port with `install`, as the root does.

## Which actions flush

| Action | What it does with the lane |
|---|---|
| a keystroke in the query editor | `submitCode` through `onCodeChange` |
| every Run | the Run action awaits `flush`. That covers the toolbar's Run, the keyboard Run, the tab strip's Run, the auto-run and Load more. When the flush rejects, the Run stops with the toast "The query was not run" |
| clone and the favorite save and update | `app.cloneTab` and the toolbar await `flush`. A rejection stops them with the toast "The tab was not cloned", "The favorite was not saved" or "The favorite was not updated", with the reason as its detail |
| a tab close, a detach, a reattach and the close of a detached window | the leave guard (`lanesSaved`, `lanesSavedFor` in `providers/leaveGuard.ts`) awaits `flush`. A rejection keeps the tab where it is, keeps the text and toasts the failure with the reason as its detail. See the next section |
| the MCP approval | `flushEditorBuffer` awaits `flush`, so a failed save or a conflict stops the approval |
| the aggregation builder | `submitBuilder` for the persist and for the dispose flush |
| the markdown tab | `saveContent` calls `submitContent` on each change. No timer is left, and an unmount drops nothing |
| the window close | `flushAll` through `pendingWrites` |

A failed save shows through the unsaved toast and the Not saved mark of the tab strip. The lane tries the unsaved text again at the next flush.

## The leave guard

A tab leaves its window only after the window's lanes flush it. The guard flushes the Redis console lane too (`providers/redis/redisConsoleLane.ts`), so the last text of a console saves before its tab leaves. A console whose save failed or met the text of another window stays, with the reason. The close and detach paths release both lanes.

After the flush, the guard asks more questions when `action` is set:

- A tab with pending grid edits asks to discard them, through the window's `pendingEdits` registry
  (`providers/pendingEdits.ts`, see [postgresql-edits](../modules/postgresql-edits.md)).
- A close of a tab with an open SQL transaction that wrote asks Roll back (the default), Commit or Cancel. A transaction with no write, a move and a clone ask nothing.

`lanesSaved(deps, tabId, failure, action?)` flushes one tab. It answers `false` after it toasts
`failure` with the reason. With an `action`, such as `Closing the tab`, it then asks these
questions. A clone passes none, because it keeps the source tab. `lanesSavedFor(deps, tabIds,
failure)` flushes several tabs at once, asks each tab in turn, and answers the tabs that may leave.
It shows one toast for the tabs whose flush failed.

| Caller | Toast when the flush rejects |
|---|---|
| the main root's `closeTab` | "The tab was not closed" |
| the main root's `closeTabs` | "A tab was not closed" or "N tabs were not closed". It closes the saved tabs in one write and keeps the others open |
| the main root's `detachTab` | "The tab was not moved to a new window" |
| the detached root's `reattach` | "The tab was not moved back" |
| the detached root's `beforeClose` | "The window was not closed" |

The tab strip, the `tab.close` hotkey, the context menu and the merge button of the detached window go through these. After the write, the lanes `release(tabId)` only the tabs the sidecar closed or moved. The detached window's `onCloseRequested` calls `preventDefault` when `beforeClose` answers `false`. The main window's own close drains the lanes with `flushAll` and does not wait for a choice, because the app quits. A failed save does not keep that window open. See [detached-windows](detached-windows.md).

## The conflict choice

A conflict stops the code lane. The query tab shows `CodeConflictBanner`: "This query was saved from elsewhere while you edited it." with two buttons. Edits typed while the banner shows replace the `unsaved` text, so "Use mine" saves the newest text.

- **Use mine** calls `resolveConflict(tabId, 'mine')`. The lane takes the stored revision as its base and saves the local text over the stored one.
- **Use theirs** calls `resolveConflict(tabId, 'theirs')`. The lane drops the local text and answers the stored one. The controller loads it into the editor buffer, emits `editorCodeSync` and refetches the tab record.

The markdown and builder lanes have no conflict check, because only the code has a revision.

## The request lane of a SQL draft

A `provider-query` tab saves through its own lane kind (`submitRequest`). It holds the whole
request, not a text, and its base is `requestRevision`. It waits `REQUEST_SAVE_DEBOUNCE_MS`, which
is 250 ms, after the last change. Then it sends through the writer `setRequest`, which is
`providerTabs.updateRequest`. `flush` sends a waiting request at once, so a close, a detach or a
clone saves first. `flushAll` includes the request lanes. `release` clears the timer.

A move to another connection is `submitRequest(tab, request, connectionId)`. It sends the latest request at once, and every send carries the move until one is saved. A failed send keeps the move. A move whose connection is gone (`NOT_FOUND`) drops the move and fails, and the request stays for the next send. `requestMove` names the move.

`resolveRequestConflict(tab, 'mine')` sends the local request with the move over the stored revision. `theirs` drops both.

- The status stays `saving` while a change waits for its timer, also after an earlier save answers. No toolbar shows it. A draft, like a MongoDB tab, shows no save state, and a failed save toasts.
- A conflict keeps the local request in `unsaved`. A change that still waits for its timer is newer, so it becomes the kept request and is not sent. Changes typed while the conflict shows replace it. `resolveRequestConflict` ends the conflict and answers both requests.
- The draft shows the MongoDB banner (`ConflictBanner` in `codeConflictBanner.tsx`). **Use theirs** is the controller's `reloadSaved`: the stored request goes into the editor with `editorCodeSync`, and the tab record is read again. **Use mine** is `useMine`, which saves the local request over the stored revision.
- A save that the server answers `NOT_FOUND` cannot succeed. The lane drops the request and keeps the reason in `requestFailure`. A flush then resolves, and a close can leave.
- A record replaces the local request only when `acceptsRequestRecord` holds: nothing waiting, nothing unsaved, and a revision not older than the base. `observeRequest` then moves the base.
- `shownRequest` is the request the window shows: its newest `submitRequest`, else the record `observeRequest` last took, else the choice of a conflict. An approval binds it at the click.

### Two reads for a draft's Run

`requestBase(tabId)` answers the revision of the last request this window saved or observed, and `undefined` when the lane has seen none. `requestSettled(tabId)` answers whether the request lane holds nothing waiting, in flight or kept back. The Run of a draft flushes until the lane is settled, at most three times. Then it reads the text and the offsets in the same turn.

## The Redis console lane

`redisConsoleLane.ts` keeps the request lane's rules for a Redis console's text and database. The window's command owner holds it beside the save lanes, as `consoleLane()`. A text change waits 250 ms. A database change and `flush` send at once. Each save names the revision it was based on (`redisTabs.saveConsole`). A conflict stops the lane and keeps the local text until the user picks the stored one or saves over it. The leave guard and the Run action flush it.

## What the lanes leave out

A connection or database change does not wait for the code lane, because that write does not read the code. The lanes track the change (`track`), so every Run waits for both.
