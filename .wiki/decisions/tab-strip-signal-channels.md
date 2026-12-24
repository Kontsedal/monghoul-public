---
title: What each mark on a tab means, and why no two share a place
type: decision
covers:
  - src/renderer/components/tabs/index.tsx @d14c036b8caf
  - src/renderer/components/tabs/tabDragPreview.tsx @19c98ca08ec1
  - src/renderer/components/tabs/caretBoundary.ts @0c65edde5a7d
  - src/renderer/components/tabs/domIds.ts @6db6116328b0
  - src/renderer/components/tabs/splitZones.ts @970073db5424
  - src/renderer/components/tabs/tabSwitcher.tsx @4661240c2b6b
  - src/renderer/workspace/layout/workspaceLayout.view.tsx @cac7c4db7dc9
  - src/renderer/workspace/tabPanel/tabPanel.view.tsx @945b4b638f7c
  - src/renderer/contexts/tabDragContext.tsx @88c1012a91d1
edges:
  - {type: uses, target: ../modules/renderer-shared-components.md}
  - {type: uses, target: ../modules/renderer-hooks-and-contexts.md}
  - {type: documented-in, target: ../guides/ui-guide.md}
  - {type: related, target: ../pitfalls/biome-a11y-rules-and-their-blind-spots.md}
  - {type: tested-by, target: ../../src/renderer/components/tabs/__tests__/tabs.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/components/tabs/__tests__/tabsKeyboard.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/components/tabs/__tests__/caretBoundary.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/workspace/tabPanel/__tests__/tabPanelStrip.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/components/tabs/__tests__/splitZones.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/components/tabs/__tests__/tabSwitcher.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/contexts/__tests__/tabDragContext.client.test.tsx}
  - {type: tested-by, target: ../../src/sidecar/workspace/__tests__/workspaceSplitPlacement.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/workspace/__tests__/workspacePanelMoves.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---
# What each mark on a tab means, and why no two share a place

A tab shows which connection it uses, whether it is selected and whether its query runs. Read this
page before you add a mark, a colour or a drag effect to the tab strip.

## The rule

**Each fact has its own place on the tab, and no other fact is drawn there.**

| Fact | Channel | Colour |
|---|---|---|
| Connection identity | the tab's kind glyph | the connection's own colour |
| Selection | the tab's **bottom** 2px, plus `background-tertiary` | always `--color-primary` |
| Execution | the tab's **top** 2px, an indeterminate sweep | always `--color-primary` |
| Opened by an AI client | a robot glyph in the label | `foreground-tertiary` |
| The last save failed | a "Not saved" mark after the title | `--color-error` |
| Dirty / unsaved | *nothing* — the state does not exist | — |

## Why

No two facts share geometry:

- **A connection mark that also shows execution loses the colour** on the tab the user watches,
  when "is this pointed at production" matters most.
- **Selection in the connection's colour** would make one application state look different on every
  tab. It would also stretch a saturated hex chosen for a small mark across a surface that carries text.

Execution is on the top edge because the bottom belongs to selection, and because motion along the
tab's outline reads peripherally. The tab that needs the signal is the inactive one: the user runs a
query and switches away. A spinner in the icon slot was rejected, because that slot is the
connection mark's.

## Dirty state is deliberately absent

Query buffers autosave to the workspace. A dirty indicator would always be lit or always be dark, so
it would say nothing. Only a save that failed has a mark, "Not saved" with its reason.

The connection mark does not collide with the editor dirty-dot convention. That convention is
monochrome, per tab, in the trailing close slot. The connection mark is coloured, per connection
group, and leading.

## The connection mark is one mark

A tab's label, the drag preview (`tabDragPreview.tsx`) and a detached window's titlebar draw the
tab's kind glyph in the connection's colour, and in `--color-foreground-tertiary` when the
connection has no colour. The glyph and the colour reach the strip through the caller's `label` and
`color`. The connection's colour has one place in a tab, and no other state draws there.

`.connection-dot` in `main.css` is the single definition of the dot. The connection dropdown uses it
for its trigger and its option rows, and the AI activity trail uses it. The log viewer's detail
header draws its own square swatch.

It carries **no ring**. A 1px translucent spread around an 8px circle is too much of the mark's own
area to be soft, and reads as blur. A ring in the dot's own hue only feathers the edge into a
glow. A ring would help in one case: a colour that matches the surface behind it. That case is
reachable only through `colorPicker`'s custom-hex field. Its presets are all saturated enough to be
visible on every theme.

## Colour in the strip means exactly one thing

A type icon wears its connection's colour, or `--color-foreground-tertiary` when there is none.
`--color-primary` on a type icon would spend the strip's loudest colour on static metadata.

The MCP-origin marker is neutral too. `--color-info` was rejected: it is blue, and blue is one of
`colorPicker`'s connection presets. So on a tab whose connection has no colour a blue glyph sits
where a connection mark would. Where a tab came from is the same class of fact as what kind of tab
it is.

## Drag and drop looks as it does in the sidebar

The strip uses the vocabulary that `components/dndShared/index.tsx` defines for the sidebar: a flat
faithful preview (`tabDragPreview.tsx`, one component for both `DragOverlay`s), a 2px
`--color-primary` caret. It also uses a solid outline scoped to the content area. A tilted, shadowed card or
a dashed rectangle over the panel was rejected, because it would be a second drag language.

Rules about the caret:

- **It covers both kinds of drag**, and the tabs never slide (`noSlide` in
  `components/tabs/index.tsx`). The receiving strip of a cross-panel drag never
  slides, because the dragged tab is not one of its sortable items. So a strip that slid during its
  own reorders would make the two gestures look unalike. A caret and sliding neighbours also cannot
  coexist. The caret is a real element in the strip's flow, while the strategy shifts tabs with
  transforms that leave the flow where it was.
- **The two cases index differently**, which `caretBoundary` converts. A tab from another panel is
  not in the receiving strip, so its slot is already a boundary between the tabs on screen. A tab
  being reordered is still on screen, ghosted, so the `arrayMove` destination shifts by one when
  it moves rightward. `src/renderer/components/tabs/__tests__/caretBoundary.client.test.ts` checks that
  conversion against the real reorder for every index pair.
- **The origin slot collapses, and the caret is a zero-width flex item.** A tab the pointer drags goes to
  `w-0 overflow-hidden`, because once a caret says where the tab lands, a tab-shaped hole reads as a
  rendering fault. It is collapsed rather than unmounted, so `useSortable` keeps its node in the
  flow and collision detection finds no detached 0x0 rect at the origin. A tab the keyboard holds
  keeps its slot, dimmed, because with no cursor the preview would cover the next tab. The caret's 2px rule is
  painted by an absolutely positioned child, so marking a seam never moves the tabs on either side.
  The rule leans inward at the two ends (`CARET_OFFSET`, with the seams `start`, `middle` and
  `end`). Centred on the seam it covers the previous tab's `border-r`. But that offset puts a pixel
  outside the scroll content at the start, where `overflow-hidden` clips it to 1px. The caret carries
  `z-10`, because a tab row is `relative` and positioned siblings with `z-index: auto` paint in tree
  order, so the tab after the caret would paint over it. Both `DragOverlay`s run with
  `dropAnimation={null}`, because the animation's destination is the collapsed slot the tab left.
- **It suppresses the overlay's LABEL, not the overlay.** The highlight says which panel receives
  the tab and the caret says which slot. Both are worth having, and shown together. Only the sentence
  conflicts: "Move tab here" describes an append, which is what a drop on the panel body does and
  exactly what a drop on the strip does not.

## The caret and the write agree

An indicator that points where the tab will not land is worse than no indicator. So the insertion
index goes all the way down (repository, model, router, optimistic patch, context, controller), and
the caret is drawn from it. The repository clamps the index, because it describes a strip the client
measured before the drop, and another window can close tabs out of it in between.

## The strip is a `tablist`, and the keyboard is manual

The strip is the W3C APG tabs pattern. It has `role="tablist"` on the strip, and `role="tab"` + `aria-selected` + `aria-controls` on each
tab's button. The content wrappers in `tabPanel.view.tsx` have `role="tabpanel"` + `aria-labelledby` + `inert`.
There is one roving `tabIndex`, and Left/Right/Home/End/Delete/F2.

**Activation is manual, and that is a cost decision.** The APG offers two
variants: automatic selects as the arrows move, manual moves focus and waits for Enter or Space.
Automatic is the usual recommendation, and it is wrong here because selecting a tab is a
`tab.activate` write to the sidecar. One arrow sweep across twelve tabs would be twelve of them,
and twelve tab bodies mounted on the way past. Enter and Space are free to commit because the tab
is a real `<button>`. That is the platform's own activation, not a key handler.

These parts are not obvious from the pattern:

- **The roving index is derived, not stored.** `tabStopId` falls back selection → first focusable,
  with a live arrow walk overriding it only while focus is inside the strip. Storing it would put
  the strip out of the tab order entirely in the window between a close and the next activation,
  when `value` is `false`. A **disabled** tab is skipped everywhere, because a disabled `<button>`
  is not focusable and a stop parked on one is a strip `Tab` cannot reach.
- **`role` is written twice, and both are load-bearing.** `useSortable`'s `attributes` option is
  what dnd-kit itself reads. Setting the role there is what keeps `aria-pressed` off the element.
  `useDraggable` emits it while dragging only while the role is still its default `button`,
  and `tab` does not support it. The JSX attribute after the `{...attributes}` spread is what
  Biome sees. It resolves a role from parseable JSX only, so without that line
  `useAriaPropsSupportedByRole` reads the element as a plain button and fails on `aria-selected`.
  The option also corrects `aria-roledescription`, which defaults to `sortable` and **replaces**
  the announced role. Every tab would have read as "sortable".
- **The arrows and dnd-kit's `KeyboardSensor` share a keyboard through one guard.** React delegates
  at the app root and the sensor binds on the owner document. So the tab's own handler always runs
  first. It returns early while `isDragging`, which is available in BOTH drag paths because
  `useSortable` reads whichever `DndContext` is above it. The second guard is
  `e.target !== e.currentTarget`, for the rename `<input>` that renders inside the tab's button.
  Without it `Delete` closes the tab someone is renaming.
- **`Delete` moves focus BEFORE it closes.** The neighbour is still mounted at that moment and its
  node survives the close, so focus rides along. Closing first drops focus to `<body>`, and clearing
  a strip becomes one `Tab` back into it per tab. It steps *back* from the last tab rather than
  wrapping the way the arrows do.

**The two DOM ids live in `domIds.ts` because two files have to agree on them.** The tab writes
`aria-controls` and the panel writes `aria-labelledby`, from `components/tabs` and
`workspace/tabPanel/tabPanel.view.tsx` respectively. An `aria-controls` pointing at nothing throws
nothing, renders nothing and fails no test.

**`aria-describedby` stays in the spread, because its sentence is true.** dnd-kit points it at its
own instructions: press the space bar to pick up an item, move it with the arrow keys, drop it with
space. So keep keyboard reorder working: `sortableTab.tsx` calls the sensor's `onKeyDown` in
`handleKeyDown`, both paths create a `KeyboardSensor` with `TAB_DRAG_KEYBOARD_CODES`
(`dragContract.ts`). The multi-panel path's collision detection has a branch for a drag with no
pointer (`src/renderer/contexts/tabDragContext.tsx`), because `pointerWithin` answers `[]` for one.
Space picks a tab up, and Enter activates it.

**Tauri runs the window drag, and the tab bar only names the region.** The tab bar in
`tabPanel.view.tsx` carries `data-tauri-drag-region="deep"`, so a press anywhere in it drags the
window. Tauri's script leaves out each button, input and `role="tab"`. A tab's row and the padding
around the two strip buttons carry `data-tauri-drag-region="false"`. SimpleBar gives its scroll
node `tabindex="0"`, which the script reads as a control, so `components/tabs/index.tsx` puts `deep`
on that node too.

A React `onMouseDown` that calls `startDragging` was rejected. React passes the events of a portal
to its React parents, so a press on a row of the All tabs menu would drag the window and lose the
click. So put no React mouse handler on the bar.
`src/renderer/workspace/tabPanel/__tests__/tauriDragRegion.ts` is a port of Tauri's rule for tests.
Test a press on an element a pointer can reach, not on the tab bar element itself.

## The All tabs menu uses the strip's marks, and adds a name

The "…" button's menu (`tabSwitcher.tsx`) is the way to a tab the strip scrolled out
of view. So its row says what the tab says on the strip, in the same marks. These are the kind glyph
in the connection's colour, and the AI and Not saved marks. A running tab says "Running" in words. The row adds the connection's NAME. A row far
from the strip has no neighbours to compare colours with. Two connections can share a colour, and
a colour alone carries nothing for a reader who cannot see it. The tab on screen wears the menu
convention's `bg-selection` ground rather than an underline, because it is a menu row.

It is a search field driving a listbox through `aria-activedescendant`, not a `Menu`. The focus
stays in the field while the arrows move the highlight, so typing and choosing are one gesture.
The search appears at seven tabs. With fewer, the list takes the focus. The focus ring appears only after an arrow key. On open the
highlight sits on the tab on screen, which already has its ground, and a primary ring there would
mark nothing the user did.

## Dropping a tab on a panel's edge splits it

A split cannot be undone, so the rules say when a drop must not split.
`components/tabs/splitZones.ts` holds the arithmetic: 96px bands measured from the panel's CONTENT
area, a 150ms dwell, and minimum halves of 240px wide or 160px tall. They are out of the drag context
so the numbers can be tested as numbers rather than through mocked drag events.

The refusals:

- **A band arms only after a rest.** Crossing a panel on the way to another one must not leave a
  split behind. A longer dwell (250ms) reads as hesitation on an aimed gesture, and 150ms clears an
  ordinary traversal. The dwell makes a split deliberate, so the band does not also have to be hard
  to hit.
- **The band is capped at 30% of its axis, and sized per axis.** A fixed 96 stops working once it
  is that deep. Two of them meet inside anything under ~200px, and a panel with no middle has no
  way left to receive a tab *without* splitting. The cap always leaves 40% of the axis as plain
  drop territory. The cap is per axis because a wide short panel has room for deep left and right
  bands and none for deep top and bottom ones.
- **A band on the strip is not a band.** The panel's droppable is the content area, not the
  panel root, for this. With the tab strip inside the measured rect, the empty half of a tab bar
  sits in the top band. So resting the pointer where you would rest it to append would arm "split
  off the top" instead. The strip's own sortables win that collision anyway,
  and the highlight shown over a strip comes from the sortable's `containerId`, not this droppable.
- **A band that would not fit is not offered.** The layout engine's `minSize="10%"` can never refuse
  a 50/50 split, so it would refuse nothing. A 300px panel would happily become two 150px ones. The
  real floor is in pixels, and it is what a panel needs to be usable. The tab bar's ⋯ and + are
  ~30px each, plus a 70px traffic-light inset on macOS, plus a label that stops being a label under
  ~90px.
- **A panel is not split out from under its own last tab.** That gesture splits the panel, moves
  the tab into the new half, and has the server clean up the source it emptied. It ends
  exactly where it started, having looked like it did something.

**The preview is the same surface as the move highlight, half-size.** A split is still a drop
target; a second look would make two related outcomes seem unrelated. The shape is what says split,
because the region stops where the divider will be. The label names it: *Split Left*, *Split Right*,
*Split Up* or *Split Down*. The context menu has only the Right and Down of these. It is deliberately NOT gated on `isDraggedOver`, which is only true
for a tab arriving from ANOTHER panel: splitting your own panel is the case the feature exists for.

### Two things a split depends on

**`insertSplitInLayout` takes a `SplitPlacement`.** Split Right and Split Down add the new panel
after the source, and a left or top edge puts it before. The placement is threaded through
`workspaceModel`, the panel router, `splitAndMoveTabOptimistic` and the write, and defaults to
`after`. The optimistic patch and the server have to agree, or the layout jumps sideways when the
write lands. So the client test asserts child order, not membership.

**Every layout has a panel drop target.** `TabDragProvider` is mounted for one panel too, and `Tabs`
always runs with `useExternalDnd`, so one gesture has one implementation and a one-panel workspace
can split. `Tabs` keeps an internal `DndContext` for its stories and tests only.

### `onDragOver` fires on `[over?.id]`, and that is not "on move"

dnd-kit runs `onDragOver` from an effect keyed on the droppable id and `onDragMove` from one keyed
on the translation. So anything that depends on where the pointer is inside a droppable has to be on
`onDragMove`, and both run the same handler. That covers the split band and the caret:
`insertionIndexFor` compares the pointer against the hovered tab's midpoint.

A test that calls a mocked `onDragOver` by hand passes even when the live drag does not update.
Drag a tab in the running app to check.
