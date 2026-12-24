---
title: Staged edits of a MongoDB result
type: module
covers:
  - src/renderer/results/resultViewer.staging.ts @ea0492b9751f
  - src/renderer/results/resultViewer.stagedApply.ts @b5d8bc0617ee
  - src/renderer/results/resultViewer.stagedMenu.ts @843c7eb1cc9c
  - src/renderer/results/resultViewer.writes.ts @981b4219d513
  - src/renderer/results/values/mongoEditDraft.ts @7581723930a4
  - src/renderer/results/values/stagedApplyCodegen.ts @59b588595983
  - src/renderer/results/values/mongoDraftMarks.ts @657c844c77f1
  - src/renderer/results/values/mongoStagedReview.ts @49b4448fbed9
  - src/renderer/workspace/providers/stageEdits.ts @ad02750d8a9d
  - src/renderer/results/components/edit/mongoDraftStrip.tsx @581598578638
  - src/renderer/features/sqlQuery/edit/pendingChangesStrip.tsx @d939bd0b7101
  - src/renderer/features/sqlQuery/edit/outcomeStrip.tsx @d080d9b02347
  - src/renderer/results/grid/draftMarks.ts @03722f5924d3
  - src/renderer/features/modals/prompts/mutationReview/reviewWords.ts @e60d5e35677b
  - src/sidecar/query/loggedRequestText.ts @85234a86eb87
edges:
  - {type: related, target: postgresql-edits-draft.md}
  - {type: related, target: ../flows/result-menus-binding.md}
  - {type: uses, target: write-protection.md}
  - {type: uses, target: operation-logs.md}
  - {type: documented-in, target: ../../FEATURES.md}
  - {type: tested-by, target: ../../src/renderer/results/__tests__/resultViewer.staging.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/__tests__/resultViewer.stagedApply.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/values/__tests__/mongoEditDraft.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/values/__tests__/stagedApplyCodegen.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/values/__tests__/mongoDraftMarks.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/grid/__tests__/draftMarks.client.test.tsx}
  - {type: tested-by, target: ../../tests/integration/query/stagedApply.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Staged edits of a MongoDB result

This page covers the draft of a MongoDB result's inline edits and deletes. It says when an edit
stages, what the views show, how the review and the apply work, and what the menus offer. The parts the user
sees are every engine's (the SQL band, the review dialog, the marks), so read
[postgresql-edits-draft](postgresql-edits-draft.md) for their shared rules.

The trap: the draft belongs to the result it was staged on, not to the tab's target. An apply that
writes to the tab's connection now, or after the result changed, writes the wrong documents.

## Where the code is

| File | What it holds |
|---|---|
| `results/values/mongoEditDraft.ts` | The pure draft keyed by `_id`: `stageFieldEdit`, `stageDeletes`, `revertFieldChange`, `undoDeletion`, `orderedChanges`, `readValueAt`. |
| `results/values/stagedApplyCodegen.ts` | `stagedApplyScript`, `changeStatement`, `oldValueFilter`, `parseApplyAnswer`. |
| `results/values/mongoDraftMarks.ts` | `draftMarksOf`, `markOfDocument`, `fieldStaged`: the marks of the views. |
| `results/values/mongoStagedReview.ts` | `stagedReviewView` and `outcomeLines`: the review's data and the outcome list. |
| `results/resultViewer.staging.ts` | The draft of one result viewer: the stage branch, `shownValue`, `marks`, stale, busy, the pending count. |
| `results/resultViewer.stagedApply.ts` | Review, Apply, Stop, the outcome line and the review key. |
| `results/resultViewer.stagedMenu.ts` | The menu rows of the draft, with the SQL menu's IDs. |
| `results/resultViewer.writes.ts` | The generated write, `patchResultField`, `removeDocuments`, `documentAsRead`. |
| `workspace/providers/stageEdits.ts` | `mongoStagesEdits`: the profile's setting. |
| `results/components/edit/mongoDraftStrip.tsx` | The band and the outcome line over the result. |
| `src/sidecar/query/loggedRequestText.ts` | The cap of a generated write's logged code. |

`results/` is `src/renderer/results/`.

## When an edit stages

- A MongoDB profile's Stage edits setting is off by default (`stageEdits`, a `view` key: a change
  keeps the revision). `mongoStagesEdits(profile)` is the setting alone.
- `stages()` is true while the result's source profile stages, or the draft holds changes. Then
  the inline save stages and the delete flow marks the documents, before any confirm, write or
  cache patch (`stageEdit`, `stageDeletes`). A delete shows no confirm.
- A change is keyed by the document's `_id` key, so a sort or a page keeps it on its document. The
  `_id` itself cannot change. A field set back to the value as read is no change.
- The limits refuse the whole intent: 100 changes (a changed or a deleted document counts one),
  1 MiB a value, 4 MiB in all.
- A review or an apply holds the draft (`setBusy`): staging, Revert, Undo and Discard refuse with
  `BUSY_MONGO_DRAFT_TEXT`.

## What the views show

- The table and the tree read `shownValue`: each changed document is a clone with each new value
  as Extended JSON at its path. The raw view, the chart and export read the result as read.
- `marks` gives each touched document one mark by `_id` key: its staged dot paths, the top-level
  columns that hold them, `deleted` and `conflict`. A mark that says the same keeps its object.
- `VirtualRow` and `TreeRow` list `draftMark` in their memo comparators, so a staged edit repaints
  only the rows it marks. The marks reach the views past their bridges, as `editLayer` does.
- The classes and titles are `draftMarks.ts`'s, with `editTitle(..., 'document')`. A table cell
  that holds a staged path is tinted, every cell of a deleted document is struck, and a conflict
  draws its line. The tree tints the value cell (`data-tree-value`), because the injected
  `.tree-row` background paints over a class on the row; it lines a conflict on the header.
- Every action that leaves the result reads the document or the value as read (`documentAsRead`):
  Copy, Clone, Insert, Show Diff, Filter by This Value and the preview drawer.
- Edit Document, Edit Field in New Tab and Unset Field of a staged document are disabled.

## The review

- `stagedReviewView` builds the shared dialog's view from `orderedChanges`: the collection, the
  database, the connection, the counts, one line a change named by `formatIdForDisplay`, and one
  statement a change (`changeStatement`). `providerId: 'mongodb'`, `transaction: false`, no
  `expiresAt`.
- An update's cell is the field path, with the BSON type of the new value as its `type`; the
  dialog shows it beside the new value. The value as read is a shell literal through its exact
  mark (`readValueText`), or `absent`.
- A delete lists the top-level fields of the document as read, less `_id`.
- The columns list each updated path first, then the deleted documents' fields, so an update's cell
  is not pushed out of sight by a wide deleted document.
- Discard on a row drops that change (`dropChange`) and shows the draft again in the same dialog;
  an empty draft closes it. There is no Show Diff: an inline edit sets a scalar.

## The apply

- The strip's Apply applies with no dialog. A draft that holds a delete opens the review instead,
  which replaces the delete confirm.
- `run` writes ONE script (`stagedApplyScript`) through `tab.executeGenerated`, to the draft's
  source: its connection, database and revision. A source that no longer matches the write target
  refuses with `RESULT_CHANGED`.
- Write Protection scans the script and asks once (`checkWriteProtection`); the mutation sends the
  digest of the script for the source's revision. A refusal writes nothing and keeps the draft.
- The window names the operation (`operationId`), so Stop cancels it with `operations.cancelTask`.
- `parseApplyAnswer` gives each change applied, not applied (with a reason) or unknown. A request
  with no answer, or an empty answer, leaves each change unknown.

## The outcome

- An applied update is written into the cached result (`patchResultField`, the view-reset flag
  set) and leaves the draft. Applied deletes leave the cache through `removeDocuments`, which moves
  the exact types, and the selection follows.
- A not-applied change stays in the draft, and `setNotApplied` keeps its reason. A reason of
  `CONFLICT_TEXT` marks the document; the mark ends when the change leaves the draft.
- Any unknown status calls `markStale`: the draft keeps its changes, offers only Copy draft and
  Discard, and says `UNKNOWN_MONGO_DRAFT_TEXT`.
- The line (`OutcomeStrip`, shared with SQL): "N changes applied.", or how many were not applied or
  are unknown, with `ChangeOutcomeList` listing each change's status and reason.
- A new result ends a line that is not unknown. An empty draft ends a line of changes not applied.
  Dismiss ends any line and clears the conflict marks.

## Menus and the key

- `resultViewer.stagedMenu.ts` gives Revert Field Change on a staged field or a cell that holds
  one, with the SQL ID `grid.revertCell`. Undo Document Deletion (`grid.undoDelete`) takes Delete
  Document's place on a deleted document.
- Review Changes, Copy Draft and Discard Changes are in the result's own menu and in the cell,
  row, field, document and node menus. Copy Draft shows only on a stale or partly applied draft.
- `query.reviewChanges` takes a `query` tab; the apply module answers `reviewChangesHotkey`.

## What ends or guards a draft

- Run and Load more ask Pending Grid Changes, and a close, a detach and a reattach go through the
  leave guard (`pendingEdits`). A new result from elsewhere and a write target that turns not ok
  make the draft stale (`STALE_MONGO_DRAFT_TEXT`).
- The pending count goes to the sidecar (`providerMutations.setPending`), and a viewer's first
  report says 0. An assistant's `tab_close` answers `GRID_CHANGES_PENDING`. An assistant's writes
  do not stage: the staging module is in the window, and MCP writes go to the sidecar.

## The operation log

- The log row of a generated write keeps the first 64 KiB of its code and the tail
  "... (cut, N bytes in all)" (`loggedRequestText`). The digest and the run take the whole code.

## How to change the common things

- **Add a draft intent.** Write it in `mongoEditDraft.ts`, expose it on the staging module, refuse
  it while busy, and add a case to `mongoEditDraft.client.test.ts`.
- **Add a menu row.** Add its descriptor and handler in `resultViewer.stagedMenu.ts` and place it in
  `menus/resultViewer.menuSections.ts`.
- **Change a filter of the old-value check.** Edit `oldValueFilter`, and extend
  `tests/integration/query/stagedApply.integration.test.ts`, which runs each filter on a real server.
- **Check a change on screen.** The scenes are `Query Tab/Staged Edits`, `Staged Edits Tree`,
  `Staged Edits Review`, `Staged Edits Partial Outcome` and `Modals/Edit Connection Stage Edits`.

## Related

- [postgresql-edits-draft](postgresql-edits-draft.md): the SQL draft and the shared parts
- [result-menus-binding](../flows/result-menus-binding.md): the result menus and the write target
- [write-protection](write-protection.md): the confirm and the digest
- [operation-logs](operation-logs.md): the log row of a generated write
