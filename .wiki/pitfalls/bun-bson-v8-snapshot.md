---
title: bunV8Shim.ts runs first, as a guard against bson's v8 probe on an older Bun
type: pitfall
covers:
  - src/sidecar/bunV8Shim.ts @5160a81cc227
  - src/sidecar/index.ts @853d6568a940
  - bunfig.toml @94f3b9637c0a
edges:
  - {type: related, target: bun-dns-srv-lookups.md}
last_verified: 2026-12-22
confidence: high
---

# `bunV8Shim.ts` runs first: a guard against bson's v8 probe on an older Bun

This cannot happen on the Bun that the repository pins. Bun 1.4.0 fixed the call, and the installed
`bson` also catches the throw. `src/sidecar/bunV8Shim.ts` stays as a guard against a downgrade of
either one, so keep it the first import of the sidecar. The rest of this page says what it guards
against.

`mongodb` pulls in `bson`, whose `ObjectId` has a **static initializer block** that
runs at `import 'mongodb'` time and calls `v8.startupSnapshot.isBuildingSnapshot` through
`process.getBuiltinModule('v8')`.

Bun before 1.4.0 **defines** `v8.startupSnapshot.isBuildingSnapshot` but **throws** when it is
called:

```
NotImplementedError: node:v8 isBuildingSnapshot is not yet implemented in Bun.
 code: "ERR_NOT_IMPLEMENTED"
```

`bson@7.3.4`, the version in `bun.lock`, wraps the lookup and the call in `try`/`catch`, so the throw stays inside the block. A `bson` that
guards the call with `?.()` alone, as `7.3.1` does, only guards against the method being *absent*,
not against it *throwing*. The static block then throws during module evaluation and the entire
sidecar dies before `SERVER_READY`:

```
[sidecar][ERROR] Sidecar process exited before SERVER_READY was received
```

## The fix

`src/sidecar/bunV8Shim.ts` patches the **same singleton** bson reads
(`process.getBuiltinModule('v8')`), replacing the throwing stub with `() => false`.
Bun never runs inside a V8 startup snapshot, so that is the correct answer. It
patches only when the call throws. From Bun 1.4.0 on, the call returns `false`, so the patch does
not fire.

The shim must run **before any `mongodb`/`bson` import**. Two wiring points cover
every runtime:

- **App (dev `bun run src/sidecar/index.ts` + compiled prod binary):** it is the
  first import in `src/sidecar/index.ts`, ahead of the dynamic `import('./app')`
  that transitively loads mongodb. A `bunfig.toml` preload does not cover the compiled binary:
  `scripts/release/build-server.ts` builds it with `--no-compile-autoload-bunfig`, so it reads no
  `bunfig.toml`. That is why the entry import is
  needed.
- **Tests (`bun test`):** it is the **first** entry in the `[test] preload` list
  in `bunfig.toml`, ahead of `tests/setup.ts`, so it patches v8 before any
  test file imports the mongo service.

Same shape as [bun-dns-srv-lookups](bun-dns-srv-lookups.md): a Bun incompatibility
fixed by a side-effecting module that must be imported first.
