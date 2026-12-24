---
title: Renderer↔sidecar handshake (port + token discovery)
type: flow
covers:
  - src/renderer/platform/bridge.ts @7f02c949a498
  - src/sidecar/app.ts @ba9512107000
  - src-tauri/src/lib.rs @609f6ddcc735
  - src-tauri/src/sidecar.rs @b9e2cd6ac3d0
  - src-tauri/src/startup.rs @a9497b58d77a
  - src/sidecar/platform/hostLines.ts @32fc4ccbaade
  - src/renderer/main.tsx @ee3a0e6cbe90
  - src/renderer/bootFailure.tsx @65c0b8dd3f24
  - src/renderer/index.html @8cce489eec16
  - src/renderer/features/startupFailure/index.tsx @84130edfe0fc
  - src/renderer/features/startupFailure/startupFailure.view.tsx @0030b3955b2a
  - src/renderer/features/startupFailure/startupFailure.helpers.ts @59a89b3e0f0d
edges:
  - {type: uses, target: ../modules/renderer-utils.md}
  - {type: related, target: ../decisions/sidecar-auth-token.md}
  - {type: related, target: ../flows/sidecar-startup.md}
  - {type: related, target: ../decisions/boot-critical-path.md}
  - {type: related, target: ../modules/tauri-shell.md}
last_verified: 2026-12-23
confidence: high
---

# Renderer↔sidecar handshake (port + token discovery)

The renderer, the React app in the window, calls the sidecar over HTTP. The sidecar is the Bun process
that talks to the databases. It
takes a new port and makes a new token at each start, so the renderer must learn both before its first
call. This page says how, and how the window learns that the start is slow, failed or stopped. Read it
when a window shows no data or a start-up failure screen.

The trap: the line `SERVER_READY` on the sidecar's stdout is a protocol. Any other text printed to
stdout in the sidecar goes to the shell's log, and a changed line leaves the window waiting.

## The handshake

```
sidecar (Bun)                Tauri shell (Rust)           renderer (React)
─────────────                ──────────────────           ─────────────────
generate authToken
 = nanoid(32)
 │
 ▼
Bun.serve({port: 0, ...})
 │  (OS picks port)
 ▼
console.log JSON to stdout:
{ type: 'SERVER_READY',
  port, token, hostSecret }
 │ ─── parsed by Tauri ───►  store token, hostSecret, then port
                              emit("sidecar-ready", port)
                              (after the mutexes are released)
                              expose via Tauri commands:
                                get_server_port
                                get_server_token
                                                          main.tsx bootstrap
                                                            │
                                                            ▼
                                                          initBridge()
                                                          the first of two answers:
                              ─── sidecar-ready ─────────►    listen(...)      ← normally first
                              ◄─── get_server_port ────────   poll @ 100ms     ← fallback
                              ─── port ──►                _baseUrl set
                              ◄─── get_server_token ──────┤
                              ─── token ──►               _authToken set
                                                            │
                                                            ▼
                                                          olas root created
                                                          (fires the boot query
                                                           batch immediately)
```

## Renderer side: `bridge.ts`

`initBridge` takes the first of these that applies:

1. **The URL has `?port=`.** It takes the port, and the token from `?token=`. This serves development tools that open the page in a browser against a sidecar that they started.
2. **The page runs in Tauri** (`__TAURI_INTERNALS__` or `__TAURI__` is on `window`). `waitForSidecar` takes the `sidecar-ready` event or the answer of a `get_server_port` poll every 100 ms, whichever comes first. Then it calls `get_server_token`. The shell stores the token before the port, so the first call normally has it. A guard tries up to 40 times, 25 ms apart.
3. **Neither.** It uses the origin of the page (`window.location.origin`). The sidecar serves no page, so no shipped build uses this.

In Tauri, `initBridge()` rejects with a `StartupFailedError`, and app boot stops, in three cases:

- The host emits `sidecar-failed`, or `get_startup_state` reports a failure. The wait stops at once.
- No port and no `STORE_MIGRATING` line came within 20 seconds. The code is `STARTUP_TIMEOUT`.
- The store migrates and no port came within 10 minutes from the first `STORE_MIGRATING` line
  (`MIGRATION_BOUND_MS`). Later lines do not move the deadline, so the wait has an upper
  bound. The code is `STORE_MIGRATING_TIMEOUT`. The failure carries the `phase` of the last line
  and its backup. In the phase `backup` it carries no backup, because the backup that was in
  progress does not exist yet.

Each poll also calls `get_startup_state`, so a webview that starts during a migration or after a
stop sees it. A poll that answers after the wait settled changes nothing. The first `STORE_MIGRATING` calls the `onMigrating` option one time.

### Why both an event and a poll

A poll alone adds round trips and delay to the start. The event removes both. The poll stays, because
it covers two cases that the event cannot:

- **A webview that starts after the sidecar was ready**, such as a detached window or a reload. The
  event was sent before its listener existed, and the first poll answers at once.
- **A missed event.** The poll then delays the start by milliseconds. Without it the window would wait
  for the 20 seconds of the timeout.

The Rust side sends the event after it releases the locks of the port and the token. A listener that
calls `get_server_port` at once therefore cannot deadlock.

## Sidecar side: `SERVER_READY`

`startApplication` in `src/sidecar/app.ts` does this **after** the HTTP server is listening:

```ts
console.log(serverReadyLine(serverPort, authToken, hostSecret));
// {"type":"SERVER_READY","port":…,"token":…,"hostSecret":…}: the host keeps hostSecret
```

This `console.log` is allowed, because stdout is the channel to the shell. The shell reads stdout line by line and looks for this JSON message.

## Startup lines

The sidecar writes two more JSON lines on the same stdout, through `writeHostLine` in
`src/sidecar/platform/hostLines.ts`. The write is synchronous, because the slow steps block the
process. A pipe that answers `EAGAIN`, or a write that takes no bytes, gets a retry a millisecond
later, up to 2000 times. A write that takes part of the line goes on with the rest.

| Line | When | Fields |
|---|---|---|
| `STORE_MIGRATING` | Before the copy of `monghoul.db`, a new backup, each pending stage and the startup `VACUUM` | `phase` (`copy`, `backup`, `stage`, `vacuum`), `stage`, `backupFile` |
| `STARTUP_FAILED` | In `startApplication().catch`, or in `index.ts` when the app module does not load | `code`, `message`, `backupFile`, `appVersion`, `dataDir` |

A `StoreStartupError` puts its own code and message on `STARTUP_FAILED`. The store code writes
that message with no secret, URI or row value. A stage's own error message goes into the message
of `STORE_STAGE_FAILED`, so the stage contract in `stages/stage.ts` has the same rule. Any other error gets the code `STARTUP_ERROR` and
the fixed message "Monghoul's background service stopped while starting. The log in the data folder
has the details." `backupFile` is relative to the data folder.

The host (`src-tauri/src/startup.rs`) acts on these lines in `handle_line`:

- `parse_store_migrating` accepts a line only with a known `phase`. `parse_startup_failed` accepts
  a line only with a code that is not empty. Every other line goes to the log.
- The host keeps the latest of each in `StartupState` and emits `sidecar-migrating` or
  `sidecar-failed` to the webviews. `get_startup_state` returns the kept state and the data folder,
  for a webview that starts later.
- When the sidecar stdout closes before `SERVER_READY`, `report_exit` emits a failure with the
  code `SIDECAR_EXITED`, unless a `STARTUP_FAILED` line came first. The pure function
  `exit_failure` makes that choice, and `tests.rs` tests it. A spawn that fails does the
  same. The renderer then stops at once instead of at its deadline.
- `open_data_folder` opens the data folder that the host gave the sidecar. The renderer passes no
  path.
- The 15-second log thread logs no error while the store migrates.

## The renderer while it waits, and when startup stops

`main.tsx` calls `initBridge({ onMigrating: showMigrating })`. `showMigrating` shows the boot note
`#boot-note` in `index.html`: "Upgrading your data. This can take a few minutes." The text is in the HTML, so no module has to load for it.

When the boot fails, the last `catch` in `main.tsx` calls `showBootFailure` in
`src/renderer/bootFailure.tsx`. On a `StartupFailedError` it loads `features/startupFailure` with a
dynamic import, so the screen costs the boot nothing. `showStartupFailure` replaces the boot screen with
`StartupFailureView`: the reason, the data folder with an "Open data folder" button, the
backup, and the restore steps. The button shows only in Tauri and when the data folder is known.
The app theme is in the store, which the window cannot read now. The screen therefore follows the
light or dark setting of the system, with the built-in Monghoul Light or Monghoul Dark theme.

`startupFailureText` (`features/startupFailure/startupFailure.helpers.ts`) builds the text from the
code:

- `STORE_STAGE_FAILED` and `STORE_MIGRATING_TIMEOUT`: start again to try again, and the steps
  back to the version that wrote the backup. For a stage that failed, the screen says that it
  was rolled back, so the data is as it was before that step. The stages before it in the same start stay
  committed. A stage that ended the transaction itself gets no such text.
- The steps are chosen by `backupFile` first. `monghoul.db` means a first launch: delete
  `monghoul-v2.db` and its siblings, keep the 1.x files, install 1.14.1. A backup from 2.x: copy it
  over `monghoul-v2.db`. A backup from 1.x or `unknown`: the v2 file is the only copy, so it stays.
  The user moves an orphan `monghoul.db-wal` or `monghoul.db-shm` into `backups/`, then copies the
  backup to `monghoul.db`.
- A timeout in the phase `copy` or `backup` gets no restore steps, because no stage ran and the
  store did not change.
- `STORE_UNKNOWN_STAGE`: a later version upgraded the data. The steps move the newer store into
  `backups/` and restore the backup, and say which work a restore leaves out.
- `STARTUP_TIMEOUT`: a fixed text that names the 20 seconds.
- `SIDECAR_STOPPED`: the title "Monghoul's background service stopped", a fixed text, and "Quit
  Monghoul and start it again." A window gets it only when it opens after the stop.
- Any other code carries its own message, or the fixed text when it has none.

`showPlainFailure` in `bootFailure.tsx` shows any other error, and a failure when the failure screen
module cannot load. It writes the message as text and not as HTML, because a store message names
tables and columns of the user's store. `src/renderer/__tests__/bootFailure.client.test.ts` tests both paths. The
stories are in `src/renderer/stories/startup.stories.tsx`.

## Tauri shell side

The Rust shell (`src-tauri/src/sidecar.rs`, called from `lib.rs::run()`):

- Spawns the sidecar binary as a Tauri sidecar process.
- Listens to sidecar stdout, parses `SERVER_READY` JSON, and passes the startup lines to `startup::handle_line`.
- Accepts only a complete handshake (`parse_server_ready`): a JSON integer port in 1..=65535, and a token and a host secret that are not empty. Other fields are ignored.
- Ignores a malformed `SERVER_READY` line and keeps waiting, so the first complete handshake counts. It logs the field that failed and never the line, which may hold a token. With only malformed lines the renderer reaches its own start-up timeout.
- After the first accepted handshake, `HandshakeGate` drops any later `SERVER_READY` line, complete or not, and any `STORE_MIGRATING` or `STARTUP_FAILED` line. It logs one warning without the line.
- Stores port, token and the host secret in shared state.
- Exposes the Tauri commands `get_server_port`, `get_server_token`, `get_startup_state` and `open_data_folder`.
- When stdout closes, `on_stdout_closed` clears the port, the token and the host secret. It says
  which exit it was (`SidecarExit`): before the handshake, a stop the host asked for, or a stop.
  `kill_sidecar` sets `STOP_REQUESTED` before it closes stdin, so a quit or an update is not a stop.
  `tests_handshake.rs` tests the three cases with no process.

## After the handshake: a sidecar that stops

A sidecar that exits while the app is open, with no stop asked for, gets `report_stopped` in
`startup.rs`. It keeps `SIDECAR_STOPPED` as the startup failure, for a window that opens later, and
emits `sidecar-stopped` to every window. The shell does not start a new sidecar.

In each open window, `initBridge` listens for `sidecar-stopped` before it waits for the port. On
the event, `bridge.ts` drops its token and `bridgeFetch` rejects every later request without
sending it. The tRPC client (`client.ts`), the health probe and the install-channel read all go
through `bridgeFetch`. Therefore no request, and no save that a tab still held, reaches the old port,
which the system may give to another process. `onServerStopped` tells the server health banner, which shows the
stopped state at once and stops its probe loop. Its Restart Monghoul button calls
`platform.relaunch`, which quits the app and starts it again. A reload would find no port, and a
reloaded window shows the `SIDECAR_STOPPED` failure screen.

## Why this shape

- **The system picks the port** (`port: 0`). No fixed port can be taken, and a development build runs beside the installed app.
- **The port and the token come through Tauri commands**, not through a file or an environment variable. The token is therefore never on disk.
- **The deadline moves for a migration.** It is 20 seconds, and a store migration can take minutes. A `STORE_MIGRATING` line moves it to 10 minutes. The copy and the backup are the slow steps, and they grow with the size of the store.

## Failure modes

- **Sidecar stops before `SERVER_READY` and writes `STARTUP_FAILED`** → the host emits `sidecar-failed` → the failure screen shows its code, message and backup at once.
- **Sidecar exits with no line** → the host reports `SIDECAR_EXITED` when stdout closes → the failure screen shows the fixed text at once.
- **Sidecar hangs with no line** → the renderer stops after 20 seconds with `STARTUP_TIMEOUT`.
- **Sidecar prints `SERVER_READY` but Tauri shell isn't listening** (bug in `sidecar.rs`) → the same timeout from the renderer's perspective.
- **Sidecar exits after `SERVER_READY`** → the host clears the port and the token and emits
  `sidecar-stopped` → each window shows the stopped banner and sends nothing more. A window that
  opens later shows the `SIDECAR_STOPPED` failure screen. The host clears the port so that no
  window, also after a reload, calls a dead port.

## Related

- [decisions/sidecar-auth-token](../decisions/sidecar-auth-token.md): why the token exists.
- [flows/sidecar-startup](sidecar-startup.md): what the sidecar does before `SERVER_READY`.
- [modules/renderer-utils](../modules/renderer-utils.md): the helpers beside `bridge.ts`.
- [modules/tauri-shell](../modules/tauri-shell.md): the host's threads and state.
