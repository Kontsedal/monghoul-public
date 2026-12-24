---
title: SQLite on macOS 27 refuses VACUUM INTO an existing empty file
type: pitfall
covers:
  - src/sidecar/platform/storage/vacuumInto.ts @95c4562b61d7
  - src/sidecar/platform/storage/storeStartup.ts @1eea040facd2
  - src/sidecar/platform/storage/storeBackup.ts @645620028e93
edges:
  - {type: related, target: ../modules/storage.md}
last_verified: 2026-12-22
confidence: high
---

# SQLite on macOS 27 refuses `VACUUM INTO` an existing empty file

Monghoul copies its own store with `VACUUM INTO`, before an upgrade and at the first 2.x launch. Do
not create the target file before that call. The SQLite documentation says that the target of
`VACUUM INTO` must not exist or must be an empty file. The SQLite library that macOS 27 ships
(3.54.0) refuses an empty file too, with "output file already exists". Bun uses the system library
on macOS, so `bun:sqlite` has the same behaviour there. Linux and Windows builds of Bun bundle their
own SQLite, which accepts the empty file.

A copy that first makes an empty owner-only file with `openSync(path, 'wx', 0o600)` stops the launch
on macOS 27 with "Monghoul could not copy monghoul.db (output file already exists)". The backup
before an upgrade fails the same way. CI runs the store tests on Linux, so CI does not see it.

Call `vacuumInto`, which lets SQLite create the file under a umask of 077, so the file is owner-only
from its first byte. `storeProgress.unit.test.ts` checks that the `.partial` file does not exist
when the copy starts, on every platform.
