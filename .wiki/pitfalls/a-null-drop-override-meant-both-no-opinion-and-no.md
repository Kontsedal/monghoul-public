---
title: A null drop-zone override cannot mean both "no opinion" and "no"
type: pitfall
covers:
  - src/renderer/components/tree/index.tsx @5e62aeec4d92
  - src/renderer/components/tree/useTreeDrag.ts @03a1b6365a5b
  - src/renderer/components/dndShared/index.tsx @dd5828fc1b1c
  - src/renderer/features/sidebar/sidebar.dragDrop.ts @03c69015ec4d
  - src/renderer/features/sidebar/utils/treeIdHelpers.ts @1b18cf22bdd1
edges:
  - {type: uses, target: ../modules/renderer-shared-components.md}
  - {type: related, target: wrapped-dnd-listeners-swallow-container-events.md}
  - {type: documented-in, target: ../guides/client-architecture.md}
  - {type: tested-by, target: ../../src/renderer/components/tree/__tests__/treeDragAndDrop.client.test.tsx}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/__tests__/sidebar.controller.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# A null drop-zone override cannot mean both "no opinion" and "no"

The connection tree asks an `overrideDropZone` hook where a dragged row may land. The hook has three
answers: force a zone, use the default, or refuse. Read this page before you change what the tree
shows during a drag.

The trap: `null` means "no opinion, use the default geometry", and the default is to reorder. It
splits the row into before, on and after by pointer position. A hook that returns `null` to refuse a
drop gets a reorder caret for it.

## Symptom

A dragged collection lights up folders, draws an insertion caret between unrelated rows, opens
*"Drop here for root level"* at the bottom of the tree, or highlights its own database. Every one of
those drops does nothing.

A collection is dragged for one reason: to copy it to another connection or another database. A
database is dragged to copy it to another connection. So most rows are not destinations at all.

## How the code says no

`DropVerdict = DropZone | 'none' | null` (`utils/treeDrop.ts`). `'none'` clears both affordances, is
recorded in `lastZoneRef` so the drop is a no-op, and is what `showRootDrop` asks about
`TREE_ROOT_DROP_ID` once per drag. A check of "the row is not already at the root level" is not
enough there, because a collection or a database has no root level to move to.

The two halves of the gesture read ONE predicate, `copyDestination(activeId, overId)` in
`sidebar.dragDrop.ts`. It is `resolveDragCopyDestination` from `treeIdHelpers.ts`, which decodes the
source as well as the target, plus `isCopyTarget`, which refuses a connection that is not MongoDB.
So a row that lights up is a row that takes the drop. Do not write the two checks separately: a
highlight check that does not look at the source lights up the collection's own database.

## The general shape

**A nullable "override" hook is a two-valued answer to a three-valued question whenever the
fall-through has a visible default.** Deferring and refusing are different. When the default shows
something, `null` promises something. When the highlight and the action are computed by separate
expressions, the highlight becomes the looser one, and nobody notices until a drop does nothing.
