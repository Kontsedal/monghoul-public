---
title: An explicit visibility visible shows through a hidden tab
type: pitfall
covers:
  - src/renderer/workspace/tabPanel/tabPanel.view.tsx @945b4b638f7c
  - src/renderer/features/databaseMap/canvas/mapCanvas.tsx @a32d5404cf7f
edges:
  - {type: related, target: ../modules/database-map.md}
last_verified: 2026-12-22
confidence: high
---
# An explicit `visibility: visible` shows through a hidden tab

Read this page before you put a new component or library inside a tab. **An inactive tab is hidden
with `visibility: hidden` and stays mounted** (`tabPanel.view.tsx`),
so its Monaco editor and its result grid keep their state. `visibility` is inherited, but a
descendant that sets `visibility: visible` itself is drawn anyway. The hidden tab sits under the
active one, so wherever the active tab has no background of its own, the leaked element shows.

React Flow writes `visibility: visible` inline on each node it has measured. A map tab behind a
query tab then draws every collection box over the query tab's empty result area. The story
`Database Map/Behind Another Tab` shows that state.

## The fix, and what not to do

- Give the element `visibility: inherit`. React Flow spreads a node's own `style` after its
  visibility, so `mapCanvas.tsx` sets `style: { visibility: 'inherit' }` on every node. No
  `!important` is needed, and Biome's `noImportantStyles` would flag one.
- Do not switch the tab panel to `display: none`. A hidden Monaco editor or virtualized grid then
  measures zero, and the tab re-lays out on every switch.
- A library that shows or hides its parts with inline `visibility` has the same risk. Search for
  it when a component from a new dependency goes inside a tab.
