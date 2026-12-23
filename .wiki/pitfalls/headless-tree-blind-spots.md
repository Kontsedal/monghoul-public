---
title: What a client integration test without React cannot see, and how to give it sight
type: pitfall
covers:
  - src/renderer/serviceBridge.tsx @edebea430b97
  - src/renderer/workspace/modals/modalStack.ts @048ac0484b83
  - src/renderer/workspace/modals/modalChild.ts @96989c081ec9
  - src/renderer/workspace/modals/controllerRegistry.ts @70c33a949f08
  - src/sidecar/workspace/workspaceState.ts @3f274c1b4626
  - tests/helpers/client/fakeDeps.ts @695954373d8d
  - tests/clientIntegration/arrange.ts @116415cf99ad
edges:
  - {type: uses, target: ../decisions/event-bus-atomic-events.md}
  - {type: related, target: bridge-seam-testing.md}
  - {type: documented-in, target: ../../tests/clientIntegration/BRANCHES.md}
last_verified: 2026-12-22
confidence: high
---

# What a client integration test without React cannot see

The client integration suite runs the app's whole controller tree with no React and no DOM
("headless"), against a real sidecar. That works because React constructs no controller. The trap:
some state is published by a React component, and without help the tests cannot reach the branches
that depend on it. Nothing fails; the branch is only never run. Read this page when a modal, a
hidden feature or an open drawer has no effect in such a test.

## 1. State a React provider publishes sits at its default

These pieces of UI state reach the tree through module signals that a component writes
(`serviceBridge.tsx` plus `ModalProvider`). No React, no publish, so every branch on the non-default
side is unreachable:

| State | Publisher | Headless default |
|---|---|---|
| open modal (stack top) | `ModalProvider` → `publishTopModal` | none open |
| feature visibility (debloater) | `serviceBridge.tsx` | everything visible; `setVisible` drops |
| open drawers | `serviceBridge.tsx` | all closed; `open`, `close` and `toggle` drop |
| keybinding overrides | `serviceBridge.tsx` | none; the four writes drop |
| current theme / list / loading | `serviceBridge.tsx` | none; the three writes drop |

The fix is not to publish from the test's edges but to **model the provider**, at the `ctx.deps`
seam. `tests/helpers/client/fakeDeps.ts` does this for modals: `openRegistry` pushes onto a stack,
`close` filters that id out, `closeAll` empties, and each republishes the top exactly as the
provider's layout effect does. Without that model, the modal controllers and their branches are
unreachable.

The others are **mixed** services: the value is published, and the commands are registered at mount.
So without React nothing publishes, and every command drops with a warning.
`tests/helpers/client/publishedServices.ts` (`installPublishedServices()`) supplies the command
halves and leaves the reads alone, because the services' own accessors over the published signals
are already correct. A controller's write then travels the app's own path:
`setFeatureVisible('resultHeader.export', false)` drops the export-dropdown *member* in another
subtree. It is opt-in: install in `beforeAll` and dispose in `afterAll`, since the registrations are
module-global. The keybinding conflict rule and the theme writes are recorded rather than
reimplemented, as that logic is the provider's.

**Two gates, not one.** A modal also needs its controller catalog INSTALLED
(`controllerRegistry.ts`). The app's entry calls `installModalControllers`. Until then every id
answers `undefined` and `modalChild`'s source filters the modal out. Import the catalog in a module
only modal tests load: it drags the controllers onto the importer's graph, which slows every file that imports it. Most controllers load on their window's first open, so `installModalCatalog()` in `tests/clientIntegration/modalCatalog.ts` is async and loads them
all. Await it in `beforeAll`.

## 2. A write that broadcasts nothing looks like a broken fixture

Arranging state over tRPC is not a user action, and some writes deliberately do not push:
`providerProfiles.create` (the app's writer refreshes its own window) and
`tab.setCode`. `WorkspaceRepository.updateTabCode` checks the revision, writes the row and answers
only the caller. While the user types, the editor is the source of truth, and an echo would fight
the keystrokes. So there is nothing to `waitFor`, and
the arrangement has to ask: `app.refetchConnections()`, or an awaited wire write for code.

Worse for code specifically: **the sidecar runs the PERSISTED code.** `onExecute` sends only the tab
id, so seeding `deps.editorBuffer` alone silently re-runs the previous query. The buffer feeds the
write-protection check and nothing else. `onCodeChange` is the keystroke (buffer + the tab's code save lane).

## 3. A member whose construction throws is simply absent

Collections route a construction throw to `onError` and skip the member. So a controller reaching for
a dep the test did not provide presents as "the modal never opened" with the reason only in the log.

## 4. Some conditions cannot be created at all

Some conditions have no cheap real trigger. The main one is a tRPC rejection: `tab.execute`
REJECTING is a different event from a query returning `result.error`, and the real sidecar has no
cheap way to make it.

Two seams exist, and both are last resorts. Prefer a real condition, because it
also tests the sidecar's half.

- `createIntegrationHarness({ deps: { ... } })` replaces one platform capability at the `ctx.deps`
  seam, for example `deps: { health }` or `deps: { diagnostics: diagnosticsService }`. A fake that a
  cached `computed` reads must be **signal-backed**, or the computed stays stale.
- `harness.faults.failNext(path, error)` for a rejection. It is a link ahead of the batch link, so the
  fault never reaches the wire while every other call stays real. `faults.observed` proves the
  inverse: that a guard returned *before* the wire.

## Symptom → cause

| Symptom | Cause |
|---|---|
| a command opens a modal, no modal controller exists | catalog not installed, or the fake only recorded the call |
| the modal opens, then nothing it renders is right | props are the second `openRegistry` argument; `modalId` is added by the host |
| `waitFor` times out on a signal after a tRPC write | that procedure broadcasts nothing — refetch through the app's accessor |
| a query re-runs the OLD code | the buffer was seeded but nothing persisted |
| a "hidden feature" / "drawer open" branch never fires | `installPublishedServices()` was not installed — see §1 |
| a "the call rejected" branch never fires | the real sidecar answers; use `harness.faults.failNext` — see §4 |
| the last-result-view guard will not lock | Table and Tree are not the only non-chart views: `raw` and `visual` count too |
