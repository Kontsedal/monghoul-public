---
title: olas services are module state, so a bridge-style test file must reset them
type: pitfall
covers:
  - src/renderer/platform/services/index.ts @834d795a03a9
edges:
  - {type: related, target: bridge-seam-testing.md}
  - {type: related, target: olas-strictmode-construction.md}
  - {type: related, target: tests-that-cannot-fail.md}
last_verified: 2026-12-22
confidence: high
---

# olas services are module state, so a bridge-style test file must reset them

The renderer's controllers reach the platform (modals, drawers, theme, keybindings) through services
in `platform/services/index.ts`. Read this page before you write a client test that renders through
the app's providers. The state in that file is module-level: the `*Impl` slots and the published signals belong to the
module, not to a root. `__resetServicesForTest()` clears them.

## The distinction that is invisible at the call site

- A test that renders through `ServiceBridge` registers real services and must reset, or it leaves
  the published values behind for the next case in the file. Vitest isolates files, so the next file
  starts clean.
- A `createTestController` test with a fake `deps` never writes a slot at all, so it needs no reset.

The docstring on the function says the same: a test that renders through the bridge must reset in
`beforeEach`. A file that passes without the reset is not proof that it needs none. It can pass only
because no case in it has read a slot that an earlier case dirtied.

To see how other tests do it, grep for `__resetServicesForTest`.
