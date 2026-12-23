---
title: vitest picks the minimal reporter in an agent shell, and it hides console output
type: pitfall
covers:
  - vitest.config.ts @6da8b8673df1
  - package.json @6f46cb897c4e
edges:
  - {type: related, target: tests-that-cannot-fail.md}
  - {type: related, target: flaky-not-broken.md}
  - {type: documented-in, target: ../guides/client-architecture.md}
last_verified: 2026-12-23
confidence: medium
---

# vitest picks the minimal reporter in an agent shell, and it hides console output

Vitest runs the renderer's tests. When a coding agent starts it, console output and React warnings
are missing from the log, so a check for them counts zero. Name a reporter: `--reporter=dot`.

## The reporter, not the redirection

In an agent shell, `bunx vitest run` with no `--reporter` flag drops the `console.*` output of
passing tests and React `act` warnings. Vitest 5.1 picks the `minimal` reporter there. A TTY check
does not decide it, so a terminal, a pipe and a file are all affected. Naming any reporter brings
the output back:

| Command, run in an agent shell | Console line visible? |
|---|---|
| `bunx vitest run` | **no** |
| `bunx vitest run > log 2>&1` | **no** |
| `bunx vitest run 2>&1 \| tee log` | **no** |
| `bunx vitest run --reporter=dot 2>&1 \| tee log` | yes |
| `bunx vitest run --reporter=verbose > log` | yes |
| `bunx vitest run --disableConsoleIntercept > log` | yes |

A human terminal has no agent variable, so Vitest picks the `default` reporter there and the
console line shows.

## The cause in Vitest 5.1

In `vitest/dist/chunks/defaults` (5.1.x) the default `reporters` value is
`[isAgent ? "minimal" : "default"]`. `isAgent` comes from `std-env`, which reads `CLAUDECODE` and
the variables of other agent tools. The `minimal` reporter sets `silent` to `"passed-only"`, so it
drops the console output of every passing test. The `default` reporter has no TTY check in its
console path and only turns off its live summary when stdout is not a TTY. Naming any reporter with
`--reporter` replaces `minimal`. This comes from reading the source, and `vitest.config.ts` sets no
`reporters` or `silent` value.

## Why it matters

An agent that measures suite noise without a reporter flag measures nothing:

```sh
bun run test:client > log 2>&1 && grep -c 'not wrapped in act' log   # prints 0
```

A zero measured with the wrong instrument is not a baseline. A common source of real `act` warnings
is a file-local `afterEach` that disposes a controller while the hook is still mounted. It does so
because it runs before the global RTL cleanup that unmounts it. The suite prints no `act` warning, so treat a new
one as a fault of your change.

## What to use

```sh
bunx vitest run --reporter=dot 2>&1 | tee log
grep -c 'not wrapped in act' log
```

What *does* survive the `minimal` reporter is failure detail: the summary, the `FAIL` block and the
assertion diff. So a bare run in an agent shell is safe for "did it pass" and useless for
"was it noisy".
