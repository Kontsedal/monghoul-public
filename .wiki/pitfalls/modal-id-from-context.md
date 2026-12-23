---
title: A modal closes itself with the id from useModalSettings(), not with a hardcoded string
type: pitfall
covers:
  - src/renderer/workspace/modals/modalSystem.tsx @c4c765337c1b
  - src/renderer/workspace/modals/modalChild.ts @96989c081ec9
edges:
  - {type: documented-in, target: ../guides/modal-conventions-tasks.md}
last_verified: 2026-12-22
confidence: high
---

# A modal closes itself with the `id` from `useModalSettings()`, not with a hardcoded string

Read this page before you write a modal's close or Cancel. Inside a modal component, the modal's own
`id` comes from `useModalSettings()`, and not from a literal that matches the registry key. A modal
controller gets the same id as its `modalId` prop, which `modalChild.ts` fills from the stack entry,
and closes with `ctx.deps.modals.close(modalId)`.

## Right

```tsx
const { closeModal } = useModals();
const { id } = useModalSettings();
// ...
closeModal(id);
```

## Wrong

```tsx
const { closeModal } = useModals();
// ...
closeModal('import-database');  // ← hardcoded id
```

## Why hardcoding breaks

`openModal('import-database', props)` opens a modal from the registry and uses the registry key as
its `id`. `openModal({ id, content })` opens an element directly, and the caller chooses the id. In
both cases, a string in the component couples it to the call site and breaks if the key or the
caller's id changes.

Symptoms:
- Auto-close on operation completion (the long-task pattern's `onClose: () => ctx.deps.modals.close(modalId)`) closes the wrong modal if the id was hardcoded.
- A Cancel button that does nothing, because no entry of the stack has that id.

`closeModal(id)` removes every entry with that id. So two entries that share an id close together,
whichever way the id was read.

## How to apply

- In a modal with no controller, destructure `id` from `useModalSettings()` at the top of the
  component. In a controller, use the `modalId` prop.
- Pass that `id` to `closeModal()` everywhere, also inside `useEffect` cleanup, `setTimeout`
  callbacks and event handlers.
- [modal-conventions-tasks](../guides/modal-conventions-tasks.md), section "Modal IDs", has the
  canonical example. Its long-task pattern shows `modalId` inside `longTask`'s `onClose`.

## Related

- [modal-conventions-tasks](../guides/modal-conventions-tasks.md), sections "Progress Tracking" and
  "Cancellation": the long-task pattern relies on the same id.
