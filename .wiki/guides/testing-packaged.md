---
title: Testing the built app: the packaged sidecar, a production build and the gaps
type: guide
covers:
  - scripts/release/smoke-packaged.ts @f7d9a31bf1e2
  - scripts/release/build-server.ts @feb72eb60d07
  - scripts/harness/postgresql/run-harness.sh @e80d72d7ea76
edges:
  - {type: part-of, target: testing.md}
  - {type: related, target: manual-testing.md}
last_verified: 2026-12-22
confidence: high
---

# Testing the built app: the packaged sidecar, a production build and the gaps

What the five suites do not run: the compiled sidecar, a dependency's production build and the
desktop shell. The map of the testing pages is [testing](testing.md).

## The packaged sidecar, which is not a suite either

`bun run smoke:packaged` (`scripts/release/smoke-packaged.ts`) runs the COMPILED sidecar binary in
stages. The artifact exists and is not a stub. It holds no test credential: no
`monghoul-fixture-` string and no body line of the fixtures' TLS private keys, which the
script reads at run time. It holds the PostgreSQL driver, shown by two `pg` message
texts. It holds the parser: the embedded `libpg-query-<hash>.wasm` asset and the glue's
`_wasm_parse_query`. It also holds the MongoDB driver, and it holds no PGlite. The stage is
named "PostgreSQL driver and parser". The strings `PGlite` and `libpg_query` cannot show a
parser: the bundle holds neither text, with the parser or without it. The binary prints a
`SERVER_READY` handshake the Rust host accepts: a port in 1..65535, a token and a host secret.
`system.getVersion` answers over tRPC. With a
MongoDB URI, Test Connection runs. `providerTabs.analyzeSql` parses a 20 KiB text posted in the
body. The sidecar's log line `The PostgreSQL parser loaded` must say `"fromBytes":true`, which
proves that the WASM came from the binary and not from the build machine's `node_modules`. A
sidecar that registers no PostgreSQL answers 412 there, and the stage says it skipped. Every build
registers PostgreSQL. An
unauthenticated call gets 401. And closing its STDIN shuts it down, which is how the Tauri host
quits it; killing the process would prove only that it can die. `MONGHOUL_DATA_DIR` points at a `mkdtemp` directory the script
removes afterwards, so the run stays clear of a real profile.

With a MongoDB URI it also runs a user's script through `tab.executePreview`, and checks 16 answers
(`scripts/lib/smokeUserScript.ts`). They cover locale data, a legacy text encoding, Web Crypto,
WebAssembly, code from a string and the injected libraries. `--trim` cannot see code that runs in
the query sandbox, so this stage is its gate. See
[decisions/sidecar-trim](../decisions/sidecar-trim.md).

The client-integration suite can drive a compiled binary too. Set `MONGHOUL_SIDECAR_BINARY` to its
path, and `scripts/lib/appSidecar.ts` spawns it in place of `bun run src/sidecar/index.ts`. CI runs
the suite from source, then again against the compiled Linux sidecar that the packaged smoke built.

**It exists because of one line in `src-tauri/src/sidecar.rs`.** `spawn_sidecar` branches on
`cfg!(debug_assertions)`. A debug build runs `bun run src/sidecar/index.ts` from SOURCE, and only a
release build runs the compiled binary. So all five suites exercise the source path, and so does
`tauri dev`. Without the smoke, the first person to run the compiled binary is a user.

CI runs it in the `client-integration` job, after `bun run build:server`. Run it before a release
too, on each platform you build.

**Do not drive the built GUI instead.** `tauri-plugin-single-instance` hands a second launch's argv to the first instance and exits. On a
machine with the app already open, such a run measures nothing and reports success.

## The packaged PostgreSQL harness

`bun run scripts/release/build-server.ts --postgresql-harness [target|--all]`
builds the PostgreSQL harness as a compiled binary at
`out/harness/postgresql/postgresql-harness-<triple>`. It uses the compile flags and the targets
of the sidecar. It bakes no telemetry token and has no Windows PE patch. On macOS it strips the
Bun signature and signs ad hoc. `bash scripts/harness/postgresql/run-harness.sh [launcher ...]
<binary>` runs it and passes only when the harness prints the completion line
`PostgreSQL harness: all checks pass` and exactly nine PASS lines. A zero exit alone is not
enough. The harness reads these variables:

- `HARNESS_POSTGRESQL_HOST` (default `127.0.0.1`).
- `HARNESS_POSTGRESQL_PORT` (25433).
- `HARNESS_POSTGRESQL_DATABASE` (`monghoul_provider_test`).
- `HARNESS_POSTGRESQL_USER` and `HARNESS_POSTGRESQL_PASSWORD`, both required.
- `HARNESS_POSTGRESQL_CA`, a path, for verified TLS.
- `HARNESS_POSTGRESQL_REQUIRED`.

## A dependency's production build, which no suite loads

Vitest and the Vite dev server resolve a package's `development` export condition. Olas ships a
separate development build in `dist/dev/`. So every suite, every story and every `bun run video`
take runs Olas's development build, while the shipped renderer runs its `default` build.
`bun run build:renderer` bundles the default build and runs none of it.

To run the suites on the default build, write a temporary config that extends `vitest.config.ts`
or `vitest.integration.config.ts`:

- **Alias each entry to its default file with an exact-match regex.** Map
  `/^@kontsedal\/olas-core$/` to `dist/index.js`, the `/testing` subpath to `dist/testing.js`, and
  `olas-react` to its `dist/index.js`. A string alias also matches the `/testing` subpath.
- **Inline the packages** with `test.server.deps.inline: [/@kontsedal\//]`. Without it, Node
  loads `olas-react` outside Vite, and its own import of `olas-core` resolves to the development
  build again.
- **Move each `dist/dev` folder aside for the run**, and restore it in an exit trap. A load of the
  development build then fails, so a quiet fallback cannot pass.

No script for this is in the repo, because it moves files in `node_modules`.

## What no suite reaches

- **Native dialogs, installers, the updater, deep-link registration.** See
  [guides/manual-testing](manual-testing.md). The smoke script above covers the packaged SIDECAR
  and none of these. They need a built bundle rather than a built binary.
- **App quit and window close.** A `pagehide`-time flush has no detector, because
  `tests/clientIntegration/` cannot reach an app-quit boundary.
- **Anything needing a real Monaco.** A handful of selection-formatting guards in
  `markdownViewer.view.tsx` are uncovered for this reason and are on the deliberately-out-of-reach
  list.
