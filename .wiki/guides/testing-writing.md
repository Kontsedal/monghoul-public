---
title: Writing a test: where it goes and what each suite proves
type: guide
covers:
  - tests/
  - tests/rules/upgradeMatrix.unit.test.ts @0cb30a532d2a
  - tests/integration/storage/v1Exercise.integration.test.ts @a718b1cf234f
  - tests/helpers/testApp.ts @afe7bde690c1
  - tests/helpers/store/v1StoreFile.ts @25289983e8f6
  - src-tauri/src/tests.rs @9cb22caea491
edges:
  - {type: part-of, target: testing.md}
  - {type: related, target: ../pitfalls/tests-that-cannot-fail.md}
  - {type: related, target: ../pitfalls/bridge-seam-testing.md}
  - {type: uses, target: client-architecture.md}
  - {type: related, target: ../flows/dialog-grant.md}
last_verified: 2026-12-22
confidence: high
---

# Writing a test: where it goes and what each suite proves

How to name and place a test, which suite owns which claim, and when a test may read a source file.
The map of the testing pages is [testing](testing.md).

## Where a test sits

**A test file names its kind**: `.unit`, `.client`, `.integration` or `.client.integration`,
before `.test.ts`. Only a `.client` test may be `.tsx`. The kind picks the runner, so the place
does not. `tests/rules/suites/testNames.unit.test.ts` fails on a test with no kind, on a `.tsx` test of
another kind, and on a test under `src/`, `scripts/` or `.storybook/` outside a `__tests__`
folder.

- **A unit or client test sits beside its subject**, in a `__tests__` folder in the subject's
  folder: `src/renderer/features/sidebar/__tests__/sidebar.controller.client.test.ts` tests
  `src/renderer/features/sidebar/sidebar.controller.ts`, and
  `scripts/lib/wiki/__tests__/wikiLint.unit.test.ts` tests the wiki lint. The subject is the file the
  test imports and is named after. A test of several files sits in the folder they share.
- **It imports its subject through an alias**: `@sidecar`, `@shared`, or `@renderer` in a client
  test. A file under `scripts/` or `.storybook/` has no alias, so a test imports it by a relative
  path. A test imports a test helper through `@tests`, and it builds a path from `REPO_ROOT`
  (`tests/helpers/repoRoot.ts`), not from its own folder.
- **`tests/` keeps what has no single subject.** `tests/rules/` holds the rules over the whole
  tree, each in the sub-folder of what it guards. `renderer/` guards the renderer, such as
  `clientBoundaries.client.test.ts`. `suites/` guards the test suites, such as
  `rejectsMatcherBan.unit.test.ts`. `repo/` guards the repository's own files, such as
  `folderSize.unit.test.ts`. The two sidecar rules stay at its root.
  `tests/helpers/` holds the shared helpers, the client ones in `tests/helpers/client/`, and the
  tests of the helpers in the `__tests__/` folder beside each one. The server helpers split into
  `servers/`, for the fixtures and test servers, `store/`, for the store and schema helpers, and
  `app/`, for the helpers that drive the app.
  `tests/fixtures/` holds the fixture files. The two integration suites stay in
  `tests/integration/` and `tests/clientIntegration/`.
- **A helper of one folder's tests sits in that `__tests__` folder**, such as
  `src/renderer/editor/mongodb/completion/__tests__/completionHarness.ts`.
- **Production code never imports a test.** Biome's `noRestrictedImports` forbids an import of
  `@tests` or a `__tests__` folder in `src/`, and every tool that reads the source leaves the
  `__tests__` folders out. Those tools are the TypeScript projects by kind, the 800-line cap, the
  token lint, the cycle check, Tailwind's class scan, the server coverage and `readSources()`.

## Run one kind, one folder or one file

`bun test` takes a part of a path, not a glob. `bunfig.toml` keeps the two Vitest kinds out of
`bun test`. A `--path-ignore-patterns` on the command line replaces that list, so do not pass one.

```bash
bun test .unit.test                          # every unit test, as test:unit runs them
bun test .integration.test                   # every server integration test
bun test src/sidecar/mcp/                    # the unit tests of one folder
bun test tests/rules/                        # the rule tests that run under bun
bunx vitest run src/renderer/features/sidebar/   # the client tests of one folder
bunx vitest run sidebar.controller           # one client test, by a part of its name
```

## What each suite is for

- **The unit tests** — one thing in isolation: auth strategies, URI/options builders, the telemetry
  opt-in gate, MCP tool categories, models.
  Some are not unit tests and say so. `src/sidecar/platform/storage/__tests__/schemaParity.unit.test.ts` compares a test
  database with a fresh store of the real `AppDatabase`: the structure, the connection pragmas
  and the Drizzle columns. `createTestDatabase` runs the head `createTables()` and keeps no copy
  of the schema. `tests/rules/upgradeMatrix.unit.test.ts` takes every v1 store
  fixture through `STAGES` as the app starts. It checks that no row, relation or kept value is lost.
  It also checks that a repeat start writes nothing and that a failure in any stage rolls back only
  that stage. It reads the stage list, so a stage that adds or drops joins it with no edit. `src/sidecar/mcp/toolInfo/__tests__/toolCategories.unit.test.ts` boots the real MCP server and
  compares its registered surface against the category map in both directions.
- **`tests/integration/routers/routeCallers.integration.test.ts`** fails when a registered tRPC route has no renderer caller. The one named exception is `favoriteQueries.add`, which the tests use to seed over HTTP. Add a caller or remove the route. It reads each renderer file after Bun's transpiler drops comments and types. It leaves out `*.stories.tsx` and every `__tests__` folder, so a comment, a story or a test's fake call cannot count as a caller.
- **`src/sidecar/workspace/uiState/__tests__/uiStateWriters.unit.test.ts`** fails when a file under `src/sidecar`, outside `platform/storage/stages/`, writes the `ui_state` table by Drizzle or by raw SQL, other than `uiStateRepository.ts`.
- **`tests/rules/renderer/clientBoundaries.client.test.ts`** also fails on an ambient `React.` or `JSX.` type in a logic file outside a comment.
- **The MongoDB script worker** ([modules/script-worker](../modules/script-worker.md)) has five suites.
  `src/sidecar/providers/mongodb/script/worker/__tests__/scriptWorker.unit.test.ts` stops a spinning script by Stop, by a newer run, by the
  time limit and after a write, each under a 15 s bound. `scriptHostHostile.unit.test.ts` sends forged
  handles, methods outside the API and malformed messages, and checks that 200 runs leave two warm
  workers and no open cursor. `sandboxHostRealm.unit.test.ts` pins what a script reaches by name and
  through a host function, on the user, MCP and auto-run routes. In `tests/integration/query/`,
  `scriptWorkerParity.integration.test.ts` holds what each case answered when scripts ran in the sidecar, and
  `scriptFunctions.integration.test.ts` runs `$where`, `$function`, `$accumulator` and `mapReduce` with
  functions against the plain fixture. The packaged smoke checks that the compiled sidecar runs a
  script in a worker and stops one that spins.
- **`tests/integration/`** — full flows against real MongoDB containers: every auth method, a
  SOCKS5 proxy, SSH tunnels, replica sets, sync, and the tRPC routers end to end.
  `dataTransfer.integration.test.ts` runs the *real* workers and asserts on the side effect (documents in
  Mongo, bytes on disk). The connection matrix is on [testing-fixtures](testing-fixtures.md). A route that takes a file takes a dialog
  grant, so a test gets one from `app.grant(path, purpose)` of `createTestApp`
  (`tests/helpers/testApp.ts`). See [flows/dialog-grant](../flows/dialog-grant.md).
- **The client tests** — controllers with `createTestController` and a fake `deps`; bridges by
  rendering the real subtree. No `vi.mock` for services — `ctx.deps` is the seam. A fake sidecar serves
  the profiles with `fakeProfileRoutes(rows)` (`tests/helpers/client/fakeProfiles.ts`): `providerProfiles.list`
  and `providerProfiles.get`, the two routes `profilesQuery` reads. There is no `connectionTree.get`
  fake. `tests/rules/renderer/profileReads.client.test.ts` reads the renderer source and fails when a reader leaves the safe routes.
- **`tests/clientIntegration/`** — drives the real `createAppRoot()` tree against a sidecar the
  harness spawns, with platform capabilities faked at the `ctx.deps` seam via `depsOverrides`. The
  harness gets real grants for the paths of its fake dialog from the sidecar's host route, and a detached root from `openDetachedRoot` gets them too. `detachedResults.client.integration.test.ts` drives copy, export and chart of exact values in a detached window, and `savedWorkReaders.client.integration.test.ts` drives Ctrl+K and the sidebar menu for a saved query with no connection. Its helpers
  `profileRecords` and `profileView` (`tests/clientIntegration/profileRoutes.ts`) read the profiles the
  way the renderer does. A server test that needs a decoded profile, secrets included, calls
  `TestApp.profiles()` of `createTestApp`. `createTestApp(name, { storePath })` opens an existing store, such as one the v1 upgrade made, with its own workspace and no seed. `tests/integration/storage/v1Exercise.integration.test.ts` uses it: it upgrades a v1 store file, opens the result with the real routers and reads and writes saved tabs and favorites through them. `tests/helpers/store/v1StoreFile.ts` (`asV1Store`) turns a head store back into a v1 file. It re-adds each column that a stage after `v1-baseline` drops, because every 1.14.1 store has it and inspection stops a v1 file that lacks it. Stage 10's `tabs.page_size` is the first.
- **`src-tauri/src/tests.rs`** — the deterministic host helpers: the `STORE_MIGRATING` and
  `STARTUP_FAILED` parse and the `SIDECAR_EXITED` failure, the pino message formatter and level
  map, the device-fingerprint derivation. `src-tauri/src/tests_handshake.rs` holds the
  `SERVER_READY` parse and the `HandshakeGate` that sorts the stdout lines, and
  `src-tauri/src/tests_mas.rs` the Mac App Store helpers.

## When a test may read the source

A test that reads a source file is the last choice. Run the behaviour through its real seam
first: a store, a route, a recording read. A source-reading test may stay only for a structural
rule that no behaviour can show and no lint holds:

- one writer of a table, or one owner of a codec;
- an import boundary that Biome's `noRestrictedImports` cannot express, such as a dynamic or
  template import;
- the phase of a bridge push, which happy-dom cannot see (`pushPhaseOf` in
  `tests/helpers/client/sourceText.ts`);
- a constant the shell and the sidecar must agree on.

Such a test meets four points:

1. Its title, or a one-line comment, states the rule as a rule about behaviour or ownership.
2. It has a control: the matcher finds at least one real match, so a rename cannot pass it by
   finding nothing. An absence rule, such as "no file imports X", proves its matcher on the
   planted case instead and says so.
3. It has a planted violation: a small inline sample that the same matcher catches.
4. It matches the parse, not the raw text. `tests/helpers/sourceCode.ts` reads a file through the
   parser Vite ships (oxc), so `bun test` and Vitest read code the same way. `code` blanks the
   comments, `bare` blanks the strings too, and `imports`, `calls` and `callSites()` read the
   structure. `tests/helpers/client/sourceText.ts` wraps it for the renderer, with `pushPhaseOf`.

A test that pins wording, spelling or import style is not a rule: delete it. A rule over styling
tokens belongs in `bun run lint:tokens` (`scripts/checks/token-lint.ts`), not in a test.

For example, `tests/integration/storage/restartRecovery.integration.test.ts` restarts the app
rather than search `app.ts` for statements, and `redisScan.unit.test.ts` records every command
sent rather than search for the word `KEYS`.
