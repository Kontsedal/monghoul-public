---
title: Why olas holds the renderer state
type: decision
covers:
  - src/renderer/features/
  - src/renderer/root.ts @34b3c676eb1c
  - src/renderer/app.controller.ts @e9dbc6ffdcb5
  - src/renderer/platform/deps.ts @64be1c65d63b
  - src/renderer/data/queries/defaults.ts @3597c0e88c6b
edges:
  - {type: related, target: ../modules/logic.md}
  - {type: related, target: controller-view-pattern.md}
  - {type: documented-in, target: ../guides/client-architecture.md}
last_verified: 2026-12-22
confidence: high
---

# Why olas holds the renderer state

The renderer's state layer is olas (`@kontsedal/olas-core` and `@kontsedal/olas-react`): one
reactive controller tree a document. [modules/logic](../modules/logic.md) describes the layer and
its rules, and [client-architecture](../guides/client-architecture.md) says how to write a
controller. This page says why, and what was rejected. Read it before you propose another state
library or a cache of your own.

## The decision

`createAppRoot()` or `createDetachedRoot()` (`root.ts`) builds the controller tree, and the tree
lives apart from React. A component only reads it, with `useRoot`, `useValue` and `useQuery`. A
controller's lifetime is explicit, through `ctx.child`, `ctx.attach` or `ctx.collection`, and
disposal is a decision and not a side effect of a render.

The alternative is a controller that is a React hook over a query cache such as react-query. Its
lifetime is its component's lifetime, so an unmount destroys the state.

## What it buys

- **State survives an unmount.** A tab switch or a move to another panel keeps the scroll position,
  the expansion, the focused cell and the result.
- **A controller is testable without module mocks.** It cannot call a React API, so toasts, modals
  and the tRPC client arrive through `ctx.deps`. A test passes a typed fake, and a missing
  procedure is a compile error.
- **No stale closures.** A signal is read when it is needed. An effect with `[]` dependencies that
  closes over an old value cannot happen in a controller.

The cost is an adapter: a view reads plain values, so a `*.bridge.ts` unwraps the signals for it.

## The rules

### 1. A view receives plain values

The bridge unwraps the signals and hands the view one object, typed in a `*.types.ts`. The whole view
renders again on any change, which is accepted. Do not infer the type of the view's controller from
the hook that builds it, because the controller holds signals and the view does not.

A feature of one file has no view contract to keep. It gets a `<Name>.controller.ts` and an
`index.tsx` that reads the signals, and no bridge.

### 2. One cache entry owns a procedure

Each procedure the renderer reads is one olas query, and every reader and writer goes through it. A
second copy fails silently: a write refreshes one copy, and the other serves stale data. When you add
a write to a procedure, search for its readers again.

### 3. The root declares the query defaults one time

`QUERY_DEFAULTS` (`data/queries/defaults.ts`) reaches the root through `queryEngine`. Without it
each query takes the library's `staleTime: 0` and `retry: 0`, which shows as slowness and not as an
error. `refetchOnWindowFocus` is declared although it equals the library's default, so an upgrade
cannot change it. A query that differs says so in its own declaration.

## Declare a thing with its first consumer

Write a query, an emitter or a service interface in the change that adds its first reader. The call
site holds facts the declaration needs, such as a `retry: 0` or an event's payload, and a
declaration written ahead of it is a guess.

## A tab controller takes an identity

`ctx.collection` does not apply `propsOf` again for a key that did not change. So a tab controller
takes `{ tabId }` and reads its record from a query. A controller that takes the record as a prop
keeps the old title after a rename.

## What is not used

| Not used | Why |
|---|---|
| `olas-persist` | the sidecar stores the workspace in SQLite |
| `olas-mutation-queue` | the sidecar is local, so there is no offline write to replay |
| `olas-entities` | the app has no normalized entity graph |
| `olas-router` | the app has no router, and a detached window uses a hash route |
| `olas-realtime` | there is one tRPC subscription, and `serverPushController` holds it |
| `olas-cross-tab` | the last delivery wins, with no arbitration. The sidecar is the authority, so each window invalidates and reads again |
| `olas-devtools` | the integration suite reads the controllers' signals. Do not build product behaviour on `root.__debug` |

## Related

- [controller-view-pattern](controller-view-pattern.md): the split this layer serves
- [olas-strictmode-construction](../pitfalls/olas-strictmode-construction.md) and the other olas
  pitfalls on [the renderer map](../maps/renderer.md)
