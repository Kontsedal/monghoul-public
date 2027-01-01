---
title: The shipped sidecar reads the version from its build, not from the environment
type: pitfall
covers:
  - scripts/release/build-server.ts @766498b87515
  - .github/workflows/release.yml @1199cf3505cd
edges:
  - {type: related, target: ../modules/sidecar-bootstrap.md}
last_verified: 2027-01-01
confidence: high
---

# The shipped sidecar reads the version from its build, not from the environment

Read this page before you add a value that a shipped sidecar needs. `bun build --compile` in
`scripts/release/build-server.ts` inlines each `--define` as a string literal, so setting the same
name in the environment at launch does nothing.

## What is baked

- `process.env.NODE_ENV`, always `production`.
- `__APP_VERSION__`, from `package.json`.

No secret and no key is baked, and the sidecar build reads no variable for one. An official build and
your own build therefore hold the same code.

## Baked, or read at launch

- A wrong baked value needs a new release. A setting that a user or a developer can change belongs in
  `ui_state`, or in a variable that the sidecar reads at launch.
- The Tauri shell passes the `MONGHOUL_*` variables at each launch. They are not baked. The list is in
  [tauri-shell](../modules/tauri-shell.md).
- A baked value is readable by anyone who has the binary, so never bake a secret.

## If you must bake a variable

Add its `--define` in `build-server.ts` and the same name in the `env:` block of the "Build, sign and
smoke-test" step in `.github/workflows/release.yml`. Neither file can see the other, and a name that
is missing from the workflow gives a successful build with a dead feature. Make the build exit
non-zero when the value is missing and `--release` is set.
