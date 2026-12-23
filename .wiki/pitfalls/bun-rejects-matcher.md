---
title: expect(promise).rejects.<matcher>() can hang or crash under bun test, so use rejection()
type: pitfall
covers:
  - tests/helpers/rejection.ts @8d612552f47d
  - tests/rules/suites/rejectsMatcherBan.unit.test.ts @48853d3be4af
edges:
  - {type: related, target: bun-module-mock-leakage.md}
  - {type: tested-by, target: ../../tests/rules/suites/rejectsMatcherBan.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# `expect(promise).rejects.<matcher>()` is unsafe under `bun test`

In a server test, do not assert on a rejected promise with `expect(promise).rejects`. Use the
`rejection()` helper. On Bun 1.3.14 on Windows the matcher works against a plain `new Error()`. It
fails against two rejections that this codebase produces, and each failure points the blame
somewhere else:

| Rejection | What you see | What it looks like |
|---|---|---|
| a raw `MongoServerError` (a duplicate-key `insertOne`) | the matcher never settles, the test runs to its timeout, then teardown reports `Operation interrupted because client was closed` | a product bug in the connection pool |
| a `TRPCError` raised inside a helper that holds a `MongoClient` | `panic(main thread): Segmentation fault` in native code | a random Bun crash |

The segfault needs a second test file in the same process, so it presents as an intermittent runner
panic rather than as something one file does.

## The rule

Use `rejection()` from `tests/helpers/rejection.ts`, a short try/catch:

```ts
const error = await rejection(app.caller.connectionTree.connect({ connectionId: 'nope' }));
expect(error.message).toBe('Connection not found');
```

`tests/rules/suites/rejectsMatcherBan.unit.test.ts` fails the suite if a test has a `.rejects.`
assertion. One such assertion makes a run flaky, and the blame goes to Bun and not to the test that
has it.

`rejection()` is also a better assertion. `toThrow('substring')` does not say which part of the
message is load-bearing, `expect(error.message).toContain(…)` does, and an error object can be
asserted on structurally (`toMatchObject({ code: 'BAD_REQUEST' })`).

## Scope

- Only the bun suites are affected. The `.client` and `.client.integration` tests run under Vitest,
  whose matcher is fine. So the ban reads the `.unit` and `.integration` tests, wherever they sit,
  and the server helpers in `tests/helpers/`.
- The ban removes this crash and not every native one. A red integration run is worth re-running
  once before you treat it as a real failure.
- The two cases do not reproduce on the current code, on 1.3.14 or on later versions, so no run
  shows that a Bun upgrade fixed them. Keep the ban.
- On Bun 1.5.0, `.resolves` and `.rejects` return a promise, and the test must await it.
  `toThrow()` does not.
