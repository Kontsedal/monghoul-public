---
title: Two independent states on one element must not be spelled with the same CSS property
type: pitfall
covers:
  - src/renderer/results/views/treeView/treeView.view.tsx @54f1ea401b9f
  - src/renderer/results/views/tableView/tableView.css @232e73d37bef
  - src/renderer/results/views/treeView/treeView.styles.ts @9812a7393a82
edges:
  - {type: related, target: a-container-query-measures-one-element-and-the-children-obey-another.md}
  - {type: related, target: two-font-size-scales-that-agree-only-at-the-default-theme.md}
  - {type: related, target: memo-comparator-must-list-invisible-props.md}
last_verified: 2026-12-22
confidence: high
---

# Two independent states on one element must not be spelled with the same CSS property

Read this page before you style a second state, such as a match or an error, on an element that
already shows one. A row in the tree view can be focused and can be a search match, independently.
Do not draw both with `box-shadow` on the same `div`:

```css
.tree-row--focused      { box-shadow: inset 0 0 0 1px …primary 50%…; }
.tree-row--match        { box-shadow: inset 2px 0 0 var(--color-primary); }
.tree-row--current-match{ box-shadow: inset 2px 0 0 var(--color-primary); }
```

`box-shadow` does not add up across rules: the winner replaces the loser. All three selectors are
one class, so specificity ties and **source order decides**. The match rules are later, so a focused
row that is also a match shows no focus ring at all. That pair is common: while you step through
matches with the keyboard, the current match is the row you focused.

So the two states use two properties: the ring is an `outline: 1px solid …; outline-offset: -1px`,
the match bar is a `box-shadow`, and they compose. `outline-offset` keeps the ring inside the row.

The table view has the same two decorations on one element: `.tv-cell--focused` and
`.tv-cell--match` both set `box-shadow` on the cell. The compound selector below decides what the
pair looks like.

## A compound selector, when the combination is its own state

A cell that is focused and holds a match is the match the find bar is on. That is a state of its own
and should not look like either of its parts. So `.tv-cell--match.tv-cell--focused` sets
`box-shadow` a third time. It wins on specificity (0,2,0 against 0,1,0) and not on source order, so
moving a rule cannot break it. `.tree-row--current-match` likewise takes a full `--color-highlight`
ring, and not the primary left bar of `--match`.

The test for which answer applies: if the two states are independent facts and a reader needs both,
give them two properties. If the combination means something on its own, give it one rule that
outranks both.

## The second half: a row with no background keeps what was painted under it

A transparent row has no surface of its own to repaint, so the left edge of the focus ring can stay
on screen after the focus moves on. One pass at 50% alpha over another reads as a solid tick beside
every row without `--alt`. So `.tree-row` has `background-color: var(--color-background)`, the
colour that shows through anyway.

This cause is inferred from a screenshot and not watched in a debugger. It is wrong if the marks
survive on rows that all have a background.
