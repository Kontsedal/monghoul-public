---
title: Controller/View pattern in the renderer
type: decision
covers:
  - src/renderer/useAppController.tsx @a7b00ade523d
  - src/renderer/app.view.tsx @eb8e795293b5
  - src/renderer/features/
edges:
  - {type: documented-in, target: ../guides/client-architecture.md}
  - {type: related, target: ../overview.md}
last_verified: 2026-12-22
confidence: high
---

# Controller/View pattern in the renderer

A renderer feature with state is split into a **controller** and a **view**. The controller is an olas `defineController` and the view is a `React.memo` component, side by side in `features/<feature>/`. The file name decides the layer, and the one-way rule holds by file kind: a logic file imports no React or view-layer module (`tests/rules/renderer/clientBoundaries.client.test.ts`).

## The shape

- `*.controller.ts` — an olas `defineController` that returns a typed api of signals and methods. Owns queries, writes, derived state, effects, bus listeners, child controllers. It runs outside React, so React-only services reach it through `ctx.deps`. A few controllers are React hooks in files named after them, such as `useTabPanelController.tsx`. They are view-layer files, because they call React hooks such as `useKeybindings` or `useModals`. [client-architecture](../guides/client-architecture.md) names each one.
- `*.bridge.ts` — a React hook beside the view. It unwraps the controller's signals into the plain-value type the view expects.
- `*.view.tsx` — `React.memo` functional component receiving the controller (or its destructured props). Owns JSX, presentation-only `useMemo`, DOM refs and short-lived state such as an open menu.
- `*.types.ts` — controller interface (the contract between halves). Optional for small controllers.
- `index.tsx` — thin glue file. It finds the controller in the tree rooted at `appController`, passes it through the bridge and renders the view. It does not construct the controller.

## Why

- **Views are testable as pure functions.** Mock the controller, render, assert.
- **Controllers are testable outside React.** `createTestController` with a plain fake for `ctx.deps`, assert state transitions.
- **`React.memo` works.** Views only re-render when the bridge output changes, and the bridges stabilize handlers/data with `useCallback`/`useMemo`. The App bridge returns a fresh object every render on purpose, so the `memo()` on `AppView` does not bail out.
- **Ownership is visible from directory structure.** A part under `src/renderer/features/sidebar/components/` belongs to the sidebar. Move a part to `src/renderer/primitives/` only when two features use it.

## Trade-offs

- Four files for a split feature: `.controller.ts`, `.bridge.ts`, `.view.tsx` and `index.tsx`.
- Mitigation: small UI parts such as Pagination, EditInputs and AddStageMenu, with only local state (dropdown open/close, input focus), are exempt. Wrap in `React.memo` and skip the split.
- In a hook controller, composing nested controllers means parent re-renders on child state changes. That is fine because views are memoized.

## Rules cheatsheet

| Layer | May use | May NOT use |
|---|---|---|
| Controller | `createQuery`, `createMutation`, `ctx.deps`, child controllers | React hooks, returning JSX |
| View | `useMemo`, `useRef`, `React.memo`, `useState` for state that dies with it, `useEffect` for DOM work | business state, `useReducer`, tRPC, contexts read directly, `data/mutations.ts`, `data/writes/` |
| Primitives | Props directly | Controllers (they have none) |

## Confirming sources

- [client-architecture](../guides/client-architecture.md): the full reference, with testing,
  accessibility and when to split.
- The canonical example: `src/renderer/app.controller.ts` is the root controller, `src/renderer/useAppController.tsx` is the App bridge, a React hook, and `src/renderer/app.view.tsx` is the view.
