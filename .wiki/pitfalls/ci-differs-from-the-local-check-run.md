---
title: CI differs from the local check run in two ways that hide failures
type: pitfall
covers:
  - scripts/release/smoke-packaged.ts @f7d9a31bf1e2
  - tests/integration/providers/postgresql/client/driverContract.integration.test.ts @2d7fccfc928b
edges:
  - {type: related, target: flaky-not-broken.md}
last_verified: 2026-12-22
confidence: high
---

# CI differs from the local check run in two ways that hide failures

A check can pass on a local machine and fail in CI for these two reasons. Read this page when a
check is red only in CI, or before you write a check that reads a log line.

## The CI jobs run with `LOG_LEVEL=silent`

The CI workflow sets `LOG_LEVEL: silent` for every job. A child process inherits it. The
packaged smoke's parser stage reads the parser's load line from the sidecar's log stream, and in CI
the sidecar does not log it. A local smoke has no such setting. Without a setting of its
own, the smoke would wait for a line that never comes.

So the smoke gives its sidecar `LOG_LEVEL: 'info'` whatever the caller's value is. Run every
check that reads a log line with `LOG_LEVEL=silent`, as the CI job does:
`LOG_LEVEL=silent bun run smoke:packaged`.

## A fast server rejects a promise before the case awaits it

In a case like the driver contract's "a cancelled read ends the cursor", a fast server (pg15 on a
CI runner) can send the `57014` before `cancelRun` answers. A handler attached to the read only
after that answer is too late: the read rejects with no handler, and Bun fails the case on an
unhandled rejection. On a local machine the order is often the other way, so it passes. A 200 ms
wait after `cancelRun` makes the wrong order fail every time.

The rule: attach the handler (`rejection(promise)`, `.catch`, `Promise.race`) when the promise is
made, before any `await` that can let it settle.
