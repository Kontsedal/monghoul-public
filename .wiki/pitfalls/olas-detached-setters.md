---
title: An olas setter can be passed as a value, but the useField() result must stay out of a memo dep array
type: pitfall
covers:
  - src/renderer/features/modals/atlas/atlasApiKeysModal/atlasApiKeysModal.bridge.ts @299a0329ec20
  - src/renderer/features/modals/system/connectionModal/mongodb/connectionModal.bridge.ts @4d934b8fb8c0
  - src/renderer/features/sidebar/sidebar.bridge.tsx @5e69635df424
  - src/renderer/features/clusterMonitor/clusterMonitor.bridge.ts @e49a2c628262
edges:
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: ../decisions/why-olas.md}
last_verified: 2026-12-22
confidence: high
---

# Olas setters bind, but the `useField()` result is not stable

Olas is the renderer's state library, and a bridge connects its controllers to React views. Read
this page before you pass a setter to a view or write a bridge's `useMemo`. `@kontsedal/olas-core`
binds `signal.set`, `signal.update` and `Field.set`, so passing one as a value is safe:

```ts
setName: api.name.set            // fine
onChange={api.name.set}          // fine
```

`signal.set` and `signal.update` are arrow functions bound to the signal (`signals/runtime.ts` in
olas-core 1.1.0), and `Field.set` is one too (`forms/field.ts`). The other actions of a field, such
as `reset`, `markTouched` and `revalidate`, are ordinary methods. Wrap them, `() => field.reset()`,
or take them from the `useField()` result, which wraps them for you. Some bridges also wrap setters
by convention, as the header of the MongoDB `connectionModal.bridge.ts` says.

## The trap: `useField()` answers a new object each render

The `useField()` result's identity is not stable, so it must not go into a `useMemo` dependency
array. `api` is stable for the controller's lifetime.

`olas-react` 1.0.1 builds a new `{ ...snap, ...actions }` object on each `useField()` render. So a
bridge that memoises reads setters off `api`, and its dep array lists `api` and each field's
`.value`, not the `useField()` result object. `atlasApiKeysModal.bridge.ts` is the reference shape.

## Why a detached method hides

A detached method that depends on `this` throws `Cannot read properties of undefined` in a change
handler, so the value silently does not update. Nothing in the stack reports it:

| Layer | Why it is blind |
|---|---|
| Types | `(value: string) => void` matches a detached method |
| Controller tests | they call `c.name.reset()` on the object, which works |
| Lint | "called, not passed" is not expressible in Biome |
| React | the throw happens inside a change handler |

The symptom sits far from the cause (a document-count input keeps its default), and a modal that no
test drives end to end has a bridge that never runs. A guard test for such a library gap should
state the condition under which it can be deleted.

## Related

- Reading a signal or computed of `deps` in a plain function body also typechecks and is wrong: it
  goes stale instead of throwing. A read that the view must follow belongs in a `computed`. See
  [modules/logic](../modules/logic.md).
