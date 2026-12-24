---
title: A transient failure costs more to "fix" than to re-run
type: pitfall
covers:
  - .github/workflows/ci.yml @9bbe6fa1936b
  - docker/docker-compose.test.yml @e98dcb7749d3
  - src/renderer/editor/mongodb/completion/completionTelemetry.ts @3920b3e23b0d
edges:
  - {type: related, target: vitest-reporter-hides-console.md}
  - {type: related, target: bun-rejects-matcher.md}
last_verified: 2026-12-24
confidence: high
---

# A transient failure costs more to "fix" than to re-run

Read this page when a test or a CI job is red once and green on the next run.

## The rule

A test or CI job that fails once and passes on the next run is not yet evidence of a bug. Re-run it
before you change code for it. Before you write a mitigation, ask what it costs on every green run.
A `bun install` flake of one run in ten costs minutes a week, and an apt step added against it can
hang for many minutes in every job.

## The OpenLDAP container's bootstrap

`monghoul-test-ldap-server` can exit 1 with `Add bootstrap schemas…
/container/run/startup/slapd failed with status 255`, which kills the `Server integration tests
(Kerberos, LDAP)` job in `Start enterprise auth services` before a test runs. Re-run the job. The
image is pinned: `docker/ldap-server` builds from `osixia/openldap:1.5.0`, so a new upstream
version does not explain a recurrence.

## Capture the whole run before you re-run

A tail of the last lines holds the summary and not the failure, and a second run destroys the
evidence.

```sh
bunx vitest run --reporter=dot > log 2>&1
```

The reporter flag is required, see [vitest-reporter-hides-console](vitest-reporter-hides-console.md).

## A few clean runs do not disprove a rare event

A crash that happens in 2 runs of 7 and drops to 1 in 9 after a change looks cured for four runs
and is not. Four clean runs are not evidence against a 1-in-9 event. The header of
`tests/integration/routers/users.integration.test.ts` records what a native runner crash in that
file looks like. See [bun-rejects-matcher](bun-rejects-matcher.md).

## A large `skipped` count is a resource report

Vitest runs the test files in parallel on worker threads (`pool: 'threads'` in `vitest.config.ts`),
so a browser run and a full client suite fight for the same cores. A flaky assertion fails, and it
does not skip hundreds of other tests. A worker that dies takes its file's remaining cases with it.

- Do not run `bunx vitest run` at the same time as `bun run layout:check`, `bun run shot` or
  `bun run video`. They all drive a browser and are all slow.
- Never chain `bun run check` into a test command. It writes fixes into the tree (`AGENTS.md`,
  "Rules that a gate enforces"), and nothing may read the tree while it writes. `bun run check:ci`
  checks without a write.
- A red with a large `skipped` count is not a test result. Re-run it alone before you read it.

## A wait that only the full suite breaks

- Record a flake rate only on an idle machine, and write down the machine's state with each run.
  With a Storybook or a `layout:check` running, the failures are contention.
- A default 1-second `waitFor` is too short for a scene that takes a large part of a second alone.
  `Query Tab/TreeView reaches its result` in `storiesRender.client.test.tsx` waits 5 seconds for
  that reason.
- A hook that times out only under load can be a real cost that the load makes visible. Before you
  call it contention, time what it loads. If `completionTelemetry.ts` imports `monaco-editor`
  itself, each completion test file loads the real Monaco in its `beforeAll` in spite of the
  `monacoSetup` mock, which takes seconds. It takes Monaco from `monacoSetup`, and
  `completionLoad.client.test.ts` holds that.
