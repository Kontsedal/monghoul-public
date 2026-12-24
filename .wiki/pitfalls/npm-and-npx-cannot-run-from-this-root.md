---
title: npm and npx cannot run from this repo root
type: pitfall
covers:
  - package.json @f017eefb2a7e
  - scripts/release/build-server.ts @feb72eb60d07
edges:
  - {type: documented-in, target: ../guides/releasing.md}
  - {type: related, target: env-vars-baked-at-compile-time.md}
  - {type: related, target: ../decisions/dependency-overrides.md}
last_verified: 2026-12-24
confidence: high
---

# npm and npx cannot run from this repo root

Use `bun` and `bunx` in this repo. `npm install` and `npx` from this directory exit 1, whatever
package you ask for:

```
npm error code EOVERRIDE
npm error Override for zod@^4.6.7 conflicts with direct dependency
```

The cause is that the text of the `zod` override differs from the spec of the direct dependency.
`package.json` has `4.6.7` under `overrides` and `^4.6.7` under `dependencies`. npm requires the
two texts to match for a direct dependency, even when both name the same version. npm checks the
override block before it does anything else, so the failure has nothing to do with the package on
the command line. Bun is the package manager here and accepts the block. npm is not used for
installs.

The version in the error is the one in `dependencies`. The override is deliberate and stays: without
it the graph can carry a second zod for `@modelcontextprotocol/sdk`, which also accepts v3
([dependency-overrides](../decisions/dependency-overrides.md)). A zod bump changes only the numbers.
`npx` installs through npm, so it fails too.

## Reach for `bunx`, not `npx`

Anything this repo runs (a script, an MCP server configuration, a one-off) must use `bunx`. With
`npx`, an MCP server started from this root reports only `-32000: Connection closed`, because the
EOVERRIDE line goes to npm's stderr, which an MCP client does not show. Start it with `bunx` or a
globally installed binary. A build step that runs `npm install` fails the same way.

## `bunx` is not always the answer either

`bunx rcedit` fails with `could not determine executable to run for package rcedit`, because the
npm `rcedit` package declares no `bin`. It exports a JS function and carries the Windows binary in
its own `bin/` directory, so there is no `node_modules/.bin/rcedit` to look for.

So `rcedit` is a devDependency, and `patchWindowsPE` in `scripts/release/build-server.ts` calls its
JS API. That also patches a cross-compiled `win-x64` target from macOS, because the package runs
its bundled exe through Wine. Without the patch the sidecar ships with Bun's own PE metadata.

Before you add a build-time dependency, check whether the package has a `bin`.
