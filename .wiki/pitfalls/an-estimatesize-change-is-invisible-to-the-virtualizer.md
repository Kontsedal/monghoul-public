---
title: A changed estimateSize is invisible to the virtualizer until measure() is called
type: pitfall
covers:
  - src/renderer/results/views/tableView/tableView.view.tsx @e00dd6b96a56
  - src/renderer/results/views/tableView/tableView.helpers.ts @8ac60f721132
  - src/renderer/results/views/tableView/tableView.types.ts @d6bd3a136e72
edges:
  - {type: related, target: memo-comparator-must-list-invisible-props.md}
  - {type: documented-in, target: ../guides/client-architecture.md}
last_verified: 2026-12-22
confidence: high
---

# A changed estimateSize is invisible to the virtualizer until measure() is called

The result table draws only the rows in view, with TanStack Virtual. Its `useVirtualizer({
estimateSize })` option is not a reactive input. TanStack recomputes its measurements through one
memo whose dependencies are `[getMeasurementOptions(), itemSizeCacheVersion]`: count, padding,
scroll margin, `getItemKey`, `enabled`, lanes, gap, and a version counter. **`estimateSize` is not
among them.** Passing a new closure every render changes nothing: the old numbers stand until
something bumps the version. `measure()` does that, and so does a new measured size of a row, but
this table measures no row. Read this page before you change what a row's height depends on.

So a virtualizer whose estimate depends on state outside `count` needs an explicit effect:

```ts
useEffect(() => {
  virtualizer.measure();
}, [expandedHeights, isSmall, viewportHeight, virtualizer]);
```

This effect is in `tableView.view.tsx`. The effect body never names its first three dependencies,
because they are read inside `estimateSize`. So the `useExhaustiveDependencies` rule that flags them
is suppressed with the reason written out, as `AGENTS.md` asks of every `// biome-ignore` ("Rules
that a gate enforces").

## How it hides

Expanding a row changes `count`, which recomputes everything. That is most of the interaction with
this table, so the estimate looks reactive and is not: the bug only appears on a change that leaves
the row count alone. The table has such changes:

- The density toggle. `isSmall` swaps every row between 26px and 24px and swaps the expanded
  panel's rows between 28px and 24px, without adding or removing a row.
- The grid's own height, which the estimate clamps against. Resizing a split panel
  re-renders nothing in the view, so the view observes the height and feeds it to `measure()`.

## The related trap: only expanded rows are hard to estimate

`estimateExpandedHeight` (`tableView.helpers.ts`) is the estimate for the inline panel an expanded
cell opens. Its rules:

- **Count the rows the renderer will draw, not the nodes in the value.** `TreeNode` default-expands
  `level <= 1`, stops after `TREE_NODE_INITIAL_LIMIT` children and adds a "Show N more" row when it
  does. `countTreeRows` mirrors exactly that, which also makes a 100k-element array cheap to
  answer.
- **Use the row height the thing is drawn at.** The comfortable 28px in a compact panel makes it
  up to 17% too tall.
- **Clamp against the container, not a constant.** A fixed cap covers the whole grid in a short
  split panel, including the row the panel belongs to. It also forces an inner scrollbar in a tall
  window that has room for the document.

The panel is a fixed box with its own scrollbar, so the estimate is still an estimate. A long string
value that wraps costs more than the one row it is charged. That is deliberate. The table does not
observe the panel's real content and resize the row to it. A row that changes height while you
expand a node inside it moves every row below it.
