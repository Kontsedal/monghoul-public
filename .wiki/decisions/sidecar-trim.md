---
title: The sidecar is compiled with --trim, and the smoke runs a user's script
type: decision
covers:
  - scripts/release/build-server.ts @feb72eb60d07
  - scripts/release/smoke-packaged.ts @f7d9a31bf1e2
  - scripts/lib/smokeUserScript.ts @ac218cdc02bd
  - scripts/lib/appSidecar.ts @8ed6748e65bb
edges:
  - {type: related, target: boot-critical-path.md}
  - {type: related, target: ../guides/testing-packaged.md}
  - {type: tested-by, target: ../../scripts/release/__tests__/sidecarTrim.unit.test.ts}
last_verified: 2026-12-24
confidence: high
---

# The sidecar is compiled with --trim, and the smoke runs a user's script

The sidecar ships as one executable that holds the Bun runtime. Bun's `--trim` flag leaves out the
parts of the runtime that the code does not use. This page says why the build uses it and what
guards the risk: a part that only a user's script needs could be missing. Read it before you change
the build flags, or when the smoke's user-script stage fails.

## The decision

`scripts/release/build-server.ts` compiles the sidecar and the three engine harnesses with Bun's
experimental `--trim` flag, for every target. `--no-trim` builds the full runtime. Both builds pass
`--no-compile-autoload-bunfig` and `--no-compile-autoload-dotenv`. `trimFlags` in the same file holds the flags.

The gate is the user-script stage of `scripts/release/smoke-packaged.ts`. It runs one MongoDB query in the
packaged sidecar's sandbox and checks its answers (`scripts/lib/smokeUserScript.ts`). CI's smoke
job and every release build run it, because both pass a MongoDB server.

## Why

Trimming makes the sidecar more than a third smaller, and its gzip size 40% or more smaller, on every
target. Every installer and every update download gets that. The start time and the memory at the start
stay the same.

## What --trim removes here

`bun check --aot --explain=trim src/sidecar/index.ts` prints the report. The compiler keeps almost
every API, because the bundle reaches built-ins by names it cannot see. `setimmediate` reads a
global by a computed name. `mongodb`'s `utils.js`, `kerberos`, `bson`, `pino` and `bunV8Shim.ts`
make the other blockers: `eval`, `new Function`, `node:vm`, native addons and computed requires.

What goes is Bun's own command line: `bun run`, `install`, `lint`, `fmt`, `test`, `build`, `check`,
`repl`, `create` and `upgrade`, with `node:quic`, `node:repl` and Bun's `undici` and
`node-fetch` shims. A trimmed binary started with `BUN_BE_BUN=1` refuses with "this executable
doesn't include the Bun command line". The JIT stays, so code runs
as fast.

## The risk, and why the smoke stage holds it

The compiler decides from the code it can see. A user's query runs in a `node:vm` context, so the
compiler cannot see it. Bun's documentation says a removed API throws `ERR_FEATURE_REMOVED` when
called, an import of a removed module throws `ERR_MODULE_NOT_FOUND`, and `Intl`, `Temporal` and
`WebAssembly` stay only if the code names them. Removed locale data ends the process with exit
code 70.

Today nothing that a query can reach is removed. That rests on the computed names above. A dependency update that drops one of them can let the compiler remove much
more, and nothing else would notice. The user-script stage checks locale data for formats, collation
and word breaks, a legacy text encoding, Web Crypto, WebAssembly, code from a string, and the
libraries the sandbox injects. A build with `--trim-locales=en` fails the stage with exit code 70
and Bun's message.

## How to check a trimmed build

- Run the client integration suite against the binary: `MONGHOUL_SIDECAR_BINARY` names it
  (`scripts/lib/appSidecar.ts`).
- Run the smoke with its user-script stage: see [testing-packaged](../guides/testing-packaged.md).
- A green engine harness is not enough. A harness is its own entry point, so the compiler keeps a
  different set of APIs there. It proves that a driver works in a trimmed runtime, and not that the
  sidecar keeps what the driver needs.

## The macOS builds

`--trim` works with `--compile-executable-path`, which the Mac App Store build uses, and leaves the
renamed ICU imports of `scripts/release/mas-icu.ts` alone. Smoke-test that build on a Mac
(`bun run release:mas`). On macOS Bun uses the system's ICU and the store build uses its own, so the trim
removes no locale data there.

## The AppImage

linuxdeploy sets a library path in every program of an AppImage with `patchelf`. The 0.18.0 inside it
breaks a trimmed sidecar: the packed copy crashes at start, and the build stops at `ldd`. The 0.14.3 of
Ubuntu 22.04 works on the same file, and 0.18.0 works on an untrimmed one. So `scripts/release/release-build.ts`
sets `PATCHELF` to the system's, and refuses 0.18, and the leg smoke-tests the packed copy too. The deb and the rpm carry the file as it was built.

## Not chosen

- **`--trim-locales`**: a user's query may format in any locale, and a missing one ends the
  process.
- **`--no-trim` for releases**: a much larger download for no gain.

## The working directory

An untrimmed compiled sidecar reads `bunfig.toml` from its working directory at start and runs its
`preload`. The release app starts the sidecar with the app's own working directory. A Linux user
who starts the app from a terminal in a cloned repository would run that repository's preload in
the sidecar. `--no-compile-autoload-bunfig` stops it in both builds. The sidecar needs no
`bunfig.toml` at run time: the repository's file holds `[install]` and `[test]` only. A compiled
binary also takes environment values from a `.env` in its working directory, with or without
`--trim`. `--no-compile-autoload-dotenv` stops that in both builds: the build bakes the values the
sidecar needs, and the shell passes the rest.
