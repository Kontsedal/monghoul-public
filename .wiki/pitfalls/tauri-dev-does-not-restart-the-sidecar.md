---
title: '`tauri dev` hot-reloads the renderer and never restarts the sidecar'
type: pitfall
covers:
  - src-tauri/src/sidecar.rs @b9e2cd6ac3d0
  - src-tauri/tauri.conf.json @0347d34e3322
  - package.json @f017eefb2a7e
edges:
  - {type: related, target: ../decisions/tab-strip-signal-channels.md}
  - {type: related, target: env-vars-baked-at-compile-time.md}
  - {type: documented-in, target: ../guides/testing-packaged.md}
last_verified: 2026-12-24
confidence: high
---

# `tauri dev` hot-reloads the renderer and never restarts the sidecar

After a change in `src/sidecar/` or `src/shared/`, stop `bun run dev` and start it again. `bun run
dev` is `tauri dev`. Its `beforeDevCommand` is `bun run dev:renderer`, which is Vite and nothing
else. In a debug build, `spawn_sidecar` in `src-tauri/src/sidecar.rs` runs the sidecar from source:
`bun run src/sidecar/index.ts`, from the project root. It starts that process once, when the app
starts, and nothing watches `src/sidecar/` or `src/shared/`.

So in a running `bun run dev`:

- **A change in `src/renderer/` is live within a second**, through Vite hot reload.
- **A change in `src/sidecar/` reaches nothing** until you stop `bun run dev` and start it again.
- **A change in `src/shared/` is half live.** The renderer gets it at once, and the sidecar gets it
  at the restart.

`bun run build:server` does not help here. `spawn_sidecar` branches on `cfg!(debug_assertions)`:
a debug build runs the source, and only a release build runs the compiled `server` binary from
beside its own executable.

## What it looks like when it bites

The failure is a half-applied feature, and it looks like an inverted or ignored behaviour in the UI.

For example, a new parameter goes through renderer, router and model. The renderer's optimistic
patch uses it at once. The running sidecar is older, its Zod input schema has no such key, and Zod
strips an unknown key without an error. The server does the old thing, and the
`workspace:invalidate` that follows redraws it. The user sees a flicker and a wrong answer from
code that is correct, while every unit test passes.

Any optimistic write has this shape. The client half is live and the server half is old. The
UI shows the new behaviour for one frame and the old behaviour after it. That reads as a bug in the
new code, not as an old process.

## What to do

- **After a change in `src/sidecar/` or `src/shared/`**, stop `bun run dev` and start it again. No
  build is needed.
- **To test the compiled binary**, run `bun run build:server`, then `bun run smoke:packaged`. Only
  a release build runs that binary, so `bun run dev` cannot show a fault that is in the binary
  alone. See [testing-packaged](../guides/testing-packaged.md), "The packaged sidecar, which is not a suite either".

The test suites are not affected: `bun run test:unit` and the integration suites start the
sidecar code themselves. That is why this stays hidden until someone drives the real app.

## Related

[run-and-debug](../guides/run-and-debug.md) covers the first run on a fresh clone, the logs and the
development store.

[env-vars-baked-at-compile-time](env-vars-baked-at-compile-time.md) is about the values
`build-server.ts` bakes into the compiled binary, which a release build runs.
