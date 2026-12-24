---
title: In a cmdk list the render order is the ranking, so a fixed group order discards the score
type: pitfall
covers:
  - src/renderer/features/commandPalette/commandPalette.controller.ts @7cb0d7bc1990
  - src/renderer/features/commandPalette/items/commandPalette.ranking.ts @1901158de560
  - src/renderer/features/commandPalette/commandPalette.view.tsx @52165d41ad4e
  - src/renderer/features/commandPalette/__tests__/commandPalette.controller.client.test.ts @9dad35b1f726
  - src/renderer/features/commandPalette/__tests__/commandPalette.view.client.test.tsx @e543e869f014
edges:
  - {type: uses, target: ../modules/logic.md}
  - {type: documented-in, target: ../guides/client-architecture.md}
last_verified: 2026-12-22
confidence: high
---

# In a cmdk list the render order is the ranking

cmdk is the library that draws the command palette's list. Read this page before you change the
order of the palette's rows or groups, or build another list with a default selection.

## The trap

The command palette scores each candidate, groups the results by kind and renders the groups.
cmdk selects the first enabled item in the DOM when the value it holds is not in the list, and
Enter runs that item. The code is in `cmdk/dist/index.mjs`. So a fixed group order in the view discards the
score: a weak match of the first group takes the default selection from an exact match in a later
one.

Nothing looks wrong in such code. The sorted list is sorted, and the tests of the scoring all pass,
because they cannot see the order the groups are printed in. Those tests are in
`commandPalette.helpers.client.test.ts`: `TYPE_WEIGHT`, title ×3, breadcrumb ×1.5, pin +5. Group
headings make the fixed order look like a design.

## The rule

If a widget takes its default action from DOM order, DOM order is a ranking decision and belongs in
the controller. Its `groupOrder` (`commandPalette.ranking.ts`) is a `computed` over the best member of each group,
and the constant `GROUP_ORDER` is only the tiebreak:

```ts
const groupOrder = computed<PaletteCategory[]>(() => {
  const groups = grouped.value
  const present = GROUP_ORDER.filter((type) => (groups[type]?.length ?? 0) > 0)
  return present.sort((a, b) => {
    const bestA = groups[a]?.[0]?.score ?? Number.NEGATIVE_INFINITY
    const bestB = groups[b]?.[0]?.score ?? Number.NEGATIVE_INFINITY
    if (bestA !== bestB) return bestB - bestA
    return GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b)
  })
})
```

A prefix browse (`@` with no term) scores nothing, so every group ties. The tiebreak then gives the fixed order.

## What to check in the next such list

- Who picks the default selection? If the widget picks by position, the render order is the
  ranking. Make it a value that the controller owns and a test can read.
- Test "the first row is the best match" with a weak match of one kind against a strong match of
  another. Both suites have one (`groups render by score, not by type` and
  `groups in the order the controller gives`).
- Keep the selection in the controller. A test can assert a selection the view owns only through a
  DOM, and a `memo()` view with a mocked controller agrees with itself.

## Two more rules about the order

- Equal scores order by row ID, in code-unit order (`compareIds` in the controller). Without it
  equal rows follow the source lists, whose order changes between opens.
- A selection can be empty on purpose. When the user's row leaves the list, the controller's
  `selectionLost` is true and nothing is selected. The view gives cmdk the value
  `command-palette:no-row` (`NO_ROW` in `useCmdkSelection.ts`), because cmdk selects its first row
  when its value is empty. Enter then runs nothing. See
  [palette-commands-and-keys](../flows/palette-commands-and-keys.md).

## Related

- [`bridge-seam-testing`](bridge-seam-testing.md): a seam that only its own test can gate.
- [`tests-that-cannot-fail`](tests-that-cannot-fail.md): tests scoped past a defect.
