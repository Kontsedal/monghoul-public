---
title: A keyboard drag has no pointer and no lifted-out slot, so it needs its own geometry
type: pitfall
covers:
  - src/renderer/components/tabs/dragContract.ts @0874c8753592
  - src/renderer/components/tabs/sortableTab.tsx @e6012e346fa6
  - src/renderer/contexts/tabDragContext.tsx @88c1012a91d1
edges:
  - {type: related, target: wrapped-dnd-listeners-swallow-container-events.md}
  - {type: related, target: ../decisions/tab-strip-signal-channels.md}
  - {type: documented-in, target: ../guides/client-architecture.md}
  - {type: tested-by, target: ../../src/renderer/components/tabs/__tests__/tabsKeyboardDrag.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/contexts/__tests__/tabDragContext.client.test.tsx}
last_verified: 2026-12-22
confidence: high
---

# A keyboard drag has no pointer and no lifted-out slot, so it needs its own geometry

The tab strip lets a user move a tab with the keyboard: Space lifts it, the arrows move it, and
Space, Enter or Tab drops it. Escape puts it back. The drag library is dnd-kit. Read this page
before you change the strip's drag code or its sensors.

`SortableTab` forwards `listeners['onPointerDown']` by hand instead of spreading `listeners`, and
`onKeyDown` is the `KeyboardSensor`'s only activator. So registering the sensor does nothing until
that listener is attached too. The rules below then have to hold, and each one fails as a silent
wrong answer and not as an error.

## 1. Space starts and Enter must not

`defaultKeyboardCodes` starts a drag on Space AND Enter. A tab is a `role="tab"` button whose
primary action is exactly those two keys, so taking both leaves a strip where no key opens a tab.
`TAB_DRAG_KEYBOARD_CODES` starts a drag on Space only and leaves Enter to the button. The workspace's
drag context and the strip's own (`src/renderer/components/tabs/index.tsx`, for stories and tests)
both use it.

The activator calls `preventDefault` when it fires. That is also what stops the button's native
Space-to-click from running under the drag. It cannot be used to find out AFTERWARDS whether
dnd-kit took the event, because a React synthetic event reads `defaultPrevented` at construction.
Ask about the key first instead.

dnd-kit reads `KeyboardEvent.code`, not `key`. A test that fires `{ key: ' ' }` and no `code` walks
past the branch under test and passes.

## 2. `pointerWithin` answers `[]` for every position of a keyboard drag

`customCollisionDetection` prefers a panel's drop band, and asks `pointerWithin` whether the drag is
also on a tab inside it. With no pointer there is nothing to be within. Without a second answer,
every step of a keyboard drag resolves to the band, `handleDragEnd` finds no tab with that id, and
the tab goes back to where it started.

`closestCenter` asks the same question of the dragged RECTANGLE, which a keyboard drag does have and
does move. So a keyboard drag uses it, with the panel bands filtered out of the call. A band is the
size of a whole panel, so its centre can be nearer the dragged tab than the next tab's centre is.

## 3. The origin slot collapses and the preview does not, so the collision reads one tab ahead

The strip takes the dragged tab OUT of the flow (`w-0`) so the tabs close up behind it, and a caret
shows where it will land. `DragOverlay` sizes its preview from the dragged node's rect measured at
drag start, so the preview stays full width while the slot under it collapses. dnd-kit resolves
every collision from the PREVIEW, so the preview's centre sits over the NEXT tab from the first
frame.

A pointer drag does not notice, because `pointerWithin` answers about the cursor. A keyboard drag
has only the rectangle, so with a collapsed slot this goes wrong:

- pressing Space and Space again, with no arrow between them, moves the tab one place;
- the caret and the drop disagree by a seam.

So the slot stays in place for a keyboard lift. `SortableTab` reads `useDndContext().activatorEvent`
and renders a `lifted` state when the activator is a `KeyboardEvent`: the row keeps its width and
dims. The preview and the slot are then the same box, and every step lands where the caret says. It
also shows the user which tab is held, because no cursor carries it.

## How to measure it

A rendered test cannot. happy-dom computes no layout, so every rect dnd-kit reads there is zero,
and a test driving Space and the arrows passes whether or not the tab moves. Drive the real
renderer in a real browser over CDP, such as against `Workspace/Crowded Tab Strip`. Dispatch
`Input.dispatchKeyEvent` with a real `code`, and compare the strip's order and every tab's
x-position before and after. The expected results:

```
Space, Space               -> unchanged
Space, ArrowRight, Space   -> one place right, caret at the landing seam
Space, ArrowRight, Escape  -> unchanged
```

## How to apply

- **Wiring a keyboard sensor is a change to the DRAG, not to the semantics.** Anything the drag
  derives from a pointer position needs a second answer. Anything it derives from a lifted-out slot
  has to hold with the slot still in place.
- **Check that the broken case fails for the reason you expect.** A missing activator and a wrong
  collision both read as "no reorder".
- **A gesture with no visible pointer needs its announcements checked.** dnd-kit's defaults read out
  the DOM id: "Draggable item tab-34 was moved over droppable area tab-35". A person who uses a
  screen reader cannot tell which tab that is. `tabDragAnnouncements` resolves each id to the tab's
  title. The same rule applies to `aria-describedby`, which dnd-kit points at instructions promising
  that the space bar works, so the reference must be true.
