---
title: A pointer-transparent overlay sends every click to what it covers
type: pitfall
covers:
  - src/renderer/results/views/treeView/treeStickyOverlay.tsx @3e835daabbc6
  - src/renderer/results/views/treeView/treeView.view.tsx @54f1ea401b9f
edges:
  - {type: related, target: memo-comparator-must-list-invisible-props.md}
  - {type: tested-by, target: ../../src/renderer/results/views/treeView/__tests__/treeStickyOverlay.client.test.tsx}
last_verified: 2026-12-22
confidence: high
---

# A pointer-transparent overlay sends every click to what it covers

`pointer-events: none` is right for something decorative: a scroll shadow, a gradient mask, a drag
ghost. It is wrong when the overlay displays something a user would aim at, because the click goes
to whatever is behind. What is behind is not what is on screen. Read this page before you draw
a layer over a list.

The tree view's sticky headers are such an overlay. It pins up to `MAX_STICKY_LEVELS` = 5 rows over
the top of the viewport. Those rows are ancestors that have scrolled out of view, and the rows
physically underneath are the first visible rows. A transparent overlay would let a click focus,
and even toggle, a row the user cannot see under a header.

## How to apply

- Ask what the overlay shows, not what it is made of. Decorative: `pointer-events: none`. A row,
  a label or a value: it owns its clicks. Each pinned row is a `<button>` that calls
  `handleStickyHeaderClick` in `treeView.view.tsx`.
- The sensible action is usually what the duplicated element does. A click on the real, open row
  collapses it, so the pinned copy collapses it too. It also calls `scrollToIndex`, so the result
  is visible, and focuses the container, because the button unmounts.
- Keep the transparency on the wrapper. The container spans the full width with
  `pointer-events: none`, so the gaps between pinned rows pass clicks to the list, and each row
  enables clicks for itself. An opaque wrapper makes a dead zone.
- A visual duplicate belongs in `aria-hidden`, or a screen reader meets the ancestor twice. Anything
  interactive inside it must then not be a tab stop: the button has `tabIndex={-1}`, and its
  keyboard equivalent is ArrowLeft on the row itself.
