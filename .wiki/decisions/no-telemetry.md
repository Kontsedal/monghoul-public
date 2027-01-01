---
title: The app has no telemetry, and some columns of it stay in the store
type: decision
covers:
  - src/sidecar/app.ts @1fc9251323d6
  - src/sidecar/platform/storage/appStateTables.ts @177e39e2e43d
  - src/sidecar/workspace/uiState/uiStateRepository.ts @1ee257cec8be
edges:
  - {type: related, target: ../guides/outside-servers.md}
  - {type: tested-by, target: ../../src/sidecar/workspace/uiState/__tests__/launchLifecycle.unit.test.ts}
last_verified: 2027-01-01
confidence: high
---

# The app has no telemetry, and some columns of it stay in the store

The app sends no usage event, no crash report and no device identifier. Version 3.1.0 removed the
code that did. Read this page before you add a count of what people do, or before you drop a column
of `ui_state`. The trap: `telemetry_enabled` looks unused, but an older release that opens the same
store reads it.

## What stays, and why

| Part | Why it stays |
|---|---|
| `ui_state.telemetry_enabled` | Releases before 3.1.0 send telemetry when it is true. Its SQL default is 1, so `UIStateRepository` writes `false` in each new row. |
| `installed_at`, `launch_count`, `session_started_at`, `session_ended_at`, `session_version` | Nothing reads them. Dropping them needs a migration stage, and the store would then not open in an older release. |
| `ui_state.last_version` | `recordVersion` writes it at each start. `storeBackup.ts` names the backup before an upgrade after it. |
| `ui_state.device_id` | A random ID that never leaves the device. The key of passwords from old stores is derived from it, see [password-storage](../modules/password-storage.md). The support details show it. |

## What was rejected

- **Keep it, off by default.** The promise "no telemetry" is easier to check when the code is gone.
- **Drop the columns.** It gains nothing for the user, and it costs the way back to an older release.

## What the app still sends

The update check and the release notes are requests to GitHub. They are not telemetry, and
[outside-servers](../guides/outside-servers.md) lists them with each other call.
