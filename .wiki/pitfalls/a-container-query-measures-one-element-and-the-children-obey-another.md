---
title: A container query measures one element while the children obey another
type: pitfall
covers:
  - src/renderer/features/clusterMonitor/clusterMonitor.view.tsx @49c5aeb30c6c
  - src/renderer/features/clusterMonitor/metrics/metricsGrid.tsx @4574b31a300c
edges:
  - {type: related, target: ../guides/story-catalog.md}
last_verified: 2026-12-22
confidence: high
---
# A container query measures one element while the children obey another

A CSS container query, such as `@min-[1500px]:grid-cols-5` in Tailwind, asks a question of the
nearest ancestor with `container-type`. It does **not** ask about the grid, and it does not ask
about whatever is capping the grid's width. When those are different elements, every threshold in
the query is a number about something else. Read this page before you place `@container` or a
`max-w-*` cap.

## An example

This layout of the cluster monitor is wrong. It puts `@container` on the `SimpleBar`, which is the
full workspace panel, and the content inside a centred `max-w-6xl` wrapper:

```tsx
<SimpleBar className="h-full @container">      {/* 1893px at a 2400px window */}
  <div className="p-4 max-w-6xl mx-auto">      {/* 1152px, so the grid is 1120px */}
```

Measured in a browser, with the metric band's own `clientWidth` beside the column count the query
gives:

| viewport | queried ancestor | grid width | columns | card width | label |
|---|---|---|---|---|---|
| 900 | 708 | 676 | 2 | 330 | whole |
| 1200 | 945 | 913 | 3 | 294 | whole |
| 1600 | 1261 | **1120** | 4 | 268 | whole |
| 2000 | 1577 | **1120** | 5 | **211** | `Phy…` |
| 2400 | 1893 | **1120** | 5 | **211** | `Phy…` |

The grid stops widening at 1120px and the queried ancestor does not. So from 2000px the query
answers "there is room for five" about an element the cards never get to use. The band then cuts its
labels at the window sizes with the most space.

## Why it is hard to see

- **A rendered test cannot.** happy-dom computes no layout, so `grid-cols-5` and `grid-cols-2` are
  indistinguishable strings on a `className`. Every client test passes on the wrong layout.
- **A screenshot at one width cannot.** At 1600px the layout is correct. The defect appears only
  above the cap, and a person with a wide monitor assumes it is meant to look like that and does not
  report it.
- **It fails in the unexpected direction.** Layout bugs are expected when space runs *out*. This one
  needs space to be *plentiful*.

## The rule

**The element that answers the container query must be the element that constrains the children.**
Put `@container` on the wrapper that carries the `max-w-*`, not on the scroller or panel outside
it. If a cap and a container are on different elements, one of them is wrong.

Two rules follow:

- **A threshold above the cap is unreachable by construction.** `max-w-6xl` is 1152px, so a
  five-column step at 1500px inside it can never apply correctly. Check that every breakpoint is
  *smaller* than the cap.
- **Derive breakpoints from one measured number, and keep one ladder.** A card needs about 300px to
  keep its longest label whole. Steps chosen by eye for each tier drift apart for cards of the same
  width. The metric cards have one ladder (700, 1100 and 1500) because they have one flow.

## What guards it

**The metric cards are not in a grid** (`metricsGrid.tsx`). Both tiers pack in one `columns-*` flow, four columns at
most, because a grid cannot fit a 2-row card beside a 10-row one. So grep for `columns-4`, not for
the `grid-cols-5` of the example. The rule is the same for both properties: a column count asked of
the wrong ancestor is wrong, and the steps come from the measured card width.

`clusterMonitor.view.client.test.tsx` carries a source assertion, the only kind that can see this.
It asserts that the scroller does not carry `@container` and that one element carries both the cap
and the container. It also asserts that the cap is at least 1500px, so the last column step is
reachable. Both cases fail when `@container` moves to the SimpleBar.
