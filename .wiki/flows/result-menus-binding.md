---
title: Result menus and their binding (source, generation, write target, the _id rule)
type: flow
covers:
  - src/shared/types.ts @4a404e55f71b
  - src/sidecar/providers/mongodb/script/dbProxy/sourceDocuments.ts @98f51a66e0be
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyCursor.ts @7971e7445ef2
  - src/renderer/results/resultViewer.source.ts @1e4168bdd3d0
  - src/renderer/results/resultViewer.actions.ts @351fbedff9ec
  - src/renderer/results/menus/resultViewer.menuSections.ts @6ede583780af
  - src/renderer/results/menus/resultMenuTarget.ts @8b06e5ece861
  - src/renderer/results/resultViewer.headerActions.ts @846f43d8e869
  - src/renderer/results/components/edit/mongoEditLayer.tsx @8e106dc1ac6c
  - src/renderer/results/resultViewer.editorKind.ts @f552ecd133d9
  - src/renderer/results/components/edit/useMongoEditReveal.ts @81eede53bdc5
  - src/renderer/results/views/tableView/useTableEditLayer.tsx @2239a3de0619
  - src/renderer/results/components/edit/mongoEditAnchors.tsx @e60641e0003d
  - src/renderer/results/grid/anchoredEditor/layerDrops.tsx @f886dece90d0
  - src/renderer/results/resultViewer.inlineEdit.ts @9e5ac604be79
  - src/renderer/results/resultViewer.documentActions.ts @b5caedeff1e7
  - src/renderer/results/resultViewer.previewDrawer.ts @6c7ccaa7ba18
  - src/shared/codeLiterals.ts @bb2bbdafe340
  - src/renderer/results/values/copyText.ts @269192098947
  - src/renderer/results/components/resultMenuSections.tsx @e715108852ac
  - src/renderer/results/views/chartView/components/chartIcons.tsx @3649b488a24f
  - src/renderer/results/resultViewer.staging.ts @ea0492b9751f
  - src/renderer/results/components/edit/mongoDraftStrip.tsx @581598578638
  - src/renderer/results/resultViewer.stagedMenu.ts @843c7eb1cc9c
edges:
  - {type: uses, target: query-execution.md}
  - {type: uses, target: document-multi-select.md}
  - {type: uses, target: exact-result-types.md}
  - {type: related, target: ../modules/providers.md}
  - {type: related, target: ../modules/write-protection.md}
  - {type: related, target: ../modules/mongodb-staged-edits.md}
  - {type: related, target: ../decisions/ui-feature-visibility-debloater.md}
  - {type: documented-in, target: ../../FEATURES.md}
last_verified: 2026-12-23
confidence: high
---

# Result menus and their binding

The result menus are the context menus of the table, the tree and the nested viewer, the selection
bar, the result header and the view tabs. Read this page before you add a menu row or a write on a
MongoDB result. The trap: a write goes to the place the rows came from, not to the place the tab
points at. A user can switch the tab's connection while an older result is on screen.

## The source of a result

The MongoDB executor stamps a successful run with `QueryResult.source` (`ResultSource`). It holds
the profile ID, the database of the one collection the run read, the operation ID, the configuration
revision, and `documents`. A failed run has no stamp, and neither has a result that a version before
2.0 stored. The stamp holds no document, so `stripResultDocuments` keeps it.

`documents` is true when the rows are stored documents of that collection. `sourceDocuments.ts`
reads the report that the proxy makes during the run (`operations`, `reshaped`) and answers no for
anything it does not know. These cases give no.

- A method other than `find`, `findOne` or `aggregate`, or a write.
- An aggregation stage other than `$match`, `$sort`, `$skip`, `$limit` and `$sample`.
- A `$project` or `$unset` that does more than keep or drop fields.
- A cursor `map`, an aggregation cursor stage builder that reshapes, or a database-level pipeline.
- A find or findOne projection that does more than keep or drop fields (`projectionPicksFields`):
  a computed value, `$slice`, `$elemMatch`, or a renamed `_id`.
- A returned value the proxy did not answer. Only a cursor the proxy wrapped, the array its
  `toArray` resolved to, or the document a `findOne` resolved to counts (`isAnswer`). A JavaScript
  `map`, a spread or a literal is a value the script built.

The driver gets a copy of each pipeline, so code that changes the array or a stage after the call
changes nothing the guard did not read. Under a guard the copy is the sent form (`sentForm.ts`),
and otherwise it is `copyPipeline`. The cursor wrapper is in
`dbProxyCursor.ts`. Its `onOpened` option receives each cursor the wrapper makes, a clone included, so the end of the run can close it.

## The generation and the write target

The generation of a result is the operation ID of its stamp. A result with no stamp has the
generation of its `executedAt`. `resultViewer.source.ts` gives `writeAuthorityOf`: a write target
(the profile and the database of the result) or a reason why there is none. A write needs the
stamp, the loaded profiles list, the profile, and the same configuration revision; the server
refuses a generated write whose `configRevision` the profile no longer has (`STALE_REVISION`). The
reasons are the constants of that file, for example "Run the query again to edit" and "The connection changed. Run the query again to
edit". Editing a profile makes a new revision, so its shown rows are read-only until the query runs
again.

The document actions and the generated helper tabs use this target. Filter by This Value and the
reference links only read, so `readTargetOf` gives them the source, or the tab when there is none. The
confirm digest names the revision the result was read at. The delete and the inline save check the
generation and the target again after their confirm. A changed result refuses with "The result
changed. Run the query again". A rollback after a failed write patches only the result the write
started on, and the edit finds its row again by its `_id` key. When the edit changed `_id` itself, `updateResultValue` answers the key the document has after the write, and the rollback finds the row by that key.

## The `_id` rule

A document has an `_id` when the field is there and not null. Any type counts, and a string of 24
hex digits stays a string. The filter comes from the value itself (`hasDocumentId`, `idKeyOf`, and
`generateFieldUpdateCode`, which takes the value). Edit, Delete and Unset Field on this document need an `_id`. Clone,
Insert and Unset Field on all documents do not. A bulk delete needs one for every selected document. The code generators refuse a
delete with no `_id`, because an empty `{}` inside an `$or` matches every document.

The inline editor keeps the `_id`, the generation and the field path from the moment it opens. A new
result closes it. After a delete moves the rows, it finds the document by its `_id` key. An update
that matched no document reports "No document matched the _id" and puts the value back.

Values edit in the anchored editor's layer. A double-click on a value opens the field over it (`MongoEditLayer`). In the table, the field is over
the cell, in the host of the table's `ResultGridShell`. In the expanded object's panel, it is over
the node's value, with its key in view. `findEditedTableCell` finds that place by `data-expanded-for`
and `data-node-path`, and takes the cell when the panel is closed. In the tree, the field is over the
row's value column, in a host over the tree's scroll area. `findEditedTreeValue` finds it by
`data-path` and `data-tree-value`. The bridge hands the layer the
edit's signals (`editLayer`), so a keystroke draws the layer and not the table. `mongoEditorFor`
picks the field from the BSON type. The default is one line. A Boolean gets true and false, a Date
gets the calendar (ISO text), and a String with schema suggestions gets them in a list,
`useEnumDrop`, shared with the SQL grid. A String with a line break, over 200 characters or grown
with Alt+Enter gets the text box. Null gets an empty field with `null` as its placeholder, where a
typed text makes a String. The toolbar has
the type chip with the BSON types, then Cancel and Save as icon buttons. Enter saves one
line and Ctrl+Enter a text box. Escape cancels, Alt+Down opens the type list, and Tab goes to the
toolbar. MongoDB has no Tab chain, because each Save is a write. A value refusal (a bad number
or date, `EditingState.error`) shows under the field and turns Save off, and Enter keeps the edit
and its text. Save keeps the editor open with its spinner until
the write answers, and sends nothing while a write runs. The field is read-only and the
machine takes no value, type or box change while the write runs, so a success loses no typing. A
change made behind the write-protection confirm stays open over the saved value. A value unchanged from the opening
one writes nothing and asks no confirm. A refused write puts the cell back and shows the
server's reason under the field (`writeError`), and Save tries again with the same value. A new result during a write closes the edit, and only the write's own "Saved" or "Failed
to save" speaks. A click away closes an edit that still holds its opening value
(`EditingState.originalValue`, `editChanged`) and keeps a changed one, whose toolbar flashes in
the warning colour. Nothing is written. A double-click on another value while a changed edit
is open opens nothing: the open toolbar flashes and a toast says why (`attention`,
`OPEN_EDIT_CHANGED`). A String with a carriage return does not open (`CARRIAGE_RETURN_TEXT`), since the field would change it. A String grown into the text box keeps it in the edit's
state (`expanded`). The table and the tree keep the edited row drawn (`keepEditedRows`), and the
table also keeps the expanded object's panel (`editedRowEntries`). The layer hides while its
anchor is out of view. A key in it brings the row back, turning the page first when the
document is on another one (`useMongoEditReveal`). Enter and Escape give the focus back to the
table's cell or the tree's row (`useEditFocusReturn`). The tree's field takes the panel's
density. A result panel dragged to a sliver cancels the open edit with a toast
(`cancelHidden`). The scenes
are `Query Tab/Table Edit`, `Table Edit Enum`, `Table Edit Date`, `Table Edit Refused`, `Table Edit
Nested` and `Tree Edit`, and `Marketing/Inline Edit`.

## The menus

`resultViewer.actions.ts` registers the actions with their action IDs, the feature IDs and the
row IDs, so a hidden feature stays hidden. `menus/resultViewer.menuSections.ts` builds the cell,
row, field, document, node and bulk menus as data rows, which run through `createActionMenu` (see
[providers](../modules/providers.md)). A view captures the target when the menu opens
(`ContextData.target`: generation, row position, document, `_id` key, field). The dispatch refuses a
target whose generation changed or whose position now holds another document, and the row's click
toasts why it ran nothing. An open menu closes when the generation changes.

- A result that is not stored documents of one collection has no write rows. A write that cannot
  run now is a disabled row with its reason. Copy rows stay on every menu.
- `resultMenuSections.tsx` draws the rows with the result menus' own icon map; it also holds a SQL
  result's Exclude This Value and query sort icons. The selection bar's Copy, Diff and
  Delete run the bulk menu's work through `useDocumentSelection`. The bar's Delete is off with the
  bulk menu row's reason (`deleteAvailability`), and follows a change of `writeAuthority`.
- `resultViewer.headerActions.ts` gives the header menu for every engine: Copy Column Name, Pin or
  Unpin Column, Fit Column Width, and a section titled "Loaded rows". That section has Sort
  Ascending, Sort Descending and Clear Sort. The sort rows sort the loaded rows, as a click on the
  header does. The sort the rows have already, or a Clear Sort with no sort, is a disabled row with
  its reason. A SQL result passes its `isLive`. The module also gives the view tab menu with Set
  default and Reset. Reset shows "No default view is set" when there is none.
- A right-click on the table's empty places opens the result's own menu, a `background` target in
  both engines. Its row Export Loaded Results (`resultViewer.exportAction.ts`) opens the
  result header's export menu on its Loaded scope, and Ctrl+K's Export results (`result.export`)
  opens the same menu. The row has the Export button's feature, and when the menu cannot open
  (no button on screen, no rows, an export running) it is disabled with the reason.
- Every copy goes through one `copyText` path with a success toast and a failure toast. Copy Value
  of an object or an array copies its exact Extended JSON (`valueCopyText`, with the marks of
  [exact-result-types](exact-result-types.md)).
- A table row's Insert Document keeps its own section.
- Each chart type has its icon in `CHART_ICONS` in `chartIcons.tsx`, and `chartTypeIcon` gives
  it. The record is typed over every `ChartType`, so a new type with no icon fails the typecheck.

## Staged edits

A MongoDB connection with Stage edits on (off by default) keeps a result's inline edits and
deletes in a draft until an apply. [mongodb-staged-edits](../modules/mongodb-staged-edits.md) is the
module page; these are the rules the menus and the views follow.

- While the source profile stages or the draft holds changes, `handleSaveAndClose` stages the edit
  and `runDeleteFlow` marks the documents, before any confirm, write or cache patch. Delete
  Document and Delete Documents keep their labels in both modes. A staged delete shows no confirm,
  because the review replaces it.
- The table and the tree read `shownValue`. They draw each document's mark (`draftMark`, in their
  memo comparators). Every action that leaves the result reads the document or the value as read
  (`documentAsRead`), because a staged value is not in the database. Those actions are Copy, Clone
  Document, Insert Document, Show Diff, Filter by This Value and the preview drawer.
- Edit Document, Edit Field in New Tab and Unset Field of a document the draft changes or deletes
  are disabled rows, with "This document has staged changes. Apply or discard them first."
- The draft's rows have the SQL menus' IDs and icons (`resultViewer.stagedMenu.ts`): Revert Field
  Change on a staged field, and Undo Document Deletion in Delete Document's place. Review Changes and
  Discard Changes are in the result's own menu and the cell, row, field, document and node menus. Copy
  Draft joins them only when the draft is stale or an apply wrote a part of it. The tree has no empty place to right-click, so its menus carry them too.
- Run and Load more ask the Pending Grid Changes question, and a close, a detach and a reattach
  go through the leave guard (`pendingEdits.register`). A new generation that no Run discarded,
  a write target that turns not ok, and an unknown apply outcome make the draft stale.
- The count goes to the sidecar with `providerMutations.setPending`. A `query` tab's count goes to
  the first store, which `gridDrafts.pendingCount` sums, so an assistant's `tab_close` answers
  `GRID_CHANGES_PENDING`.
- The band over the result is `MongoDraftStrip`: the shared `PendingChangesStrip` with Review and
  Apply, and the shared `OutcomeStrip` for the last apply. The editor's commit word is Stage then.

## Generated code

A collection name and a field path in generated code are string literals (`stringLiteral` in
`codeLiterals.ts`). A name with a quote, a backslash or a control character becomes a JSON string.
A line or paragraph separator and a lone surrogate become `\u` escapes, because the editor shows
the first two as line breaks and a save as UTF-8 replaces the third. Any other name keeps its
single quotes. Every string the document generators take from a document (a string `_id`, an
ObjectId, a date, a binary, a symbol, a DBRef) is a JSON literal too.

The one encoder serves the document generators, the aggregation builder, the explain view's index
suggestions and the Create Index dialog. It serves the Database Map's queries and `$lookup` text in
the renderer and the sidecar. It also serves the editor's `$lookup` snippets and the rename's
operation log line. `tests/helpers/app/generatedCode.ts` runs generated code against a fake `db` to
read the names back. A snippet's `{{collectionName}}` is filled by `snippetPlaceholder.ts` instead,
because there the name goes inside a literal the snippet already opened.

## Selection

The result viewer owns one selection for the table and the tree, and a generation change clears it.
See [document-multi-select](document-multi-select.md). A right-click on a row outside a non-empty
selection selects that row. Inside the selection, the selection stays and a selection of several
rows gets the bulk menu.
