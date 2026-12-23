---
title: A detail read must not blank what the list row already carries, and must not draw the previous record while it waits
type: pitfall
covers:
  - src/renderer/features/modals/system/logsModal/detail/logsModal.detail.tsx @a45fd7daa429
  - src/renderer/features/modals/system/aiActivityModal/aiActivityDetail.view.tsx @e91283376682
  - src/renderer/features/modals/system/aiActivityModal/aiActivity.ts @19eeb3c50f3a
  - src/sidecar/operations/activity/activityReads.ts @085db7eba8d5
edges:
  - {type: related, target: olas-enabled-detaches.md}
  - {type: related, target: monaco-paints-before-its-theme-and-its-tokenizer-exist.md}
last_verified: 2026-12-23
confidence: high
---

# A detail read must not blank the row it already has

The Logs modal and the AI Activity modal show a list and the detail of the selected row. A list
query reads the rows, and a second query reads the one heavy field of a row by its id. Read this
page before you change what such a pane shows while the second query runs.

## The two rules

1. **Gate only the fields the by-id read adds.** The list row already carries the rest, so a pane
   that waits for the record hides content it is holding.
2. **Compare the record's id before you read it.** A keyed query serves the previous key's data
   for the turn before its own fetch lands.

## Why rule 1

The list is `operationLogs.listActivities` (`ActivityReads.list`): each row
carries the error and the first 512 characters of its stored request (`requestPreview`), and no
response. So the error and the start of the query are in hand the moment the row is clicked. The
full request, the response and a legacy row's metadata come with `getActivity`. The Query Code
block shows the preview until the full text lands, so it stays mounted.

A gate on the whole body in `logsModal.detail.tsx` would replace blocks that are already loaded with
a loading line on every click. It would also unmount each `CodeBlock`, which disposes its Monaco
editor and builds a new one for the next log, and the user sees a repaint. A pane that stays mounted
takes new text through `MonacoViewer`'s value sync.

`aiActivityDetail.view.tsx` is the shape to copy. It reads `const entry = detail ?? row`, renders
from that, and scopes the pending state to the arguments block, which is the only thing the by-id
record adds.

## Why rule 2

`selectedLog.detail` is the previous selection's record for one turn. Read unchecked, it draws one
log's response under another log's code, and the Logs modal's Copy Response button copies that other
log's response. Compare first:

```ts
const detail =
  selectedLog.detail?.activity.logId === selectedLog.logId ? selectedLog.detail : null;
```

`logsModal.controller.ts` does the same when it resolves `selectedLog`, and `aiActivity.ts`'s
`recordedCode` does it before it prefers the untruncated copy.

## What a pending state is for

Do not delete every pending state, because rule 1 is not "show nothing while you wait". The AI pane
keeps one line of `Loading arguments...` in the arguments slot. Without it the slot reads `No
arguments recorded for this call`, and the pane cannot claim that until the record lands. Draw a
pending marker where the pane would otherwise make a wrong statement. Do not draw one over content
that is already on screen.

## How to tell it regressed

Click down a list of logs with the arrow keys. The blocks must swap their text in place. A blank
pane, a word about loading, or a code block that fades and rebuilds means that a gate wraps the
whole body.
