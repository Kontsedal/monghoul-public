---
title: Keep the unreachable else-arm in a catch, and stop counting it as coverage
type: decision
covers:
  - src/renderer/features/modals/atlas/atlasApiKeysModal/atlasApiKeysModal.controller.ts @82c87340da83
  - src/renderer/data/mutations.ts @f852c82790b7
edges:
  - {type: related, target: ../pitfalls/tests-that-cannot-fail.md}
  - {type: related, target: ../guides/code-smells.md}
last_verified: 2026-12-22
confidence: high
---

# Keep the unreachable else-arm in a `catch`, and stop counting it as coverage

Some `catch` blocks of the renderer have a branch that no error can reach, and coverage reports it
as untested. This page says why it stays. Do not delete such a branch, and do not write a test for
it.

## The shape

```ts
catch (err) {
  toast(err instanceof Error ? err.message : 'Auto-detect failed');
}
```

In a controller's `catch`, the else-arm is dead. The only thing that rejects there is the tRPC
client, and it always throws a `TRPCClientError` from `TRPCClientError.from`, which is an `Error`.

Examples: the auto-detect catch in `atlasApiKeysModal.controller.ts`, `handleClearActivity` in `aiActivity.ts`,
`failureMessage` in `logsModal.actions.ts`, and the else of the shared `errorMessage(err, fallback)`
helper (`data/mutations.ts`).

## The decision: keep them

Dropping the ternary does not remove the branch. It removes the **type narrowing**. `err` is
`unknown` in a `catch`, so `err.message` needs `(err as Error).message`, and that cast can be
**wrong** where the ternary is only redundant.

A one-line else-arm that cannot execute is cheaper than an assertion that can be wrong.

## What is still actionable

- **Do not add more.** New code should route through `errorMessage(err, fallback)` rather than
  re-spelling the ternary.
- **Do not treat these arms as uncovered lines worth chasing.** A test that constructs a non-`Error`
  rejection to reach one is testing the fixture, not the code. See
  [tests-that-cannot-fail](../pitfalls/tests-that-cannot-fail.md).
