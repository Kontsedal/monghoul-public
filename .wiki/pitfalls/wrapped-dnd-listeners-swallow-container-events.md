---
title: The connection tree's drag wrapper hides every row's pointerdown from the tree container
type: pitfall
covers:
  - src/renderer/components/tree/treeItem.tsx @dd06efa1c39c
  - src/renderer/components/tree/index.tsx @5e62aeec4d92
  - src/renderer/components/tree/useTreeCursor.ts @18a97fb64c09
  - src/renderer/components/tree/useTreeDrag.ts @03a1b6365a5b
edges:
  - {type: related, target: headless-tree-blind-spots.md}
  - {type: related, target: a-null-drop-override-meant-both-no-opinion-and-no.md}
  - {type: related, target: keyboard-drag-needs-its-own-geometry.md}
  - {type: documented-in, target: ../guides/client-architecture.md}
  - {type: tested-by, target: ../../src/renderer/components/tree/__tests__/treeKeyboard.client.test.tsx}
last_verified: 2026-12-22
confidence: high
---

# The connection tree's drag wrapper hides every row's `pointerdown` from the tree container

The connection tree uses dnd-kit for drag and drop. Read this page before you add an event handler
to the tree's container or a sensor to its drag. The trap: a bubble-phase `pointerdown` handler on
the container never runs for a row.

`SortableRootItem` (`treeItem.tsx`) spreads dnd-kit's `listeners` onto the wrapper it puts around a
root row, and wraps each one so it calls `e.stopPropagation()` first. A connection nested in a
folder is a sortable inside a sortable, and without that call one pointerdown starts both drags.

The part that is not obvious from reading it: **that wrapper contains the root row's entire
subtree.** `renderNodes` puts the whole `TreeItemComponent` inside it, so every database, every
collection, every index row in the sidebar renders under a wrapper whose `onPointerDown` stops
propagation. React's `stopPropagation` halts its own synthetic traversal, so a bubble-phase handler
on the `Tree` container, an ANCESTOR of the wrapper, never runs for a pointerdown on any row.

The container has such a handler, and its job is to tell a click apart from a Tab. It listens on the
DOCUMENT in the capture phase, which no `stopPropagation` further down can reach:

```tsx
// components/tree/useTreeCursor.ts, shortened: the last input the user gave, read on focus
const tabArrivalRef = useRef(false);
document.addEventListener('keydown', (e) => { tabArrivalRef.current = e.key === 'Tab'; }, true);
document.addEventListener('pointerdown', () => { tabArrivalRef.current = false; }, true);
```

That flag is what stops `handleFocus` from seeding the keyboard cursor when the focus was not a Tab.
Clicking a row focuses the container, because rows are deliberately not focusable
(`aria-activedescendant`, not roving tabindex), so without the flag every click into the tree looks
exactly like a Tab.

A pointer flag, "no `pointerdown` happened, so the user tabbed in", was rejected. Focus also reaches
the container with no pointer when the window is activated again, when a menu closes and when a
modal restores focus on Escape. The question the code has is whether the last input was a Tab, and
that covers the click case too.

## The symptom of a lost guard

A click or double click on one collection scrolls to another and opens it:

1. `pointerdown` dies at the sortable wrapper, so the guard does not see a pointer.
2. `mousedown` focuses the container. `handleFocus` takes it for a keyboard arrival and seeds the
   cursor on `activeItemId`, the collection of the active query tab.
3. `scrollIntoViewIfNeeded` (`components/tree/useTreeCursor.ts`) scrolls to that row on the next frame, before
   `mouseup`.
4. The list has moved under the pointer, so `mouseup` lands on another row. The first `click`
   dispatches on the common ancestor, and the second click opens the row that slid under it.

It is intermittent: the tree must not already hold focus, the active collection must be off screen
(`block: 'nearest'` does nothing otherwise), and the user must double-click.

## Test a row, not the container

A test that fires `pointerDown` on the container itself, with no `sortableIds`, passes with a
broken guard. The case "does not seed a cursor when the click landed on a row inside a sortable root" in
`treeKeyboard.client.test.tsx` fires on a nested row inside a
sortable root with DnD on, and asserts both no cursor seed and no `scrollIntoView`. A test that
fires at the container proves nothing about an event at a row, because the wrappers are between
them.

## How to apply

- **Arm any container-level guard in the capture phase** when the container owns a widget whose rows
  are wrapped by a library. Capture runs before every descendant's bubble handler, so a
  `stopPropagation` further down cannot reach it. Arm it on the DOCUMENT if the event you need can
  land outside the container at all. The Tab keypress that moves focus INTO the tree is dispatched on
  whatever held focus before it, so no handler on the tree can see it.
- **Prefer the positive test.** "No pointerdown happened" and "a keyboard arrival happened" are
  different questions. A guard written as the absence of one input also fires for every input nobody
  thought of.
- **Treat a blanket wrap over a library's `listeners` as a hazard, not a detail.** It stops the
  events the library named, but the set is decided by which sensors the `DndContext` registers: this
  tree uses `PointerSensor` alone (`sortSensors` in `components/tree/useTreeDrag.ts`), so `listeners` is
  `{onPointerDown}`. Adding a `KeyboardSensor` would put `onKeyDown` in that object, and the same
  wrapper would silently swallow the container's `onKeyDown`. That is the tree's whole keyboard
  interface. The tab strip has the opposite case: it forwards `listeners['onPointerDown']` by hand,
  so its `KeyboardSensor` needs `onKeyDown` forwarded by hand too. See
  [keyboard-drag-needs-its-own-geometry](keyboard-drag-needs-its-own-geometry.md).
- **A scroll that fires during a click sequence is a wrong-target bug, not a cosmetic one.** `click`
  is dispatched on the common ancestor of its `mousedown` and `mouseup` targets, and `dblclick`
  follows the second click. So anything that moves rows between the two turns a click on A into an
  open of B. If a widget must scroll itself, it has to be certain the pointer is not mid-gesture.
