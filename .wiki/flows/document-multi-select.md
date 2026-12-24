---
title: Document multi-select + bulk actions (Table & Tree)
type: flow
covers:
  - src/renderer/results/hooks/useDocumentSelection.ts @625a82f9ba63
  - src/renderer/results/components/selectionBar.tsx @4c30c9ac2a75
  - src/renderer/results/documentSelection.ts @4a0f4794ff81
  - src/renderer/results/resultViewer.actions.ts @351fbedff9ec
  - src/renderer/results/menus/resultViewer.menuSections.ts @6ede583780af
  - src/renderer/results/resultViewer.source.ts @1e4168bdd3d0
  - src/renderer/results/views/tableView/tableView.view.tsx @e00dd6b96a56
  - src/renderer/results/views/tableView/rows/useTableRowSelection.ts @10d0f4cd536a
  - src/renderer/results/views/treeView/treeView.view.tsx @54f1ea401b9f
  - src/renderer/results/views/treeView/treeRow.tsx @9f4f79c7678c
  - src/renderer/results/resultViewer.views.ts @61a8d502fe30
edges:
  - {type: uses, target: ../decisions/controller-view-pattern.md}
  - {type: tested-by, target: ../../src/renderer/results/hooks/__tests__/useDocumentSelection.client.test.ts}
  - {type: documented-in, target: ../../FEATURES.md}
last_verified: 2026-12-22
confidence: high
---

# Document multi-select + bulk actions

In a query's result, the Table and the Tree let the user select several documents and copy, compare
or delete them at once. Both use one selection state, so the gestures are the same. Read this page
before you change a click, a checkbox or a bulk action there. The trap: the selection holds
positions in the full result, and the table's sorted order is another order.

`createResultViewerViews` also gives `isCurrentTab`, which tells the table or tree that it is in the
current tab, so it registers the `result.*` commands for the palette. See
[palette-commands-and-keys](palette-commands-and-keys.md).

## The shared pieces

| Piece | What it owns |
|---|---|
| `results/documentSelection.ts` | The `Set<number>` of selected document indices and the Shift anchor, in the result viewer controller. `retain` moves the selected rows that stay after a delete |
| `grid/useRowSelectionGestures.ts` | The click gestures, which the grids of the other engines use too |
| `hooks/useDocumentSelection.ts` | The gestures for documents. Copy, Diff and Delete call the result actions (`resultViewer.actions.ts`), the same ones the bulk menu runs |
| `components/selectionBar.tsx` | The bar above the view: tri-state select-all box, count label, Copy / Diff / Delete / Cancel |
| `menus/resultViewer.menuSections.ts` | The bulk menu rows. They *replace* the per-row menu at 2+ selected |

## The selection key

The set holds **absolute document indices**. Each is the position in the full result array, not the position on the page. Table: `startIndex + pageOffset` (`tableView.controller.ts` `pageDocumentIndices`). Tree: `FlatRow.documentIndex`, which every row carries. Nested field rows carry it too, which is why a modifier click on a deep field can select its owning document without a lookup.

## What the two views parameterise

What differs is in the hook's options:

- **`plainClickSelects`** — `true` for the table (a plain click on the row-index cell toggles), `false` for the tree. In the tree a plain click expands/collapses, so only Ctrl/Cmd and Shift select.
- **`resolveRange(fromOrder, toOrder)`** — a Shift range is expressed in *visual* order, which is not the key space. The table can be sorted, so it maps the display range back through `displayToOriginalIndex`. The tree can't be sorted, so page documents are always in ascending index order and the mapping is the identity.

`onRowGesture` returns `true` when the gesture was a selection gesture. The tree relies on that return value to suppress its own expand/collapse and focus change (`treeRow.tsx` `handleClick`).

## Where the gesture is bound, and why it differs

- **Table** — `onMouseDown` on the sticky row-index cell only, so clicking a data cell never selects. The checkbox lives *inside* that cell and stops propagation (`virtualRow.tsx`).
- **Tree** — `onClick` on the whole row. It has to be `click`, not `mousedown`: the expand target is the same element, and `preventDefault` on mousedown does not suppress the following click. A separate `onMouseDown` `preventDefault`s on Shift only, to stop text selection across the range.

## Gutter geometry (tree only)

The tree has no permanent left column, so the checkbox gutter (`SELECT_COL_WIDTH = 22`) is inserted *only* while something is selected. Three places must add it together or the columns misalign: `treeRow.tsx`, `treeHeader.tsx` and `treeStickyOverlay.tsx`. The last two add an empty spacer. The overlay is `pointerEvents: 'none'`, so a checkbox there would pass clicks through to whatever row is scrolled underneath.

Only **document-header** rows get the `tree-row--selected` tint; nested field rows deliberately don't, or an expanded document would drown the view. `.tree-row--selected` mixes primary into the *solid* `--color-background-secondary` rather than into `transparent`, because the sticky overlay reuses the class and must stay opaque. The overlay
also [takes its own clicks](../pitfalls/a-pointer-transparent-overlay-sends-clicks-to-what-it-hides.md).

## Bulk delete

Copy and diff are renderer-local, and both take the documents as read, not the values that staged edits show. When Delete cannot run, the bar's Delete is disabled and its title says why (`deleteDisabledReason`). Delete goes to `deleteSelection` of the result actions, which calls `runDeleteFlow` in `resultViewer.documentActions.ts`. It generates a single `deleteMany` with an `$or` filter, shows the confirm dialog with the first 5 `_id`s, optimistically edits the tRPC cache, and restores the snapshot on failure. Every selected document needs an `_id` of any type, or the delete is refused with "A selected document has no _id". The delete checks the result generation and the write target again after the confirm. See [result-menus-binding](result-menus-binding.md). The delete runs as `tab.executeGenerated` with the digest of the confirmed code, and the server logs it as a `delete` with origin `user`. It resolves `{deleted: boolean}`, and `deleteSelection` clears the selection only on `true`. While the result stages edits (`staging.stages()`), a delete only marks the documents in the draft, with no confirm and no write.

## Rules to keep

- **Selection is page-scoped.** Both views clear on page change. The table does it in an effect keyed on `currentPage`/`startIndex`/`sortState`. The tree does it during render in its existing page-change block (so the bar never shows a stale count for one frame). The table also clears on **sort** change, because a re-sort invalidates the display-order anchor.
- **One selection for both views.** The result viewer owns it and hands it to the table and the tree, so a switch keeps it. A new generation (a run, Load more or a failed run) clears it. A delete moves the selected rows that stay, and a rollback clears it.
- **A right-click on a row outside a non-empty selection selects that row** (`selectForMenu`). Inside the selection the selection stays, and a selection of several rows gets the bulk menu.
- **Escape must stay conditional in the tree.** It only consumes the key when something is selected; otherwise it has to keep bubbling so the result view can leave fullscreen (`commands.ts` `app.closeDialog` sets `stopsPropagation: false`).
- **`TreeRow` has a hand-written memo comparator.** New selection props must be added to it or rows
  won't repaint when the selection changes. This is not selection-specific: with `rowIndex` missing
  from it, a click focuses the wrong row. See
  [memo-comparator-must-list-invisible-props](../pitfalls/memo-comparator-must-list-invisible-props.md).
- A SQL result's grid shows the same Diff: two or more selected rows open the
  same window (`document-diff`) with `rows` in place of `documents`. `sqlRowDiffEntries`
  (`providerRowDiff.ts`) writes each row's JSON itself, so an int8 or a numeric keeps every digit.
  NULL is `null`, a cut value keeps its cut label, a repeated column name gets `#n` as the header.
  And a key that still repeats gets one more `#n`. A row with a cut
  value is marked `cut`. The pane then says the text matched but cut values were not compared,
  not "Identical". The diff is per page, because a page change clears the selection.
  The window's title is "Row Diff", and its label is the table's key column when the result has
  edit facts, else the row number. The SQL selection menu has Show Diff too (`result.diffRows`).
