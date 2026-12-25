---
title: Dependency overrides, and how an advisory is triaged
type: decision
covers:
  - package.json @a11428facb5e
  - patches/mongodb@7.10.1.patch @02b07059c4da
  - scripts/lib/release/pngToIco.ts @f9054c7444af
  - .github/workflows/audit.yml @1b0d41db4d09
  - .github/dependabot.yml @7e08e9e47116
  - scripts/checks/dependency-age.ts @ba3d20691516
  - bunfig.toml @94f3b9637c0a
edges:
  - {type: documented-in, target: ../guides/testing-ci.md}
  - {type: related, target: gates-cover-the-whole-repo.md}
  - {type: related, target: ../modules/postgresql-parser.md}
  - {type: related, target: ../pitfalls/npm-and-npx-cannot-run-from-this-root.md}
last_verified: 2026-12-25
confidence: high
---

# Dependency overrides, and how an advisory is triaged

This page says why `package.json` forces the version of some packages, which security advisories the
project ignores and why, and how to judge a new one. Read it before you change `overrides`, an exact
pin or an ignored advisory. `bun run audit:prod` is a CI step plus a weekly job, and it passes with
the ignores below, so any output means something new.

## The advisory count is not the number of problems

- One package can carry dozens of advisories. A package with a busy security list looks like many
  problems and is one dependency.
- `bun audit --production` does not exclude devDependency chains (seen on Bun 1.4.0). It skips
  top-level dev packages, then reports a package that only a dev package pulls in. Read the chain,
  not the count.

## Triage by reachability, and measure it

The question is not "is there an advisory" but "does the code ship, and can it run". Ask the
bundler for the first half:

```sh
bun build src/sidecar/index.ts --target=bun --outdir /tmp/bundle    # unminified, module paths intact
grep -c 'node_modules/ip-address' /tmp/bundle/index.js
```

Do it unminified. A `--compile`d, minified binary erases module specifiers, so a search of the
shipped executable for a package name proves nothing either way.

| Package | In the sidecar bundle? | Via |
|---|---|---|
| `express`, `hono`, `@hono/node-server`, `body-parser`, `path-to-regexp`, `qs`, `ip-address` | no | `@modelcontextprotocol/sdk`'s server transports that Monghoul does not use |
| `fast-uri` | yes | the SDK's `ajv` |
| `exceljs`, and with it `tmp` and `uuid` | yes | the import and export formats |
| `dompurify` | not the sidecar, but the renderer | `monaco-editor`, in `out/renderer/assets/monaco-*.js` |

So an advisory in the SDK's `hono` or `express` chain is not an emergency. Monghoul serves MCP
from `Bun.serve` with the SDK's `WebStandardStreamableHTTPServerTransport`, so the SDK's own
express and hono servers are never imported or bundled, and `serveStatic` is never called. Still
take a fixed version where one exists, because a clean report is worth more than an argued one.

The web-standard transport refuses a body over 4 MiB with 413, and a batch over 100 messages.
`tests/integration/mcp/transport/transport.integration.test.ts` pins both.

## The overrides

`bun audit fix` resolves within the existing semver ranges and changes the lockfile only. An
override is needed when a parent pins below the fix. After a fix inside a range, raise the override
floor to the fixed version, so a fresh resolve cannot land below it. `zod` and `unzipper` are not
security overrides.

| Override | Why the parent could not get there | Ships? |
|---|---|---|
| `dompurify: ^3.5.0` | `monaco-editor` pins below the `IN_PLACE` XSS fixes | **yes**, in the renderer |
| `tmp: ^0.2.7` | `exceljs` accepts `^0.2.0`; 0.2.6 fixed one path traversal and introduced another | yes, bundled |
| `uuid: ^11.1.1` | `exceljs` pins `^8.3.0`; the bounds-check fix is a major away | yes, bundled |
| `ip-address: ^10.7.4` | `express-rate-limit` accepts `^10.2.0`, which starts below the fix | **no** — overridden to keep the report clean |
| `zod: 4.6.7` | **not an advisory.** `@modelcontextprotocol/sdk` accepts `^3.25 \|\| ^4.0`, so without this the graph can carry a SECOND zod — and two copies mean two class identities, which breaks every `instanceof` and registry lookup that crosses the boundary between our schemas and the SDK's. Keep its version equal to the version in `dependencies`. Its text differs from that spec, so npm refuses to run here ([why](../pitfalls/npm-and-npx-cannot-run-from-this-root.md)) | **yes**, both sides |
| `unzipper: ~0.11.6` | **not an advisory.** `exceljs` 4.4.0 pins `^0.10.11`, and 0.10 pulls `binary` and then `buffers@0.1.1`, which carries no licence and was in the sidecar bundle. 0.11 drops `binary`, `buffers`, `chainsaw` and `traverse`. The next exceljs release (4.4.1-prerelease.0) moves to `^0.11.2`, so the override follows the range its maintainers use | yes, bundled |

Without the `unzipper` override, a resolve brings back `binary` and `buffers@0.1.1`.

The `uuid` override crosses a major. It is safe because exceljs calls `const {v4} = require('uuid')`
(`lib/xlsx/xform/sheet/cf-ext/cf-rule-ext-xform.js`), and v11 exports `v4` from its CJS build.

## The exact pins and the patches

`pgsql-parser` and `libpg-query` are exact `dependencies`, and `patchedDependencies` names
`patches/libpg-query@18.3.0.patch`. The patch deletes the WASM load at import, so the loader passes
the embedded bytes through `loadModule({ wasm })`. `tests/rules/acquisitionAudit.unit.test.ts`
checks the pinned set. See [modules/postgresql-parser](../modules/postgresql-parser.md).

`patches/mongodb@7.10.1.patch` ends a wait in the driver's `writeCommand`. The driver waits for the
socket's `drain` after a large write. When the connection is lost, Node raises an `error` that ends
the wait. Bun 1.5.0 closes the socket with no error, so about one lost import in fifteen stayed
"running" for good. The patch ends the wait on the connection's own `close`. Drop it when the driver
does this itself.

`knip` is an exact devDependency, so `deadcode` and `deadcode:prod` run the locked copy.

## Held versions

- `keyring` stays on 3.x. keyring 4 moves Linux from the C libdbus backend to zbus, and whether it
  reads the master key that 3.x wrote is a data-loss question. Windows and Linux read it in a test;
  macOS was compared by source only, and a wrong read there would cost a user every saved password.
  So the upgrade waits for a test on a Mac.
- `eventsource` stays on 3.x: it carries the renderer's SSE link, and the next line is two majors
  on.
- `windows-core` and `webview2-com` follow the versions that `wry` uses.

`.github/dependabot.yml` ignores version updates for these, and for the exact `pgsql-parser` and
`libpg-query` pins, so no monthly pull request offers them. Security updates still arrive. To move a
held version, do it by hand and change the entry there and here.

`src-tauri/rust-toolchain.toml` pins Rust, and `packaging/linux-build/Dockerfile` installs the same
version. The Tauri dialog and fs plugins set the minimum (1.94). Keep each `@tauri-apps/*` npm
package on the same minor as its crate.

`ssh2` 2.x has no Pageant support.

## The development chain

The gate stays `--production`. It is the graph that ships, the development graph drifts, and
`audit.yml` prints the whole picture beside it as a non-fatal step.

`scripts/lib/release/pngToIco.ts` writes `.ico` files, so the project needs no icon converter
package. `to-ico` was rejected: it pulls `request` and an old `jimp`, both with advisories.

## Advisories ignored by their IDs

`audit:prod` passes one `--ignore` flag for each advisory below, so the gate fails on any other. All
of them sit under `exceljs` 4.4.0, the newest exceljs. A dependency sweep runs `bun audit
--production` without the flags to check whether they can go.

- **GHSA-g3hv-75wg-m249** (moderate): a denial of service in minimatch below 11.0.1 through a glob
  pattern's parts. The path is `exceljs > archiver > archiver-utils > glob@7 > minimatch`. No 3.x or
  5.x version has the fix, and an override to 11 is not safe: `glob@7` reads minimatch 3's internals
  (`set`, `globSet`, `GLOBSTAR`).
- **GHSA-c6wh-w8c3-cv3g** (moderate): glob up to 14.0.5 skips an absolute `ignore` pattern when the
  root path contains braces. It is the same chain. `archiver-utils` calls glob 7's callback API, so
  an override is not safe.
- **GHSA-2756-j7rr-9464** (high): unzipper up to 0.12.3 can write a file outside the target folder
  when it extracts an archive. exceljs requires unzipper in one file,
  `lib/stream/xlsx/workbook-reader.js`, for `unzip.Parse`, which writes no file. Monghoul does not
  use that reader: the import paths call `workbook.xlsx.readFile`, which reads with jszip.

Neither glob advisory is reachable: exceljs calls neither archiver's `.glob(` nor `.directory(`, it
zips buffers it builds, and the patterns are the code's own, never a user's text. An override of
unzipper to 0.12 would change code that the sidecar bundles and never runs. If an import starts to
use `WorkbookReader`, raise the unzipper override past 0.12.3 first.

## Version updates

`.github/dependabot.yml` opens version-update pull requests once a month. Bun, Cargo and the
workflow actions each get one grouped pull request for minor and patch updates, and a major update
gets its own. `ci.yml` runs on pull requests into `main`, so each one gets the gate. Dependabot
alerts need no config. When many packages move at once, judge a failure on a clean tree:
[a verdict from the middle of a sweep](../pitfalls/a-verdict-from-the-middle-of-a-sweep.md) is not one.

## A dependency version is 7 days old before the project takes it

A new release gets a week for a compromise or a bad release to be noticed. These enforce the rule:

- **`bunfig.toml`** sets `minimumReleaseAge = 604800` under `[install]`. `bun install` and
  `bun add` then resolve only versions at least 7 days old, transitive ones included. A version
  already in `bun.lock` stays, so `bun install --frozen-lockfile` is not affected. The
  `@kontsedal/*` packages are not excluded.
- **`.github/dependabot.yml`** sets `cooldown: default-days: 7` for bun, cargo and github-actions.
  A security update is not delayed.
- **`bun run lint:deps-age`** (`scripts/checks/dependency-age.ts`) is the gate, because a setting
  can be bypassed and cargo has no such setting. It reads `bun.lock` and `src-tauri/Cargo.lock`,
  checks the versions that differ from the merge base with `origin/main`, and asks the npm registry
  and crates.io for each publish date. `--all` checks every version. A version it cannot check
  fails, with a message apart from "too young". CI runs it in the `checks` job.

An exception is an entry in `scripts/checks/dependency-age.allow.json`, with a reason and an `until`
date, after which it no longer counts. Use one for a version that fixes a security advisory that
affects Monghoul. `--record-young` writes the entries.
