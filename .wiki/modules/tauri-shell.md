---
title: Tauri Rust shell (src-tauri/)
type: module
covers:
  - src-tauri/src/lib.rs @609f6ddcc735
  - src-tauri/src/sidecar.rs @b9e2cd6ac3d0
  - src-tauri/src/msix.rs @f5cecdfa8809
  - src-tauri/src/dialog_grant.rs @d8d26fdfba8b
  - src-tauri/src/autofill.rs @4d07cdefd92d
  - src-tauri/src/main.rs @d0fc04304fa9
  - src-tauri/src/secret_key.rs @c5158bac2e77
  - src-tauri/src/startup.rs @a9497b58d77a
edges:
  - {type: uses, target: sidecar-bootstrap.md}
  - {type: related, target: ../flows/renderer-sidecar-handshake.md}
  - {type: related, target: telemetry.md}
  - {type: related, target: ../pitfalls/windows-zombie-children.md}
  - {type: related, target: password-storage.md}
  - {type: related, target: mac-app-store.md}
  - {type: related, target: ../flows/dialog-grant.md}
last_verified: 2026-12-23
confidence: high
---

# Tauri Rust shell (`src-tauri/`)

The shell is the native program that a user starts. Tauri is the Rust framework that shows a web page
as a desktop window. The shell opens that window and starts the sidecar, the Bun process that talks to
the databases. It also does what a web page cannot: file dialogs, the keychain, updates and one
running copy. Read this page when the app does not start or stop cleanly, or before you change Rust code.

The trap: the port, the token and the host secret live only as long as the sidecar. When its stdout
closes, the shell clears all three. It does not start a second sidecar.

## Where the code is

The files are in `src-tauri/src/`.

| File | What it holds |
|---|---|
| `main.rs` | Calls `run()` in `lib.rs`. |
| `lib.rs` | `run()`: the plugins, the managed state, the commands and `setup`. Also the device fingerprint, the log directory and the deep links. |
| `sidecar.rs` | The start of the sidecar, the `SERVER_READY` line, the forwarding of its log, the Windows job object and the stop. |
| `startup.rs` | The lines before `SERVER_READY` (`STORE_MIGRATING`, `STARTUP_FAILED`), and a sidecar that exits before or after it. |
| `dialog_grant.rs` | The dialog commands, the host secret and the grant request to the sidecar. See [dialog-grant](../flows/dialog-grant.md). |
| `secret_key.rs` | The key of the stored passwords, in the OS keychain. See [password-storage](password-storage.md). |
| `msix.rs` | The Microsoft Store package. `in_package` turns the updater and the run-time `monghoul:` registration off, and `package_data_dir` gives the package's own folder. |
| `mas.rs`, `bookmarks.rs` | The [Mac App Store build](mac-app-store.md). |
| `autofill.rs` | A plugin that turns the form autofill and password saving of WebView2 off, on Windows only. Chromium can fill a field that says `autocomplete="off"`, so the renderer's attribute is not enough there. `tests/rules/renderer/fieldAutocomplete.client.test.ts` holds the renderer's side. |

## What the renderer can call

| Command | What it answers |
|---|---|
| `get_server_port` | The port, or `null` before `SERVER_READY`. `bridge.ts` polls it. |
| `get_server_token` | The token, which the shell stores before the port. |
| `get_startup_state` | The latest migration line, the failure and the data folder. `bridge.ts` reads it on each poll, so a window that starts late still sees a migration or a stop. |
| `open_data_folder` | Opens the data folder from the startup failure screen. It takes no path. |
| `dialog_open`, `dialog_save`, `dialog_directory` | Show a dialog on the calling window and answer `{ path, grant }`, or `null` for a cancel. The purposes are `read`, `write` and `directory`. |
| `dialog_open_path` | Shows an open dialog for a credential file. It answers the path and issues no grant. |
| `dialog_folder_access` | The access of the macOS sandbox to the folder of a SQLite file. Outside the sandbox it answers `granted` and shows nothing. |

The shell sends these events to the renderer:

| Event | When |
|---|---|
| `sidecar-ready` | `SERVER_READY` arrived. It carries the port. |
| `sidecar-migrating` | A `STORE_MIGRATING` line arrived. |
| `sidecar-failed` | A `STARTUP_FAILED` line arrived. It carries `SIDECAR_EXITED` when the start failed or stdout closed with no such line. |
| `sidecar-stopped` | Stdout closed after `SERVER_READY`, and `kill_sidecar` did not ask for it. `get_startup_state` then answers `SIDECAR_STOPPED`. |

[renderer-sidecar-handshake](../flows/renderer-sidecar-handshake.md) says how the renderer uses them.

## The state it holds

| State | What it holds |
|---|---|
| `ServerPort`, `ServerToken` | From `SERVER_READY`, until stdout closes. |
| `ServerProcess` | The sidecar's process, for the stop. |
| `StartupState` | What `get_startup_state` answers. |
| `HostSecret` | The secret of the sidecar's `/host/` routes, from `SERVER_READY`. No command answers it. The three dialog commands that issue a grant send it in a header. |

## The plugins

| Plugin | Why |
|---|---|
| `tauri_plugin_log` | Writes `sidecar.log` in the log directory of the system. |
| `tauri_plugin_opener` | Opens a URL in the browser, such as the page of an OIDC sign-in. |
| `tauri_plugin_dialog` | The file and folder dialogs. |
| `tauri_plugin_updater` | The app's own updates. Only a build with the feature `self-update` has it. |
| `tauri_plugin_process` | The restart of the app: after an update, or from the banner of a stopped sidecar. |
| `tauri_plugin_deep_link` | The `monghoul://` scheme. |
| `tauri_plugin_single_instance` | One running copy. A second start focuses the window. The Mac App Store build does not have it. |

## The start of the sidecar

`spawn_sidecar` runs the sidecar:

- **In development** it runs `bun run src/sidecar/index.ts` in the project root.
- **In a release** it runs the binary `server` beside the app (`server.exe` on Windows), which
  `scripts/release/build-server.ts` builds.

### A debug build has its own data folder

`dev_data_dir()` adds `-dev` to the data folder in a debug build. The app has one bundle identifier, so
without the suffix a debug build and the installed app would share one store. Three things would then
go wrong:

- The debug build takes its key from a file and the release build from the keychain. The second of them
  to run could not read the passwords that the first one saved.
- A branch that adds a migration stage would run it on the user's real store. The installed app would
  then stop with `STORE_UNKNOWN_STAGE`.
- Test connections and tabs would appear in the workspace that the developer works in.

The log directory of the shell is still shared, because the log plugin finds it before
`spawn_sidecar` runs. [run-and-debug](../guides/run-and-debug.md#where-the-logs-are) lists each folder.

### The Microsoft Store package has its own data folder

Inside an MSIX package, Windows changes an existing file under AppData in place, but puts a new file in
a private folder. A store shared with a website install would split: the database in the shared folder
and a new `-wal` file in the private one. The Store refuses the capability that turns this off
(`unvirtualizedResources`).

Inside a package, `msix::package_data_dir` therefore returns
`%LOCALAPPDATA%\Packages\<family name>\LocalState`. The sidecar gets it as `MONGHOUL_DATA_DIR`, and the
log goes to its `logs` folder. `run` also sets `WEBVIEW2_USER_DATA_FOLDER` to it before Tauri starts a
window, because WebView2 reads that variable first. Outside a package the function returns `None` and
nothing changes.

### The environment of the sidecar

| Variable | What it carries |
|---|---|
| `MONGHOUL_DATA_DIR` | The data folder. `paths.ts` in the sidecar takes it before its own default. |
| `DEVICE_FINGERPRINT` | The first 32 hex characters of the SHA-256 of the machine ID (`machine_uid`). It is absent when the lookup fails or reads only white space, and telemetry then uses the random `ui_state.device_id`. `src-tauri/src/tests.rs` pins the value, because a change makes each device look new. See [telemetry](telemetry.md). |
| `MONGHOUL_SECRET_KEY` | The key of the stored passwords, in base64. It is absent when the keychain cannot be read. A debug build uses a key in a `0600` file instead, because its signature changes with each build and macOS would ask each time. |
| `MONGHOUL_SECRET_KEY_SOURCE` | `keychain` or `devfile`. |
| `MONGHOUL_INSTALL_CHANNEL` | `msstore` or `macappstore` in a store build, so the app does not update itself. |
| `MONGHOUL_SHUTDOWN_GRACE_MS` | How long the shell waits at a stop. |

The sidecar deletes the two key variables at import, before a worker can copy them. See
[password-storage](password-storage.md#how-the-key-reaches-the-sidecar).

### What reads the sidecar's output

Three threads run beside the sidecar:

1. **stderr.** A debug build logs each line at info, and a release logs it as a warning. The sidecar
   writes its log lines there only with `NODE_ENV=development`
   ([run-and-debug](../guides/run-and-debug.md#get-more-detail)).
2. **stdout.** The thread looks for the `SERVER_READY` line and stores the token, the port and the host
   secret. `startup::handle_line` takes the `STORE_MIGRATING` and `STARTUP_FAILED` lines. Any other
   line goes to `log_sidecar_stdout`. When stdout closes, `on_stdout_closed` clears the three values.
   It reports an exit before `SERVER_READY` (`report_exit`), and a stop after it (`report_stopped`).
   A stop that `kill_sidecar` asked for is not reported (`STOP_REQUESTED`).
3. **The startup watch.** After 15 seconds it logs an error when there is no port, no migration and no
   failure. It stops nothing. `bridge.ts` ends the wait and shows the failure screen.

`log_sidecar_stdout` reads a line as a pino record and keeps its level. `fatal` becomes an error, and a
line that is not JSON goes out at info. `format_pino_message` writes the message and the simple context
fields. It leaves out nested values and cuts a text over 80 characters.

## The log file

- **The target list is replaced, not extended.** The default list of the log plugin also writes
  `<product>.log`. With `target()` in place of `targets()`, each line would go into two files, and only
  the named one would get its file mode.
- **The mode is set again every 30 seconds** (`spawn_log_sweep`, `LOG_SWEEP_INTERVAL`). At
  40 KB the plugin deletes the file and starts a new one with the default mode, which other accounts on
  a Mac can read. The sweep sets `0600`. The folder is `0700`, which is the lasting protection.
- **Rejected: a process umask of `0o077`.** The sidecar inherits it, so it would also change the mode
  of each file that a user exports.

## The stop of the sidecar

`kill_sidecar` closes the sidecar's stdin, which starts `gracefulShutdown` there. It waits at most
`SHUTDOWN_GRACE` (1.5 seconds), then ends the process. The sidecar's own deadline is 300 ms shorter, so a
slow close writes its timeout to the log first. A kill loses no committed write of the store.

Two paths call it:

- `RunEvent::Exit`, when the app quits.
- `SidecarExitGuard`, a Tauri resource whose drop calls it. An update can end the app with no
  `RunEvent::Exit`: on Windows the updater calls `process::exit(0)`.

When the shell crashes, neither runs. Two other layers then stop the sidecar. On Windows the sidecar is in a
job object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), and the shell never closes the handle, so Windows
ends the job when the shell is gone. The sidecar also checks every 5 seconds that its parent is alive,
and stops when it is not. That check is not reliable on Windows, so the job object is needed there. See [windows-zombie-children](../pitfalls/windows-zombie-children.md).

## Deep links

A `monghoul://` link brings the app to the front and does nothing else. The renderer gets no link.

- On Windows, `setup` registers the scheme with `app.deep_link().register("monghoul")`. The Store
  package declares it in its manifest.
- A second start through a link runs the single-instance callback, which logs the number of arguments
  and focuses the main window.
- On macOS and Linux a link can reach the running copy as `deep-link://new-url`. The shell logs it.
  `redact_deep_link` first cuts the text from the first `?`, because a link of an earlier version could
  hold a licence key.

## When it fails

- **The sidecar does not start in development.** The shell runs `bun` from the project root. Check
  that `bun` is on the PATH.
- **There is no console for the sidecar on Windows.** The shell starts it with `CREATE_NO_WINDOW`. Read
  [`sidecar.log`](../guides/run-and-debug.md#where-the-logs-are).
- **A sidecar stays after a crash.** On Windows, look for the messages of `assign_process_to_job` in the
  log.

## How to change the common things

- **Add a command.** Write it in the file of its subject and add it to `generate_handler!` in `lib.rs`.
  A command that answers a picked file must answer a grant.
- **Pass a value to the sidecar.** Set it in `spawn_sidecar`. For a secret, delete the variable in the
  sidecar at import, as `secretKeyEnv.ts` does.
- **Change Rust code.** The tests are `tests.rs`, `tests_handshake.rs` and `tests_mas.rs`.

## Related

- [sidecar-bootstrap](sidecar-bootstrap.md): the other side of the start
- [sidecar-startup](../flows/sidecar-startup.md): what the sidecar does before `SERVER_READY`
- [telemetry](telemetry.md): where the fingerprint goes
