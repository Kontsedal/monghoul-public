---
title: Running the suites on your machine
type: guide
covers:
  - vitest.config.ts @6da8b8673df1
  - vitest.integration.config.ts @602500d97535
  - tests/helpers/servers/postgresFixture.ts @02d6636e95b6
edges:
  - {type: part-of, target: testing.md}
  - {type: related, target: ../pitfalls/flaky-not-broken.md}
  - {type: related, target: ../pitfalls/bun-module-mock-leakage.md}
  - {type: related, target: ../pitfalls/headless-tree-blind-spots.md}
last_verified: 2026-12-22
confidence: high
---

# Running the suites on your machine

The commands, and the traps of a local run. The map of the testing pages is [testing](testing.md), and
the servers that the integration suites need are on [testing-fixtures](testing-fixtures.md).

## Running them locally

```bash
bun run test:unit
bun run test:client                  # test:client:watch runs again on a change
bun run test:docker:up               # the MongoDB containers, --wait
bun run test:integration             # needs the servers
bun run test:integration:rerun-failed   # the suite, then each failed file alone once
bun run test:client:integration      # spawns a sidecar
bun run test:rust && bun run lint:rust   # lint:rust is cargo fmt --check, then clippy
bun run test:docker:down
```

**A failure in a full integration run is not a flake until it passes alone.** A busy machine fails
some files that pass alone, and a real failure can hide among them. `test:integration:rerun-failed`
(`scripts/dev/rerun-failed.ts`, `--from <log>` for a saved run) reruns each failed file alone and
reports "failed twice" apart from "passed alone". It exits 1 when a file failed twice.

**The PostgreSQL fixture slows down on a loaded machine.** A starved Docker VM can take over 10 s
for a new connection's first byte or for a `select 1`, with no lock wait and no leak. So a fixture
profile takes `FIXTURE_CONNECT_TIMEOUT_MS` (30 s, `tests/helpers/servers/postgresFixture.ts`), not
5 s.

**A cleanup in a test's `finally` does not run when the test times out.** Bun abandons the test,
and the schema or extension it made stays on the shared fixture. There it breaks other files: a
schema listing gains a row, and a second `CREATE EXTENSION` fails. Drop what a case makes in
`afterAll` too, as `catalogDescribe.integration.test.ts` and the monitor files do.

Know these before you run one of them:

- **`--parallel` is in `test:unit` and must never be in a coverage run.** It spreads the files
  across 16 worker processes, about twice as fast as a sequential run. But the per-worker merge loses
  attribution, so a file covered entirely by one test file reports as a partial gap and looks like
  a real one. Use
  `bun run test:coverage`. [testing-coverage](testing-coverage.md) says why one suite's report is not the
  gap either.
- **`test:client:integration` must be run through its script, never as bare `vitest`.** The script
  names `vitest.integration.config.ts`, which spawns the sidecar; a bare `vitest` runs the client
  config. No `EventSource` flag is needed: the app reads its event stream with the `eventsource`
  package over `fetch`, with the token in a header. Node has no global `EventSource` without a flag,
  so a passing run also proves that the app uses none. The config sets `environment: 'node'`,
  because the controller tree needs no DOM and `node` is three times faster than happy-dom here.
- **Each checkout keeps its own Vitest cache**, in `.vitest/module-cache`. So a run in one checkout does
  not clear the cache that a run in another one uses.
- **A test sidecar stops by its stdin, as the Tauri host stops it.** On Windows
  `scripts/lib/appSidecar.ts` spawns `bun` under a `cmd.exe` wrapper, and a kill ends only the
  wrapper. The sidecar under it would still hold `monghoul-v2.db`, so the next open of that store
  would fail with `disk I/O error` and the data dir would stay behind.
- **A wait in a test waits for an event, not for a time.** A wait for a time flakes under load,
  such as a `sleep(20)` before a stop or a 10 ms retention around a read. Another is a scene whose
  wait also loads its lazy view. Wait for the server to see the command, load
  the code in `beforeAll`, and count the work (`sqlCachedCoverage.unit.test.ts` counts statements).

## Pages that will save you a debugging session

| If | Read |
|---|---|
| A test passes but you suspect it cannot fail | [pitfalls/tests-that-cannot-fail](../pitfalls/tests-that-cannot-fail.md) |
| You are writing a bridge test | [pitfalls/bridge-seam-testing](../pitfalls/bridge-seam-testing.md) |
| A headless controller test misses something a browser would catch | [pitfalls/headless-tree-blind-spots](../pitfalls/headless-tree-blind-spots.md) |
| A `bun test` mock leaks into the next file | [pitfalls/bun-module-mock-leakage](../pitfalls/bun-module-mock-leakage.md) |
| `expect(...).rejects` behaves oddly under Bun | [pitfalls/bun-rejects-matcher](../pitfalls/bun-rejects-matcher.md) |
| A suite is red on CI and green locally | [pitfalls/flaky-not-broken](../pitfalls/flaky-not-broken.md) |
| An integration read races the projection | [pitfalls/integration-reads-race-the-projection](../pitfalls/integration-reads-race-the-projection.md) |
| Vitest swallows your `console.log`: an agent shell gets the `minimal` reporter, so name a `--reporter` | [pitfalls/vitest-reporter-hides-console](../pitfalls/vitest-reporter-hides-console.md) |
| Module-level service state survives into the next test file | [pitfalls/module-level-service-state-in-client-tests](../pitfalls/module-level-service-state-in-client-tests.md) |
| Generated fixture data fails the collection's validator | [pitfalls/generated-data-must-satisfy-the-collection](../pitfalls/generated-data-must-satisfy-the-collection.md) |
