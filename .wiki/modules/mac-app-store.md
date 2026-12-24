---
title: The Mac App Store build
type: module
covers:
  - src/sidecar/dataTransfer/export/partFile.ts @cefe43d9d9be
  - src-tauri/src/mas.rs @273ab92eb546
  - src-tauri/src/bookmarks.rs @f319cd53567b
  - src-tauri/src/dialog_grant.rs @d8d26fdfba8b
  - src-tauri/src/secret_key.rs @c5158bac2e77
  - src-tauri/src/lib.rs @609f6ddcc735
  - src-tauri/src/tests_mas.rs @a92b53300aa6
  - src-tauri/entitlements/mas.app.plist @c3d328a95e58
  - src-tauri/entitlements/mas.sidecar.plist @c89af0cd7c5f
  - src-tauri/tauri.appstore.conf.json @487baf1318e7
  - src/shared/installChannel.ts @8d81ea9e8c1d
  - src/renderer/features/modals/system/connectionModal/sqlite/sqliteForm.controller.ts @435771ba058d
  - scripts/release/mas-pack.ts @3ed5b58e3332
  - scripts/release/mas-icu.ts @5b9151e763a4
edges:
  - {type: part-of, target: tauri-shell.md}
  - {type: related, target: ../flows/dialog-grant.md}
  - {type: related, target: ../decisions/secrets-key-in-os-keychain.md}
  - {type: related, target: sqlite.md}
last_verified: 2026-12-23
confidence: high
---

# The Mac App Store build

The Mac App Store delivers its own build of Monghoul. It comes from the same source with the cargo
feature `mas`, and it runs in the App Sandbox of macOS, which limits the files that an app can open.
Read this page when you change a file dialog, a path that a connection saves, or the store package.

The trap: a picked file opens in the store build until the app quits, and then no longer. A new
feature that saves a path must keep a bookmark of it, and the website build does not show the fault.

## What differs from the website build

| Part | In the store build |
|---|---|
| Updates | The store delivers them. The build has no updater plugin: `mas.rs` refuses to compile with the feature `self-update`. The host sets `MONGHOUL_INSTALL_CHANNEL=macappstore`, and the window then shows no update action. |
| One running copy | It has no single-instance plugin (`with_single_instance` in `lib.rs`), because the sandbox refuses the plugin's socket in `/tmp`. macOS keeps one copy of an app without it. |
| The secrets key | It has its own keychain account, `db-secret-key-macappstore`. The reason is on [secrets-key-in-os-keychain](../decisions/secrets-key-in-os-keychain.md#the-mac-app-store-build-has-its-own-key). |
| Files | The sandbox opens only what the user picked in a dialog. The next two sections cover it. |
| Exports | The part file of an export is in the temp folder, because the sandbox refuses a new file beside the picked one (`partPathOf`, `movePart`). |

The sidecar and the SQLite host that it starts run in the sandbox of the app
(`com.apple.security.inherit`), so they get the access that a dialog gives.

## The folder of a SQLite file

A dialog gives the app the picked file only. SQLite also makes `-journal`, or `-wal` and `-shm`, next
to the database. The sandbox refuses those, and the connection fails with "unable to open database
file". The app therefore asks for the folder too.

- **`dialog_folder_access(path)`** in `dialog_grant.rs` answers `granted`, `cancelled` or
  `other-folder`. In the sandbox it shows a folder dialog at the folder of the file, with a message
  that says why, and the user confirms with Open. Outside the sandbox (no
  `APP_SANDBOX_CONTAINER_ID`) it answers `granted` and shows nothing.
- **It issues no grant.** A [dialog grant](../flows/dialog-grant.md) is the sidecar's own check, and
  the sidecar opens the file with the grant of the file. The folder dialog is for the operating
  system, and its access covers the whole app.
- **The SQLite form asks after Open file and after New file** (`allowFolder` in
  `sqliteForm.controller.ts`). It keeps the file only on `granted`. Otherwise the file field names the
  folder to allow (`other-folder`), or asks the user to pick the file again (`cancelled`).

## Bookmarks keep the access after a restart

The access from a dialog ends when the app quits. A saved connection keeps paths: the folder of a
SQLite file, and its credential files, such as an SSH key. `bookmarks.rs` keeps a security-scoped
bookmark of each one, which macOS accepts at the next start.

- **When.** `dialog_folder_access` keeps one for an allowed folder, and `dialog_open_path` keeps one for
  a credential file. Both do it only in the sandbox. The dialogs that answer a grant keep none,
  because an export or an import uses its file once.
- **Where.** `bookmarks.json` in the app data folder, as `{ version: 1, bookmarks: [{ path, data }] }`
  with the data in base64. A new bookmark of a path replaces the old one. Past `MAX_BOOKMARKS` (200)
  the oldest goes. A file that is not JSON, or has another version, holds no bookmarks.
- **At start.** `restore` runs in `setup`, before `spawn_sidecar`. It opens each bookmark, and makes new
  data for one that macOS calls stale. A bookmark that does not open stays in the file, because its
  disk may only be unmounted. The log has counts and no path.
- **Not covered.** A path that the user types, such as `tlsCAFile` in a connection string, went through
  no dialog. The sandbox refuses it.

Only the `mas` feature builds the bookmark code and links `objc2` and `objc2-foundation`. In every
other build `remember` and `restore` do nothing.

## Build and sign the package

`bun run release:mas` runs `mas-pack.ts` on a Mac. Its header lists the steps, the certificates and
the options. These facts explain its shape:

- **Tauri does not sign the app.** Its bundler would give the sidecar the entitlements of the app, and a
  helper that inherits the sandbox may carry only `app-sandbox` and `inherit`.
- **The sidecar needs a patched Bun runtime.** App Review refuses the system library `libicucore`, which
  Bun links on macOS. Run `mas-icu.ts` first: it makes the runtime and the ICU library that replaces
  it.
- **`--local` makes a sandboxed app without the store certificates**, signed with a Developer ID. Use it
  to try a change in the sandbox.

## How to change the common things

- **Save a new path of a picked file.** Pick it with `dialog_open_path`, which keeps the bookmark, or
  call `bookmarks::remember` in the new command.
- **Change something for this build only.** Use `#[cfg(feature = "mas")]`. The Rust tests of the store
  helpers are in `src-tauri/src/tests_mas.rs`.

## When it fails

- "A saved SQLite connection or SSH key fails after a restart": read `bookmarks.json` in the app data
  folder of the container, and the host log line "Opened N of M bookmarks".

## Related

- [tauri-shell](tauri-shell.md): the shell that every build shares
- [dialog-grant](../flows/dialog-grant.md): how a picked path reaches the sidecar
- [sqlite](sqlite.md): the engine that writes files beside its database
