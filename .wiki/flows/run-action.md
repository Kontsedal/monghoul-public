---
title: The Run action, submissions and Stop
type: flow
covers:
  - src/renderer/workspace/providers/runSubmissions.ts @9e00876082f8
  - src/renderer/workspace/providers/mongodbRunScope.ts @1c45b333067a
  - src/renderer/workspace/providers/sql/sqlRunPrepare.ts @efa9050dada9
  - src/renderer/workspace/providers/runSubmissions.types.ts @d6ef94c04abc
  - src/renderer/workspace/providers/providerCommands.controller.ts @96369bea1e73
  - src/renderer/features/mongodbQuery/queryToolbar/queryToolbar.controller.ts @b5e1b6511a1f
  - src/renderer/features/mongodbQuery/queryToolbar/queryToolbar.explain.ts @8afd084b8d5d
  - src/renderer/features/mongodbQuery/components/connectionUnavailableBanner.tsx @be38b8f54b40
  - src/renderer/workspace/tabPanel/useTabActions.tsx @d86fd8f870b8
  - src/renderer/workspace/surfaces/surfacePresentation.tsx @b6506ecb4e44
  - src/renderer/workspace/providers/redis/redisRunPrepare.ts @bd511d141f30
  - src/renderer/features/mongodbQuery/queryToolbar/queryToolbar.runTarget.ts @a152e321021d
edges:
  - {type: uses, target: tab-save-lanes.md}
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: query-execution.md}
  - {type: related, target: detached-windows.md}
  - {type: related, target: mcp-approval.md}
  - {type: tested-by, target: ../../src/renderer/workspace/providers/__tests__/runSubmissions.client.test.ts}
last_verified: 2026-12-22
confidence: high
---
# The Run action

This page covers how a Run of a tab reaches the sidecar in the renderer, and how Stop, a lost reply
and a run seen only by events work. Every Run of a query tab, a SQL draft or a Redis console goes
through one action on the window's root. The action waits for the tab's save lane, asks the
write-protection confirm and sends the run keyed by a new operation ID. A save lane is the queue
that saves a tab's text ([tab-save-lanes](tab-save-lanes.md)). Read this page before you add a way
to start a run. The trap: a run sent past this action can run an older text than the one on screen.

## Where it lives

`createRunSubmissions(env)` in `workspace/providers/runSubmissions.ts` is a plain module, not an Olas controller. Its types (`RunEnv`, `RunRequest`, `RunPlacement`) are in `runSubmissions.types.ts`. `providerCommandsController`, the root's command owner, holds it beside the save lanes. `runEnvFor(deps, lanes, ...)` wires it to `ctx.deps`. A submission holds no subscription and no effect, so a child controller per run would add a lifetime and nothing else.

- A controller reaches it as `ctx.deps.commands.runs()`.
- React reaches it through the root API's `runs()`. The root API also has `cloneTab(tabId)`.
- Each root has its own action. The detached root's API has `runs()` too, so a detached window runs its tab through its own lanes. See [detached-windows](detached-windows.md).

## The seed from the operations list

A run can start before a window's root exists: before a detach, a reattach or a reload. When `providerCommandsController` builds the action, it reads `operations.listOperations` once. It calls `adopt(tabId, id)` for each operation with `status` `running`, `kind` `query` and a `tabId`. That run then shows its spinner and its Stop in the new window.

The completion event of an adopted run may have gone before the window listened. So the action checks an adopted run again against the list, as it does for a lost reply. A failed read leaves the action empty, and the `tab:execute-start` events still feed it.

## `execute(tabId, { origin?, resultLimit?, ... })`

0. The tab's own guard comes first (`guard(tabId, check)`). When it answers true, the Run ends with `notRun` and nothing is sent.
   - A SQL draft registers its missing-value check of query parameters as its guard.
   - A tab whose assistant query waits for review answers true in both engines, with the hint "This request waits for your review. Use Approve & Run to run it." (`features/aiActivity/reviewedTabs.ts`). The MongoDB toolbar controller registers that guard, and a SQL draft puts it in its own.
   - The MongoDB Explain is no Run. The toolbar turns it off under review, and its click and key ask `blockRunUnderReview` themselves.
   - A MongoDB Explain that is off says why in its title (`explainOffWords` in `queryToolbar.runTarget.ts`). The causes are review, several selections, a plan or a query still running, no code, no connection, no database, or an unavailable connection. In the Builder, no code reads as "The Builder has no pipeline to explain yet". Explain reads the code the Builder writes when a stage changes.
   - The toolbar, a key, the palette and a margin button all pass the guard. The run on open, a repeat and a run of a result's statement do not ask. Those are Retry of the failed statement, Load more, Refresh and Rerun with N rows. Their offsets name the text of the run's revision, and the sidecar checks the values of every run.
   - A tab with pending grid edits asks next (`RunEnv.beforeRun`). Cancel ends the Run with `notRun`. The Run asks it last, after the save, the password and the write confirm. A Cancel or a failure before it keeps the draft.
1. Read the tab record. A tab with no connection or no database is not run. A tab whose profile is gone is refused with `UNAVAILABLE` ("The connection of this tab is unavailable"), from the toolbar and from a key.
2. Flush the tab's lanes: the code, and the tracked connection, database and read preference writes. A rejected flush toasts "The query was not run" and ends the Run.
3. Unless `origin` is `autoRun`, ask the write-protection confirm for the text the lane saved, and make its digest. The confirm comes after the flush, so it shows the text that runs. A declined confirm ends the Run.
4. Record a submission under a new operation ID, then send `tab.execute` with `confirmedWrite` and `resultLimit` when they apply. A refused run toasts "Failed to execute query", with the reason as the detail of the toast.

A Run on a tab that already runs starts a new run. The sidecar stops the older run, and `running` names the newest. A refused new run hands the tab back to the older one.

`execute` does not reject. A failure before the send, such as a record read, a connection read or the digest, toasts "The query was not run" with the reason. A Redis console toasts "The command was not run" and "Failed to execute command". Each keeps the reason in the detail.

## A tab whose connection is gone

`profileMissing(list, id)` in `data/queries/connections/providerProfiles.ts` is true when the loaded profile list lacks the tab's connection. The query tab controller then exposes `connectionUnavailable`, `connectionOptions`, `selectConnection` and `copyQuery`, and `ConnectionUnavailableBanner` shows them: Select connection and Copy query. A tab with no connection at all (`connectionId === ''`) is unavailable too, and the controller exposes `noConnection` for it. History's Open in tab makes such a draft for a query whose connection was deleted. It does not auto-run.

The toolbar takes a `connectionUnavailable` prop that turns Run, Explain and the replica read off. `execute` refuses with `UNAVAILABLE`. The schema, map hint, schema strip, result viewer schema and reference reads send nothing for the gone profile.

## What the action holds

| Name | Meaning |
|---|---|
| `running` | each tab with its newest live run that has no Stop sent |
| `stopping` | the tabs whose Stop is on the wire |
| `started`, `completed` | fed by the `tab:execute-start` and `tab:execute-complete` events, matched by operation ID |
| `reviewing` | the Redis consoles whose review reads the keys or waits on a confirm |
| `placed` | each draft's last answered statement place, for the error link |

A completion that names an operation ends only that run. A completion with no ID ends only the runs the window saw through events. It does not end a run this window started, because those end with their answers. `stop(tabId)` sends the Stop of the newest submission of the tab.

The sidecar sends no completion for a run it supersedes. So a start event that names a new run of a tab ends the older runs of that tab that this window saw through events or lost. Without this, an assistant run that the Run of the user replaced keeps the spinner and Stop on the tab.

A run this window knows only by a named start event is checked against the operations list at the lost-reply interval, as an adopted run is. It ends when the list no longer holds it, because an SSE gap can drop its completion event.

`stop` first ends any review in progress, so no confirm opens after it and nothing is sent. A tab that shows a run only by its stored mark (`env.markedRun`) adopts that run first, so Stop reaches it.

## A lost reply

A tRPC error with no data and a failed fetch as its cause is a lost reply. The run stays in `running` until one of these ends it, and the action sends the run once only:

- its completion event;
- the operations list no longer has its ID running, because the run finished or did not arrive. The action checks `operations.listOperations` every two seconds (`lostReplyCheckMs`) and tries again after a failed check;
- a Stop of it answers.

A resend with the same ID is wrong. The sidecar would join a run it still holds. After a sidecar restart the ID would be new to it, and a write could run twice.

## Callers

| Caller | What it sends |
|---|---|
| the toolbar | `onExecute` calls `execute`. `onStop` calls `stop`. `isExecuting` is `running` or the record's `result.executing`. `isStopPending` is `stopping` |
| the keyboard Run | `query.execute` in `hooks/useGlobalCommands.ts` calls `onExecuteQuery(tabId)` in `useAppController.tsx` in the main window. A detached window registers `query.execute` in `detachedWindow.tsx` and calls `root.runs().execute(tabId)` for its one tab |
| the tab strip | `useTabActions` gives Run, Stop and `isTabExecuting`. The spinner in `useTabPanelController.tsx` reads `running` and the operations feed |
| the auto-run | `execute` with `origin: 'autoRun'` and no confirm |
| Load more | `execute` with `resultLimit`. On a protected scope it asks the confirm, as Run does |
| the stopped auto-run | `AutoRunStoppedPrompt` shows the stopped text and a "Run" button, which is an ordinary Run |

The toolbar has no execute or stop mutation of its own. Its connection, database and read preference writes go to the save lanes with `track`, so every Run waits for them, from any caller.

## The toolbar registry

`SURFACE_TOOLBARS` and `surfaceToolbarFor` in `workspace/surfaces/surfacePresentation.tsx` register the query toolbar, the toolbar of a SQL draft and the toolbar of a Redis console. The draft's toolbar is the same `QueryToolbarView` over the draft's model (`providerToolbar.tsx`). The tab panel mounts the registered toolbar of the active tab's surface. The detached window mounts the toolbar that `surfaceToolbarFor` gives for its tab's type. See [guides/client-architecture](../guides/client-architecture.md).

## Clone and favorites

`app.cloneTab`, the toolbar's favorite save and update, and the markdown tab's favorite save and update (`flushContent`) flush the tab's lanes first. A rejected flush stops them with a toast and the reason: "The tab was not cloned", "The favorite was not saved" or "The favorite was not updated". See [flows/tab-save-lanes](tab-save-lanes.md).

## A SQL draft

`execute` reads the tab's record. A `provider-query` tab takes `prepareSql` (`sql/sqlRunPrepare.ts`) instead of the connection, the write confirm and the digest.

- It asks for the password of a `credentials-required` profile first. A run on open asks no password.
- It flushes until `requestSettled`, at most three times (`FLUSH_TRIES`). Then it stops with "The query is still being saved".
- It sends `providerTabs.execute` with `requestBase` (or the record's revision) and the editor's offsets. A move of the connection that this window has not saved yet names the connection of the run.
- `submit` is the one send path for every kind of tab, so a lost reply, Stop, adoption and the events are the same code.
- A `PASSWORD_REQUIRED` refusal asks once and sends once more with a new ID. The refusal comes before the sidecar registers anything, so the statement runs once.
- A `write-review-required` refusal asks `providerTabs.prepareWriteReview`, shows the MongoDB confirm through `sqlWriteConfirm`, and sends once more with the token. See [postgresql-writes](../modules/postgresql-writes.md).
- A token with less than `REVIEW_MARGIN_MS` (10 seconds) left after the confirm is asked for again, by `RunOptions.now`. The confirm shows again only when the facts of the new review differ.
- `placed` keeps each draft's last answered statement place, for the error link. It is set only for the newest send of the tab.
- A statement or a margin button whose place belongs to an older text runs nothing, and the Run says "The query changed since that run; run it again" (`QUERY_CHANGED`).

See [the client part of a PostgreSQL run](../modules/postgresql-runs.md).

## A Redis console

`prepare` sends a `redis` tab to `prepareRedis` in `redisRunPrepare.ts`. The arm reads the profile and asks a password once. It drains the console's save lane (`consoleLane`). Then it sends `redisTabs.execute` with the saved revision and the editor's offsets. A margin button sends its range instead, while the saved text still holds what the button stood for.

- The route picks the command and plans it. The window plans nothing.
- The answer's command range goes to `placed` for the newest send of the tab only, so Retry of the console runs that command again.
- A write that the route refuses for want of a review asks `redisTabs.prepareWriteReview`, shows `redisWriteConfirm`, and sends once more with the token. Cancel sends nothing and keeps the text. A token near its end is asked for again, as for a SQL write.
- While the review reads the keys (up to 5 seconds) or waits on the confirm, the console shows `reviewing`, and a second Run is refused. Stop ends the review. A SQL draft's review takes no such state.
- The arm's types live in `runSubmissions.types.ts`. The guard, Stop, the lost reply and `adopt` stay the Run action's own.

## A MongoDB selection

A MongoDB query tab's Run takes the editor's selection when it holds code.

- `selectionOf` (`mongodbRunScope.ts`) reads `RunEnv.querySelection` (the editor's store, `editor/mongodb/queryEditorState.ts`), sends `selection` with its text, and asks the write confirm about that text only.
- A selection of only blanks and comments runs nothing ("The selection holds no code").
- The editor reports the selected text with its offsets. A selection that the saved code does not hold at its place runs nothing (`SELECTION_MISMATCH_TEXT`). A Run does not take the whole code for a selection that exists.
- Several ranges with text, such as a multi-cursor or a column selection, run nothing (`SEVERAL_SELECTIONS_TEXT`). The editor reports the one range that holds text, or `several`.
- An auto-run and the Builder run the whole code. The Run of a stopped auto-run's prompt is an ordinary Run, so it takes the editor's selection.
- Load more sends `repeat: true`, in code mode and in the Builder. It runs the result's own `selection` while the code still holds it. It refuses with "The query changed since that run; run it again" when an edit moved it. It runs the whole code after a whole-code result. It does not run the whole script in place of a part, because the script can hold a write the part did not.
- The toolbar's words come from `queryToolbar.runTarget.ts`: `Run selection`, else `Run`. Run is off for a selection with no code, a mismatch or several selections.

## Where the offsets of a draft come from

The offsets come from one of three places: the `statement` of a result (Rerun with N rows), the `range` of a margin button, or the editor's selection and caret. A plain Run from the caret, with no selection and no Explain, calls `RunEnv.onCaretRun`. The command owner then shows the one-time `run-statement` tip when the draft has two statements or more.

## Run all (a script)

Run all is `execute(tabId, { script: true })`. It takes the same path and sends `providerTabs.executeScript` with the selection, else the whole text (`scriptOffsets`), and the On error choice of the tab.

- `scriptOnError` keeps that choice per tab in the memory of the window. A tab with none stops at the first failed statement.
- A script that needs a review asks `providerTabs.prepareScriptReview`. Its confirm counts the statements and the writes ("Run All Anyway").
- A refused script toasts "The script was not run" with the reason. A script is no caret Run, so it shows no tip. Retry sends `script` with the `statement` of the summary. The guard of the draft asks for a missing value of any statement of the script's place.
- `manualCommit` keeps the commit mode of each tab. A statement's Run and its review send `manualCommit`.
- On an engine whose client adapter has `sessions`, a script of a tab in Manual commit sends `session: true` and On error `stop`, whatever the On error choice of the tab. Its review asks with `session` too, so the confirm says that nothing is saved until the user commits. The script runs in the transaction of the tab.
