---
title: A hand-written memo comparator has to list every prop the component reads, not every prop you can see
type: pitfall
covers:
  - src/renderer/results/views/treeView/treeRow.tsx @9f4f79c7678c
  - src/renderer/results/views/tableView/virtualRow.tsx @0dd09d809721
  - src/renderer/results/views/treeView/treeView.view.tsx @54f1ea401b9f
  - src/renderer/results/views/treeView/useTreeFocusedRow.ts @6c38054f8b97
edges:
  - {type: related, target: ../flows/document-multi-select.md}
  - {type: tested-by, target: ../../src/renderer/results/views/treeView/__tests__/treeRow.client.test.tsx}
last_verified: 2026-12-22
confidence: high
---

# A hand-written memo comparator has to list every prop the component reads, not every prop you can see

Read this page before you add a prop to a row of the tree or the table, or write a comparator for
`memo`. `memo(Component, areEqual)` asks your function, and only your function, whether a prop
changed. A
prop left out of it is not a missed optimisation: the component keeps the value it mounted with.
There is no warning.

The two virtualized rows of the result viewer each have a comparator. `virtualRow.tsx` (table)
lists its two positional props, `index` and `displayIndex`. `treeRow.tsx` must list `rowIndex`.

## Why `rowIndex` is easy to miss

`rowIndex` is never shown. It looks like plumbing, and it is a render input twice:

```tsx
onClick(rowIndex);                                     // → setFocusedIndex, i.e. the focus ring
!isDocHeader && rowIndex % 2 === 0 && 'tree-row--alt'  // → the zebra stripe's parity
```

It also changes with nothing else changing. An expand or a collapse shifts every row below, while
`row`, `value`, `expanded`, widths, focus and match state stay equal. Without `rowIndex` in the
comparator, a click below an expanded node reports the old index, so the focus ring appears on
another row. The stripes keep the old parity, so two adjacent rows share a background.

## The same mistake one level up: focus kept as a position

`focusedIndex` in `useTreeFocusedRow.ts` is also a position into a list that moves. Two events arrive
as "the rows changed":

- a page change or a refetch replaces the documents, so the focused row is gone;
- an expand, a collapse or a search only moves rows, and the focused row is still there.

`flatRows` is a `computed` over `expandedPaths`, so the identity of `data` and `currentPage` is
what tells the two apart. A reset on every change removes the ring on each expand, and with the
preview drawer open `onFocusedDocChange(null, null)` blanks the drawer. So on a move the view
follows the row by id. It records the id of the focused row in an effect, so the read during render
is one render behind the change it reacts to.

> When state points into a list by position, ask two questions: did the list's content change, or
> did it only move? Only the first one invalidates the state.

## How to apply

- Write the comparator from what the component reads: an index, a key, a callback's captured
  argument, an id used for a lookup.
- A comment that says "only the fields that affect its render" is a warning sign: `rowIndex` mostly
  affects what the row does.
- A regression test needs a rerender. Mount with one index, rerender with another, and assert that
  the click reports the new one (`treeRow.client.test.tsx`). A fresh render cannot catch it.
- One more prop costs one rerender of the visible window (the visible rows plus an overscan of 20).
- Prefer an id to an index for anything the user can point at. Where an index has to stay (arrow
  keys, `scrollToIndex`, `matchingFieldIndices`), map it again from the id when the list changes.
