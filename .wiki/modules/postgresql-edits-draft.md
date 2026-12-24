---
title: Grid edits of a SQL result, the draft, the review and the apply in the window
type: module
covers:
  - src/renderer/features/sqlQuery/edit/providerQuery.mutation.ts @ff5cd65c8725
  - src/renderer/features/sqlQuery/edit/draft/providerQuery.editFacts.ts @b206169f915b
  - src/renderer/features/sqlQuery/edit/draft/providerQuery.shownRows.ts @a06c1c5ac4c6
  - src/renderer/features/sqlQuery/edit/draft/providerQuery.rebase.ts @4255af8cc7c6
  - src/renderer/features/sqlQuery/edit/draft/providerQuery.pendingReport.ts @88bac9d57808
  - src/renderer/features/sqlQuery/edit/providerMutationDraft.ts @cbef792474cb
  - src/renderer/data/queries/providerMutations.ts @9cc8786e93be
  - src/renderer/features/sqlQuery/edit/providerQuery.review.ts @0d87c95eb862
  - src/renderer/features/sqlQuery/edit/review/providerQuery.reviewView.ts @f1687a572c1d
  - src/renderer/features/sqlQuery/edit/review/providerQuery.applyBatch.ts @b32fab1c7ed0
  - src/renderer/features/sqlQuery/edit/review/providerQuery.partialOutcome.ts @ec6dae6458dd
  - src/renderer/features/sqlQuery/edit/providerQuery.direct.ts @1fcbb17ed130
  - src/renderer/features/sqlQuery/providerQuery.editing.ts @c33f4682fa30
  - src/renderer/features/sqlQuery/edit/providerQuery.addRow.ts @a608adaefec3
  - src/renderer/workspace/providers/stageEdits.ts @ad02750d8a9d
  - src/renderer/features/sqlQuery/edit/pendingChangesStrip.tsx @d939bd0b7101
  - src/renderer/results/grid/draftMarks.ts @03722f5924d3
  - src/renderer/features/modals/prompts/mutationReview/reviewWords.ts @e60d5e35677b
  - src/renderer/features/sqlQuery/providerQuery.controller.ts @f4db2869ff7b
  - src/renderer/features/sqlQuery/menus/providerResult.menus.ts @c690cf95b04b
  - src/renderer/features/sqlQuery/edit/providerJsonDiff.ts @f8fa389827e2
  - src/renderer/platform/services/mutationReview.ts @afa1618d6ef4
  - src/renderer/workspace/providers/pendingEdits.ts @8c428fa22242
  - src/renderer/workspace/providers/leaveGuard.ts @b16a0686b2fe
  - src/renderer/workspace/providers/runSubmissions.ts @9e00876082f8
  - src/renderer/workspace/providers/sql/sqlClientAdapters.ts @0ba9d82e8611
  - src/renderer/features/modals/prompts/mutationReview/index.tsx @b5a487d787f3
  - src/renderer/features/modals/prompts/mutationReview/mutationReviewDialog.tsx @8ea93f9cfe99
  - src/renderer/features/modals/prompts/mutationReview/reviewDiffTable.tsx @d72ee3371d8e
  - src/renderer/features/sqlQuery/resultArea/providerEditParts.tsx @0d2fea10a50d
  - src/renderer/features/sqlQuery/edit/outcomeStrip.tsx @d080d9b02347
  - src/renderer/features/sqlQuery/edit/providerChangeOutcomes.tsx @88f7e5b42951
  - src/renderer/features/sqlQuery/grid/providerResultCells.tsx @a08e542487cf
  - src/renderer/features/sqlQuery/resultArea/resultStrip.tsx @31634f2e714d
edges:
  - {type: uses, target: postgresql-edits.md}
  - {type: uses, target: postgresql-edits-server.md}
  - {type: related, target: postgresql-edits-editor.md}
  - {type: related, target: clickhouse-edits.md}
  - {type: related, target: mongodb-staged-edits.md}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/edit/__tests__/providerMutationDraft.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/edit/__tests__/providerQuery.mutation.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/edit/__tests__/providerQuery.review.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/edit/__tests__/providerQuery.direct.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/edit/__tests__/providerJsonDiff.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/modals/prompts/mutationReview/__tests__/mutationReview.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/workspace/providers/__tests__/pendingEdits.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/workspace/providers/__tests__/leaveGuard.client.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/providerGridEdit.client.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Grid edits of a SQL result, the draft

This page covers the window's part after a stage. It holds the draft of staged changes, when it
turns stale, and what the grid, the menus, the Add row form and the draft strip show. It then
covers the review dialog, the apply and its outcomes, Reload rows, and the guards before a tab
leaves or runs. The editor of one value is on [postgresql-edits-editor](postgresql-edits-editor.md).

The trap: the draft belongs to the read it was staged on, not to the SQL text. A change that makes
the draft follow the editor's text, or apply after its read changed, writes the wrong rows.

## Where the code is

| File | What it holds |
|---|---|
| `features/sqlQuery/edit/providerMutationDraft.ts` | The pure rules: `setCell`, `deleteRows`, `addRow`, `revertCell`, `undoDelete`, `removeNewRow`, `sqlLiteral`. |
| `features/sqlQuery/edit/providerQuery.mutation.ts` | `createProviderMutation`: the draft, stale, Reload rows, Copy draft. |
| `features/sqlQuery/edit/draft/` | The draft's parts: its edit facts, the shown rows by token and key, `rebaseDraft`, the pending count's report. |
| `data/queries/providerMutations.ts` | `providerEditStateQuery`: the read's edit facts. |
| `features/sqlQuery/edit/providerQuery.review.ts` | `createProviderReview`: prepare, the dialog, the apply and the outcome. |
| `features/sqlQuery/edit/review/` | The review's parts: the dialog's view (`viewOf`), `sendBatch` with its one retry, the outcome of a batch that ended in part. |
| `features/sqlQuery/edit/providerQuery.direct.ts` | `createProviderDirect`: an edit that writes when it is saved (Stage edits off), and its Undo. |
| `features/sqlQuery/providerQuery.editing.ts` | `createProviderEditing`: the draft, the review, the direct writes and the editor of one tab, and the setting's read. |
| `features/sqlQuery/edit/providerQuery.addRow.ts` | `createAddRow`: the Add row form. |
| `workspace/providers/stageEdits.ts` | `stagesEdits`, MongoDB's `mongoStagesEdits`, and the forms' words of the setting. |
| `features/sqlQuery/edit/pendingChangesStrip.tsx` | `PendingChangesStrip`: the band of the pending changes with plain props, which the SQL draft and a MongoDB result's draft draw. |
| `results/grid/draftMarks.ts` | The classes of a staged, a deleted and a conflict cell, and the cell title (`editTitle`), which every engine's views share. |
| `features/modals/prompts/mutationReview/reviewWords.ts` | The review dialog's words by engine: row or document, SQL or Code, stage or statement, and the box of an engine with no transaction. |
| `platform/services/mutationReview.ts` | The review dialog as a service, like `confirm`. |
| `features/modals/prompts/mutationReview/` | `MutationReviewProvider`, the lazy dialog and `reviewDiffTable.tsx`. |
| `features/sqlQuery/resultArea/providerEditParts.tsx` | `DraftStrip`, the outcome line and the Add row panel. The line's band is `outcomeStrip.tsx`, with plain props, which MongoDB's staged edits draw too. |
| `workspace/providers/pendingEdits.ts` | The window's registry of tabs with pending edits. |

The renderer paths in the table are under `src/renderer/`.

## The draft

- `createProviderMutation` is a module on the SQL draft controller's context, as the grid and the
  chart are, so a change of the result view keeps it.
- It reads the shown read's facts with `providerEditStateQuery`. The key holds the tab, the read's
  operation and the profile's revision, so a profile edit reads them again.
- A write's RETURNING rows are never edited, and their facts are not asked for.
- The staged changes live in memory only. The draft keys a change by the row token or the new row's
  draft ID, not by the row's place. Therefore each change stays on its row through a sort, a filter
  or a page.
- A cell set again replaces its value. A cell set back to the read's value is no change.
- A deleted row loses its cell changes. Removing a new row removes its draft.
- The limits refuse the whole intent before anything stages: 100 changes, 1 MiB a value and
  4 MiB together. The count is the adapter's `gridEdits.changes` in `sqlClientAdapters.ts`, so
  ClickHouse takes 50.
- A row the facts refuse (`rowRefusals`) stages no change. Each intent answers null, or why it
  staged nothing.
- While the shown result is a previous one, the draft stages nothing new (`PREVIOUS_RESULT_TEXT`).

## When the draft turns stale

A draft with changes turns stale, and keeps its changes, when:

- the read it staged against is no longer shown;
- its facts end (`expired`), or the profile's revision changes;
- `providerData:changed` comes for its connection and the read's database, or for its connection
  with no database, as a ClickHouse write sends it;
- a `committed` or `unknown` `providerMutations:complete` comes for its tab.

A rolled-back apply keeps the draft for a new review. A stale draft stages nothing, and Copy draft
and Discard still work. `serverPush.controller.ts` passes the two events to the emitters
`providerDataChanged` and `providerMutationComplete`.

## What the grid draws

- The grid draws a staged value in place of the read's, with a mark and a title. A deleted row is
  struck through. A read-only cell's title says why.
- A staged cell draws what it stages: DEFAULT as its keyword, a JSON value as its text.
- The row of the last apply's conflict carries a mark (`conflictToken`, `CellMark.conflict`).
- The cell, row, selection and background menus have these items. For values: Edit Value, Set NULL,
  Set DEFAULT and Revert Cell Change. For rows: Delete Row, Undo Row Deletion, Delete Selected Rows
  and Insert Row. For the draft: Review Changes, Copy Draft and Discard Changes. Each item has an icon, and an item that cannot run says why.
- Set DEFAULT follows the column's own `hasDefault`, which a login with no INSERT also has. An
  engine that takes DEFAULT only in a new row offers none in an update (`updateDefault`).
- Insert Row is MongoDB's Insert Document: its word, its `insert` icon and its own section in the
  cell menu, the row menu and the result's own menu.
- The header has no button of its own. The result's menu opens on a right-click in the grid's
  empty places (`onBackgroundContextMenu`, `data-grid-empty`) and on an empty result's block.
- The selection bar's Delete stages each selected row or none.

## The Add row form

- Insert Row opens a panel over the grid with each field of the insert descriptor, the required
  fields first, each group in the table's order.
- The first required field takes the focus, else the first field. A field with a default starts at
  DEFAULT, and any other optional field at NULL.
- Stage row adds the row and its values in one intent. A refused value keeps the form open and
  changes no draft.
- `EditInputs` takes `typeOptions` and the type `default` for the form. The form's field label is
  the name alone, so its choice names the field's type.

## The draft strip

- Each band over a SQL result is a `ResultStrip`: at least 28 px, `text-10`, `2xs` buttons, and
  the main action in Button's `tint` variant.
- The strip reads "N pending changes", with the new rows and the stale text, then Discard, Review
  and "Apply N changes" on the right.
- The count's tooltip says that copy, export and the chart use the rows as the database returned
  them.
- The strip lists each new row with its values and a Remove button.
- Copy draft shows only on a stale or a rolled-back draft, which cannot be applied. It names each
  row by the key values the read showed, never by a token. The draft and the review write keys and
  values as SQL literals (`sqlLiteral`).
- A read whose snapshot ended, with no pending change, shows `edit-expired` with Run again. The
  text says that the snapshot lasts 30 minutes and a write in its database ends it.

## The review

- Review sends the draft's changes, with the read and the snapshot they belong to, to
  `providerMutations.prepare`. A draft that changed meanwhile drops the late answer.
- A refusal that ends the read (`EDIT_SNAPSHOT_EXPIRED`, `SCHEMA_CHANGED`) makes the draft stale.
- The dialog is a service (`deps.mutationReview`): plain data in, and `apply`, `again`, `back` or
  `{ discard: changeIndex }` out. `MutationReviewProvider` answers the caller.
- The dialog loads behind `lazy()` only while a review is open, because the provider sits in the
  boot tree and the boot budget has no room for it.
- The provider sits inside `ThemeProvider` in `trpc.tsx`. Show Diff draws the Monaco diff pane,
  which reads the theme. Above the theme the pane throws.
- A dialog that fails to load or to draw answers Back (`ReviewBoundary`), and the draft stays.
- The dialog's title is Review Changes. Its first line names the table, the database and the
  connection. The second line says how the batch runs, and the third counts each kind.
- `reviewDiffTable.tsx` shows the batch as one table. It has a mark column of `−`, `~` or `+`, the
  sticky Row column, and the table's columns that a change touches.
- A delete is a grey row of its values from the loaded result. An update's changed cell is tinted,
  with the old value small and struck above the new. An insert is "New row N".
- A value the result holds only cut or as bytes shows the grid's text. One it does not hold says
  "unavailable". NULL and DEFAULT are in italics, so they differ from the text `NULL`.
- Each row has a sticky Discard. The review drops that change from the draft (`dropChange`) and
  prepares the rest again, or ends with an empty draft.
- The dialog stays open through that and through `again`, marked as updating, and the next show
  replaces its content. `review()` calls `mutationReview.close()` after it, which closes a dialog
  that nothing showed again.
- A json or jsonb update has Show Diff. It opens MongoDB's Document Diff window over the review,
  titled `Value Diff: <column>` (`jsonValueDiff`). `indentJsonText` lays each side out one member a
  line and changes only white space outside strings.
- The SQL and its typed parameters fold under one `Disclosure`. Each statement has Copy, and a row
  version shows as `row version`.
- The footer says "Valid until" the preview's end. A preview past its time turns Apply into
  Review again.
- A ClickHouse review lists the changes and the stages apart; see
  [clickhouse-edits](clickhouse-edits.md).

## The apply

- The strip's Apply (`review.applyNow`) builds the same batch and applies it with no dialog.
- On a write-protected connection MongoDB's confirm asks first, from the strip and from the
  dialog. The server takes the batch only with `confirmedProtection`.
- Apply sends the batch under a new operation ID. A request with no answer asks once more under the
  same ID. When that second ask fails too, the outcome is unknown.
- A review or an apply holds the whole draft. Staging, Revert Cell Change, Undo Row Deletion,
  Remove and Discard refuse with `BUSY_DRAFT_TEXT`, and their buttons and menu rows are off.
- Stop works until the commit starts. Then the strip says `Committing…`. A ClickHouse apply says
  `Writing…` once its first stage goes out, because each stage commits on its own.

## The outcomes

- **Committed.** The draft is done, and the draft's own read runs again (`refreshAfterCommit`). That
  read keeps the grid under a thin line and a Refreshing badge (`refreshing`).
- The committed values stay in their cells with no mark until the new rows land (`mutation.held`,
  `CellMark.held`), so the grid does not show the old values for a moment.
- The apply ended the read's snapshot, so its facts say `expired` until the new read lands. The
  expired strip waits for it (`awaitingRead`) and shows when the read does not run.
- When the window did not send the read, the line says that the results need a refresh.
- **Rolled back.** The draft stays. A conflict names its row with the server's text
  (`ROW_CONFLICT_TEXT`, `ROWS_AMBIGUOUS_TEXT` or `ROW_SKIPPED_TEXT`). The client's `CONFLICT_TEXT`
  shows only for a conflict with no text.
- **Unknown.** The draft freezes with "Write outcome unknown. The commit was not confirmed, so the
  changes may be saved. Check the database before you apply again." Review and Apply are off, and
  there is no Retry.
- The outcome line shows at any count. It is the one place that says the outcome: no toast repeats
  it, except a toast for an outcome out of sight (`tellOutOfSight`).
- A new read ends a committed line, except the read the commit ran again.

## Stage edits off

A PostgreSQL or SQLite profile can turn off Stage edits (`stageEdits: false` in its config). An
edit is then written when the user saves it. A ClickHouse edit stages in each case, because each
stage of its batch commits on its own.

- `createProviderEditing` reads the setting from `sqlProfileViewQuery` (`stagesEdits`). A view
  that is not read yet, or failed, stages.
- `direct.run` wraps each intent of the editor. The intents are a cell's save, Set NULL, Set DEFAULT, a node's
  save and Unset Field, Delete Row, Delete Selected Rows and the Add row form's Insert row.
- An intent writes only while the draft holds no change and is not stale (`direct.saves`). Else it
  stages, so the grid does not mix written and pending changes.
- A write stages the one change, then calls `review.applyNow(true)`: prepare and apply with no
  dialog, the same batch and every server check. No route is new.
- A failed write keeps the change in the draft, with the strip and the outcome line of a failed
  Apply. A prepare refusal says "The change was not saved". A refused protection confirm keeps the
  change too.
- The commit ends the read's snapshot, and the draft's read runs again. From the save until the new
  read lands (`mutation.afterCommit`), `direct.blocked` refuses each start and stage with
  `WRITING_TEXT`. The new rows close an open editor, so an editor must not open on the old rows.
- Tab keeps the next cell by its key cells and column name (`nextCell` in `providerQuery.edit.ts`).
  Its editor opens when the new facts land, on the row with the same key. A failed write opens it
  at once.
- The cost: no type-ahead during the write and the read. A key typed then opens no editor.
- While the Add row form is open, another write waits (`ADD_ROW_OPEN_TEXT`), because the read after
  it would close the form.
- A delete asks first with `direct.confirmDelete`: the table and the count, as MongoDB's Delete
  Document. A delete on a write-protected connection then meets the protection confirm too.
- **Undo.** A direct change of one cell keeps its old value when the read cell was whole (text or
  NULL). The committed line offers Undo while it shows, when the row is found again by its key
  cells (`mutation.tokenOfKey`). Undo is a direct write of the old value, and its own line offers
  no Undo.
- The editor's word is Save while edits write (`edit.commit`), so the hint says "Enter saves.", as
  MongoDB's editor does. The cell being written says "This change is being written."
- A change of the setting is a `view` change of the profile: the revision stays, and an open draft
  stays as it is.

## Reload rows

- Reload rows is the way out of a conflict and of a stale draft. It runs the draft's read again
  with no discard question (`RunRequest.keepDraft`). After a conflict, Apply is not the strip's
  main action.
- It runs only the draft's own statement, when this window placed the read and the SQL is
  unchanged. Else it runs nothing and says why.
- When the new read's facts arrive, `rebase` moves the draft. It takes only a read of the same
  table, database and connection with the same key columns. Any other read makes the draft stale.
- A row is found by its key cells, which the draft keeps for each staged row (`keyCells`). A key
  that two rows of the new read share, and a row in the new read's `rowRefusals`, take no change.
- A column and an insert field move by name and attribute number, so a column made again under
  the same name does not take the change.
- A cell set to what the new row holds drops out. A new row that lost a value drops out whole,
  because it would insert another row.
- A toast names each change that dropped out.
- Reload rows stays off after an unknown outcome (`markUnknown`), because the batch may have
  committed and its new rows would go in again. A read that does not start ends the reload.

## Before a tab leaves or runs

- Each draft registers a port in the window's `pendingEdits` registry.
- A tab with pending edits asks MongoDB's confirm, "Pending Grid Changes", with Discard Changes and
  Cancel.
- The leave guard (`leaveGuard.ts`) asks after the save lanes flush, for a close, a detach, a
  reattach and a closed detached window. A clone keeps the source tab and asks nothing.
- The Run action asks through `RunEnv.beforeRun`, after the password and the save and right before
  the send. A SQL write's review comes after it. The draft goes only once the run starts, so a
  Cancel at any of them keeps the draft.
- A change of the connection, the database or the schema asks the same question ("Changing the
  target"). An edit of the SQL asks nothing and keeps the draft.
- A draft in review or apply refuses the action with a toast, because the apply's outcome must reach
  its draft.
- Ctrl+K has Review pending changes (`query.reviewChanges`, no chord). It reaches the tab's review
  through the event `reviewChangesHotkey`.
- The draft reports its pending count to the sidecar with `setPending`. The last report wins, a
  failed one is sent again, and the first report says 0.

## How to change the common things

- **Add a draft intent.** Write it as a pure function in `providerMutationDraft.ts`, expose it on
  `createProviderMutation`, refuse it while `busy`, and add a case to
  `src/renderer/features/sqlQuery/edit/__tests__/providerMutationDraft.client.test.ts`.
- **Add a menu item.** Add it to `providerResult.menus.ts` with its targets, its icon and the
  reason it cannot run, and place it in `providerResult.sections.ts`.
- **Add a review column or mark.** Add the field to `MutationReviewChange` in
  `platform/services/mutationReview.ts`, fill it in `viewOf` of `providerQuery.reviewView.ts`,
  and draw it in `reviewDiffTable.tsx`.
- **Add a stale trigger.** Call `outdate()` from the event in `providerQuery.mutation.ts`.

## Related

- [postgresql-edits](postgresql-edits.md): the map of the grid edit pages
- [postgresql-edits-server](postgresql-edits-server.md): prepare and apply in the sidecar
- [postgresql-edits-editor](postgresql-edits-editor.md): the editor of one value
- [clickhouse-edits](clickhouse-edits.md): ClickHouse's review lines and partial outcome
