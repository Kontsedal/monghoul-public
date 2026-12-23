---
title: A tab's React state dies when the tab moves to another panel, and only controller state survives
type: pitfall
covers:
  - src/renderer/workspace/tabCollection.ts @6e01e3e84d8f
  - src/renderer/hooks/useTransitionEffect.ts @d0124d4607d1
  - src/renderer/results/documentSelection.ts @4a0f4794ff81
  - src/renderer/results/hooks/useDocumentSelection.ts @625a82f9ba63
  - src/renderer/workspace/tabPanel/tabPanel.view.tsx @945b4b638f7c
edges:
  - {type: related, target: headless-tree-blind-spots.md}
  - {type: documented-in, target: ../guides/client-architecture.md}
  - {type: tested-by, target: ../../src/renderer/results/hooks/__tests__/useDocumentSelection.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# A tab's React state dies when the tab moves to another panel, and only controller state survives

A panel renders its own tabs (`tabPanel.view.tsx` maps the panel's `stableContentTabs`),
and every panel is its own component in the layout tree. So a move to another panel unmounts the
tab's content in the source panel and mounts a new copy in the target. A move is a drag, "Move to
panel", or Split Right or Split Down. React cannot move a mounted subtree, so no React state in it
survives. Read this page before you put state or a reset effect in a tab's view.

The controller does. `tabCollection.ts` sources the collection off every panel's `tabIds` and keys
it by tabId, so a move (the id stays, only its panel changes) makes the reconcile REUSE the member.
So the rule is:

> **Anything about a tab that must survive a move has to live in the tab's controller.** If it is
> a `useState` or a `useRef` in the tab's view, a move resets it.

## Where the selection lives

The result views' multi-select and Shift anchor are in the view's controller
(`results/documentSelection.ts`), which table and tree share. The gestures and the copy, delete and
diff commands stay in React, where they need `React.MouseEvent`, and the commands call the result
actions (`resultViewer.actions.ts`).

## A reset effect on a tab view fires on a transition, never on a mount

A mount is not only the first paint. It is also every arrival in a new panel. An effect written as
"clear the selection when the page or sort changes" also runs on mount, so after a move it clears
what the controller carried over. Use `hooks/useTransitionEffect.ts`, or a render-body transition
guarded by previous values, as `useTreeFocusedRow.ts` does with `isPageChange`.

`useTransitionEffect` compares dep values with the last run, and does not track "has mounted".
React 19's StrictMode double-invokes passive effects by disconnecting and reconnecting the tree, so
one instance runs its mount effect twice, and a `mountedRef` is already `true` for the second.
`<Activity>` reveals and Suspense retries reach the same path. "Has this component mounted before"
is not the same question as "have my deps changed", and only the second is safe to reset state on.

Keeping the mount run is a decision, not a default. A focus seed wants it, because a drawer that
goes blank on arrival is the opposite failure. A clear does not.

## Testing it

React state is invisible from a headless root (mechanism X in
`tests/clientIntegration/BRANCHES.md`), and a view test has no panels to move a tab between. Two
tests cover it:

- `useDocumentSelection.client.test.ts`, "a remount over the same controller state keeps the
  selection and the anchor": mount, select, unmount, mount a new hook over the same state.
- `tests/clientIntegration/writes.client.integration.test.ts`, "a moved tab keeps its controller":
  real writes against a real sidecar, asserting member identity and then the selection.

Render under `<StrictMode>` in any test that asserts an effect ran once. React Testing Library does
not by default, and the app does (`main.tsx`), so a green test says nothing about how many times
the effect fires in the product.

## How to apply

- Before putting state in a tab view's component, ask whether a user expects it to survive dragging
  the tab into the other half of a split. If so, it belongs in the controller. Then audit the
  effects that reset it.
- DOM-bound state often cannot survive. Monaco's undo history, cursor and folds go with the editor
  instance, because `@monaco-editor/react` disposes the model on unmount unless `keepCurrentModel`
  is set. The text survives, as it is persisted and mirrored in `deps.editorBuffer`. Scroll
  offsets are the same class. These are known limits. A fix means keeping the model and disposing
  it on tab close, which needs a disposal hook that keeps Monaco off the boot path.
- A per-tab store keyed by tabId (`deps.editorBuffer`) also survives a move. Prefer the
  controller: it is scoped to the tab's lifetime, while a module store needs someone to clear it.
