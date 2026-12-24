---
title: Sidecar env vars are baked at compile time, so setting one at run time does nothing
type: pitfall
covers:
  - scripts/release/build-server.ts @feb72eb60d07
  - src/sidecar/app.ts @ba9512107000
  - .github/workflows/release.yml @3dc8a0350693
edges:
  - {type: documented-in, target: ../../AGENTS.md}
last_verified: 2026-12-22
confidence: high
---

# Sidecar env vars are baked at compile time, so setting a baked one at run time does nothing

Read this page before you add an environment variable that a shipped sidecar needs. The sidecar is
compiled with `bun build --compile --target=<bun-target> ...` (`scripts/release/build-server.ts`), and the environment variables in its `envKeys` list are inlined into the bundle at build time via `--define`. References to those vars in the bundled code become string literals.

## The baked var

```
MIXPANEL_TOKEN
```

`envKeys` holds this one name. A harness build (`--postgresql-harness`, `--clickhouse-harness`, `--redis-harness`) bakes no key.

`scripts/release/build-server.ts` also defines `process.env.NODE_ENV='production'` and `__APP_VERSION__` (from `package.json`).

If a baked var is missing from the build environment, the script logs `⚠️  <KEY> not set in environment` and continues. The binary then has no baked value, so the code reads the variable from the environment at run time. For `MIXPANEL_TOKEN` that is a supported build: a sidecar with no token sends no telemetry.

## Two define forms per var

The build script emits two defines per var. Bun 1.5.0 replaces a `process.env` read in dot or in bracket notation:

```ts
--define process.env.MIXPANEL_TOKEN="..."     // the environment form
--define __MIXPANEL_TOKEN__="..."             // global form
```

`src/sidecar/app.ts` consumes the global form when it builds the `TelemetryService`. It reads `__MIXPANEL_TOKEN__` behind a `typeof` check, then falls back to `process.env['MIXPANEL_TOKEN']` for dev mode, then to `''`.

## Why it matters

- In a build with a baked token, setting `MIXPANEL_TOKEN=...` in the shell at app launch does nothing.
  A build made without the token still reads the variable at launch.
- A value that is wrong in a shipped binary cannot be changed by an env var at runtime. Changing it requires a rebuild and a new release of the desktop app.

## How to apply

- Treat baked vars as "shipped values": changing them means a new build.
- For local dev: run `bun run scripts/release/build-server.ts` with the right `.env`, dev or prod.
  `.env.dev` and `.env.prod` are not in git, because they hold real secrets. Copy `.env.example`
  and fill it in. `bun run env:dev` or `bun run env:prod` generates `.env` from them. All three are
  ignored by git.
- For runtime-configurable behavior (theme, telemetry opt-in, etc.) use the `ui_state` table or the
  workspace state in the app's store, not env vars.
- The Tauri Rust shell passes `DEVICE_FINGERPRINT` to the sidecar as a *runtime* env var (machine-derived per launch). Don't confuse that with baked vars.

## How to verify

- A plain `bun run build:server` and a release build both print `⚠️  <KEY> not set` for a missing key and go on.
- Open the shipped binary and grep for a known baked value (it's there as a string).
- If a release build sends no telemetry, check that the variable was set when `build-server.ts` ran.

## Keep the key list and the workflow in step

`envKeys` in `scripts/release/build-server.ts` and the `env:` block of the "Build, sign and
smoke-test" step in `.github/workflows/release.yml` must name the same keys. Neither file can see
the other. A key missing from the workflow gives a successful build, one `console.warn`, and a
dead feature in the binary. A local build does not reproduce it, because it loads an env file.

`MIXPANEL_TOKEN`, the one key, is optional, so the script requires none. If you add a key that a
shipped binary cannot do without, make the build exit non-zero when it is missing. Key that check
off `--release`, which every release entry point passes (`scripts/release/release-build.ts` and
`scripts/release/mas-pack.ts`), not off `CI` alone, or the local release path ships without it.
