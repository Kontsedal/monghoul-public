---
title: Tests that cannot fail: the kinds, and the probe that finds them
type: pitfall
covers:
  - src/renderer/features/commandPalette/__tests__/commandPalette.helpers.client.test.ts @2dd14295b3e6
  - src/renderer/data/serverPush/__tests__/serverPush.controller.client.test.ts @58a38c3f6b10
  - src/renderer/data/queries/__tests__/structuralShare.client.test.ts @bcc803421c32
  - tests/clientIntegration/tabRecord.client.integration.test.ts @e5ba3f7bf3c2
  - src/renderer/features/modals/system/logsModal/detail/__tests__/diffPanel.client.test.tsx @35cdebba7999
  - src/renderer/features/modals/system/logsModal/detail/diffPanel.tsx @ea1205f702b9
  - tests/rules/suites/integrationKeyPresence.unit.test.ts @10c7b7247a46
  - tests/rules/suites/integrationAbsentKeys.unit.test.ts @23835e4f8881
  - tests/helpers/wire.ts @35740cae2e06
edges:
  - {type: related, target: ../guides/client-architecture.md}
  - {type: related, target: bridge-seam-testing.md}
  - {type: related, target: headless-tree-blind-spots.md}
  - {type: related, target: ../decisions/lightweight-trpc-transformer.md}
last_verified: 2026-12-22
confidence: high
---

# Tests that cannot fail: the kinds, and the probe that finds them

A green test can assert nothing. Read this page when you write or review a test. A test that cannot
fail looks like a good one: the expected value is in the assertion, the case is green and the name
describes real behaviour. To find one, break the mechanism on purpose (the "probe") and check that
the test goes red. The catalogue below holds the kinds.

## The one rule

Before believing a test, delete or invert the thing it is about and run it. If it stays green,
it was measuring something else. Break each constant *separately* — that also tells you which
case guards which, which a single all-at-once probe does not.

## The catalogue

### 1. A sort test handed its own answer

`commandPalette.helpers.client.test.ts` sorts rows by score. `Array.prototype.sort` is stable, so an
input with no distinguishing key comes back untouched, and a case that feeds the expected order
passes with the weight table zeroed.

**Rule: do not give a sort test its expected order as input.** Feed it reversed, and pair it with a
case asserting that the scores are distinct, because order alone cannot tell a working tiebreaker
from an absent one.

### 2. Negative assertions covering a branch

A case named "invalidates instead of writing when an execute event ships no tab" that asserts only
`write` not called and `invalidateAll` not called passes with the invalidation deleted.

**Rule: `not.toHaveBeenCalled()` cannot cover a branch.** It says what did not happen. If the case's
name contains a verb, something in the body must assert that verb. The common shape is an if/else
where one case covers the `if` and "covers" the `else` with negative assertions about the `if`'s
machinery.

### 3. An assertion shadowed by a cheaper one above it

An effect-count assertion after a reference assertion is never evaluated when the reference fails
first.

**Rule: put the assertion that states the damage first.** A shadowed one is not covered by a probe
that "passed".

### 4. `toEqual` ignores object key order

The explain builder's suggested index is a `Record<string, number>` whose key order is the index key
order in the generated `createIndex`. A bound equality miscategorised as a range moves the field
behind the sort key, which is a different index, and `toEqual({...})` still passes.

**Rule: when order is part of the value, assert `Object.keys(x)` as a sequence.**

### 5. A retry that hides the mechanism

The root default is `retry: 1` (`data/queries/defaults.ts`). A held `tab.get` that fails is retried,
the retry is not held, the sidecar answers it, and `isError === false` because the read succeeded.

**Rule: before you conclude that no error means something protected it, check whether the operation
succeeded on a retry.** Count the wire calls.

### 6. A hold nothing is parked on

`held.fail()` is a no-op when the member never issues a read, because the push already seeded the
cache. No call is parked, so `isError` is false because it was always false.

**Rule: a `waitFor` or `await` that never resolves is an assertion failure with no message.** Treat
a hang as evidence about the mechanism, not about the harness.

### 7. A guard no input can reach

A condition that no input can make true or false survives every mutation.

**Rule: when a probe says a branch is unreachable, remove the branch. Do not invent an input for
it.** A guard you cannot fail is worse than a comment, because the next reader treats it as a
constraint.

### 8. Prose asserting what no test does

A comment calls `structuralShare: true` load-bearing, and no test asserts it, so flipping it leaves
the suite green.

**Rule: a comment arguing that a field matters is a to-do, not a guard.** Grep for the field in
`tests/` before you believe it.

### 9. A mock that lets the dependency grow

A component test that mocks `@renderer/workspace/modals/modalSystem` lets a presentational badge
keep an app-layer dependency with no test objecting.

**Rule: where a component is supposed to have no dependency, the absence of the mock is the
assertion.**

### 10. The environment picks the arm, and it picks the harmless one

The theme editor's new-theme form takes its first base from
`window.matchMedia('(prefers-color-scheme: dark)').matches`
(`themeEditor/components/newThemeForm.tsx`). A case that reads only the default render checks the
arm that the test environment picks. `newThemeForm.client.test.tsx` sets the answer to `true` and
then to `false`, and checks the chosen base each time.

**Rule: when a component branches on something the environment decides (`matchMedia`,
`navigator`, viewport size, timezone, `prefers-reduced-motion`), drive the state and probe each
arm.** happy-dom's defaults are the quiet ones.

### 11. A fixture in a shape the wire never delivers

A numeric `createdAt` fixture passes `Number.isFinite`, but the app receives a `Date`, because the
tRPC transformer revives every `Date`
([lightweight-trpc-transformer](../decisions/lightweight-trpc-transformer.md)). A prop typed `any`
hides the mismatch from the typecheck. `diffPanel.client.test.tsx` uses the shape `getActivity`
answers, with `startedAt` as ISO text.

**Rule: build a fixture in the shape the real caller delivers, not in a shape the code accepts.**

### 12. A case that returns early instead of skipping

`expect(true).toBe(true)` on the platform where a case does not apply, an early `return` on a server
version, or an assertion behind "only when the log is long enough" all count as passes.

**Rule: skip a case that does not apply with `it.if` or `it.skipIf`, so the run says so. A case
that needs data makes its own, such as a file of a known size.**

### 13. "Some error came back"

`expect(result.error).toBeDefined()` also passes on a refused connection, a timeout or a typo in
the fixture.

**Rule: a failure case asserts the cause, such as the name of the stage or the method it refused.**

### 14. A source rule that searches for a name nobody uses

A rule that searches the sidecar for calls to a method that no longer exists finds nothing and
passes.

**Rule: a source rule has a control, a real match the same matcher finds, and a planted violation
it catches.** An absence rule proves its matcher on the planted case and says so. The standard and
the parse helper are in [testing-writing](../guides/testing-writing.md), under "When a test may read the source".

### 15. A mutant that only a sweep finds

Single probes miss gaps that a systematic run over many mutants finds, such as a prefix of the
sidecar token that passes the constant-time compare with its length check removed. Some survivors
are equivalent: the line cannot change an outcome, such as a SQLite `EXPLAIN` arm that
`EXPLAIN EXPLAIN`, a syntax error, never reaches.

**Rule: run the probe per area, by hand or by a script that restores each file from a copy. A
survivor gets a test, or a written reason why it is equivalent.**

## Two corollaries about changing behaviour

- A behaviour change needs its old assertions re-read, not only re-run. A test can assert the stale
  value as expected behaviour, and its flip is the proof that the fix works.
- A test that passes before and after your change tells you which arm it is on. A fake that answers
  `{}` exercises only the fallback arm for that shape.

## A key check in a server-integration case measures the transport, not the read

`tests/integration/` drives the direct caller of tRPC, so a property whose value is `undefined` is
still present on the object. Over the real HTTP link the JSON text drops it. So
`expect('result' in tab).toBe(false)` passes or fails on which caller it uses, not on what the
handler returned. For example, `rowToTab` always writes the `result` of a `workspace.get` tab as
`row.result?.result ?? undefined`.

**Assert the value unless the transport is the subject**, as `expect(obj.x).toBeUndefined()`. Where
a find or an index can miss, assert above it that the object exists. A case that depends on the wire
shape belongs in `tests/clientIntegration/`, which goes over HTTP.

The same trap has other shapes. `expect(obj).not.toHaveProperty('x')` fails under `bun test` on
`{ x: undefined }` and passes on an `obj` that is `undefined`.
`expect(Object.keys(obj)).not.toContain('x')` and `Object.hasOwn(obj, 'x')` also count a key whose
value is `undefined`. An event payload has
it too, because the event stream sends it through the same transformer.

A key check is fine when the object came through JSON, where an `undefined` value cannot survive.
Examples are a row the test parsed with `JSON.parse`, a row read through `app.db`, or an MCP answer,
which `callTool` parses from the tool's text. It is also fine in a unit test over plain objects.

Two gates enforce this:

- `tests/rules/suites/integrationKeyPresence.unit.test.ts` fails on an `expect('x' in answer)` under
  `tests/integration/`. It skips an `in` that only narrows a type before a value check, and
  `'route' in app.caller.x`, which asks whether a route exists.
- `tests/rules/suites/integrationAbsentKeys.unit.test.ts` fails on a key check on a direct answer.
  It skips one whose object it can follow back to `JSON.parse`, `callTool`, `app.sqlite` or
  `app.db`. It follows through a member, a method call, `??`, `await`, a local `const` and a local
  function that makes such a call.

**A check that a secret never leaves the sidecar searches the answer's text, not its keys.**
`secretsOnTheWire` in `tests/helpers/wire.ts` serialises the answer as the HTTP link does, with the
router's transformer and then JSON. It returns each secret whose value occurs anywhere in that text. The test also names a control, a
value that the answer does hold, and the helper throws when the text does not have it. A key check only proves that one field
is gone, and a secret can sit in another field, in an error text or inside a URI.

## How to verify

```bash
# The probe, in general: break it, run the ONE file, restore.
cp src/path/to/subject.ts /tmp/x.bak
# …edit the mechanism…
bunx vitest run src/path/to/__tests__/subject.client.test.ts
cp /tmp/x.bak src/path/to/subject.ts
```

Record the result in the test's header, as in "verified non-vacuous by X, which reds cases A and B".
Then the next reader does not have to redo it. A case that stops being guarded is also visible as a
claim that no longer holds.
