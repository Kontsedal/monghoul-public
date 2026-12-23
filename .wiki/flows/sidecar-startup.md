---
title: Sidecar startup (boot to SERVER_READY)
type: flow
covers:
  - src/sidecar/index.ts @853d6568a940
  - src/sidecar/app.ts @ba9512107000
  - src/sidecar/platform/hostLines.ts @32fc4ccbaade
  - src/sidecar/platform/httpServer.ts @98f0486ac5ef
  - src/sidecar/platform/hostWatch.ts @c2d1db798bc5
edges:
  - {type: uses, target: ../modules/sidecar-bootstrap.md}
  - {type: uses, target: ../modules/api-composition.md}
  - {type: related, target: ../decisions/sidecar-auth-token.md}
  - {type: related, target: ../decisions/boot-critical-path.md}
  - {type: related, target: renderer-sidecar-handshake.md}
last_verified: 2026-12-22
confidence: high
---

# Sidecar startup (boot to `SERVER_READY`)

The sidecar is the Bun process that talks to the databases. The Tauri shell starts it, and the window
can do nothing until it answers. This page follows the start, from the spawn to the line `SERVER_READY`
and the work after it. Read it when the app does not start, or before you add a step to the start.

The trap: every step before `SERVER_READY` delays the first frame of the window. Put work that the
window does not wait for after that line.

## Phases

1. **Process spawn (Rust shell).** Tauri starts the compiled binary and passes the data folder, the key of the stored passwords and the device fingerprint in the environment. The list is in [modules/tauri-shell](../modules/tauri-shell.md#the-environment-of-the-sidecar).

2. **`src/sidecar/index.ts` dispatches.** A SQLite host process (`MONGHOUL_SQLITE_HOST=1`) loads `sqliteHostMain` only ([modules/sqlite](../modules/sqlite.md)). A worker thread (`!isMainThread`) whose `workerData.kind` is `mongo-script` loads `scriptWorkerMain` only ([flows/query-execution](query-execution.md)). Any other worker thread loads `workerEntry`, which checks the payload's `workerType`. App mode → `await import('./app')`.

3. **`app.ts` module load, then `startApplication()`**:

   1. At module scope: `setBundlePath(Bun.main)` so workers can re-spawn through the same binary, and the one `DisposalStack` of the process. Each step below pushes the close of what it built on it ([modules/sidecar-bootstrap](../modules/sidecar-bootstrap.md)).
   2. `ensureAppDirectories()` creates the folders. Then `openStore()`: `AppDatabase.getInstance()` opens the store: `prepareStore`, then `upgradeStore` (the backup and the pending stages), then `ensureDefaultWorkspace`. See [AppDatabase](../entities/AppDatabase.md). Before each slow step of this, the copy of `monghoul.db`, a new backup, each pending stage and the startup `VACUUM`, the sidecar writes a `STORE_MIGRATING` line on stdout.
   3. `openSecrets()` resolves the secret key, then moves stored secrets to their current form (`migrateSecrets`), in the key states where that is safe. A failed sweep is logged and the start goes on. See [modules/password-storage](../modules/password-storage.md#the-sweep-at-start).
   4. `buildModels()`: `mcpActivityRepo.expireStalePending()` settles every MCP request that a quit left `pending`, because its broker lived in memory. Then the models, and `recoverInterruptedWork` settles what a crash left before any new work marks a tab or begins a log row ([modules/operation-logs](../modules/operation-logs.md)). `SidebarTreeModel` comes before `FavoriteQueriesModel`, because the favorites model writes the sidebar node of a favorite through it. `MCPSettingsManager.init()` follows, and must come after the sweep, because it reads the token.
   5. `startTelemetry()`: `TelemetryService` is constructed with provider callbacks, and `init()` runs. The fingerprint callback reads `getDeviceFingerprint` (`telemetry/deviceFingerprint.ts`).
   6. `startRuntime()`: `createProviderRuntime(models, { authorizeRun })` builds the one runtime of tunnel manager, the engines' clients and the services ([modules/providers-runtime](../modules/providers-runtime.md)). `authorizeRun` reads the AI Access settings for each run, so switching AI Access off stops the next MCP run.
   7. `buildTransports()` builds the Database Map model, the map providers, the tRPC router (`getRouter`) and the MCP dependencies, all over the same runtime ([modules/api-composition](../modules/api-composition.md)). It makes the per-start `authToken` (`nanoid(32)`) and the host secret.

   Then `startApplication` calls `markStoreServed`, which records that this store served the app, and starts the event loop stall watch (`startEventLoopStallWatch`).

4. **`startHttpServer()`** calls `Bun.serve({ port: 0, idleTimeout: 255, fetch })`:

   - The server binds `127.0.0.1` and refuses a `Host` header that is not loopback with its port.
   - tRPC at `/trpc`, gated by the Bearer token in the `Authorization` header only, constant-time compared. `/trpc` refuses `?token=`.
   - An answer of 1024 bytes or more is compressed with gzip, except the event stream.
   - CORS echoes the `Origin` of an allowed origin and never `*`. A refused origin gets 403. The
     webview origins on macOS and Linux that no test has confirmed are served and logged.
   - Host routes (`handleHostRoute`, under `/host/`) take the `hostSecret`, and are checked before the origin.

5. **Print `SERVER_READY`** with `console.log(serverReadyLine(port, token, hostSecret))` (`hostLines.ts`). This is the point that the shell and the window wait for. Tauri's Rust shell parses this line from sidecar stdout, stores `port`, `token` and `hostSecret`, and emits `sidecar-ready` to the webview. The renderer gets the token and never the host secret ([flows/dialog-grant](dialog-grant.md)).

   Right after it, `warmScriptWorkers()` starts an idle MongoDB script worker, so the first script finds one. Everything after this line is off the renderer's critical path. The line claims only that the tRPC server is listening. MCP binds its own port, and telemetry does not wait. See [../decisions/boot-critical-path](../decisions/boot-critical-path.md).

6. **Renderer connects.** From here, every tRPC call carries `Authorization: Bearer <token>`, also the event stream.

7. **The MCP dependencies.** `startApplication` hands the MCP host the dependencies `buildTransports` built from the same provider runtime, so MCP shares the tunnel manager and the pool with tRPC. The MCP HTTP server keeps its own port and lifecycle.

8. **`MCPHttpHost.start()`** (`mcp/transport/mcpHttpHost.ts`) runs only when AI Access is on. It tries the saved port first, then takes any free one. It does not write the bound port back to the saved setting. Each start opens a new MCP transport generation, and the MCP stop cancels that generation's unattended runs. **`./transport`, which holds `handleMCPRequest`, is a dynamic `import()`** inside `MCPHttpHost.start`, so the MCP SDK and its tool modules are not evaluated at all in the default (disabled) case.

9. **The launch record.** `recordLaunch` stamps the launch and gives the telemetry service its install date and launch number. It reports the previous session as `APP_SHUTDOWN` (clean or not), the first run or an update as `APP_FIRST_RUN` or `APP_UPDATED`, and this start as `APP_STARTED`. A failure here is logged at debug level and does not stop the start.

## The store upgrade

Startup opens the store `monghoul-v2.db` before it builds any model. `prepareStore` opens the store
that is there, copies the `monghoul.db` of version 1.x into it, or builds a fresh one. `upgradeStore`
then makes a backup and applies the pending migration stages. Each case, and each error code that stops
the start, is on [modules/storage](../modules/storage.md#how-the-store-starts).

## Where the time goes

Evaluating the module graph is most of the boot, far more than opening SQLite or building the
router. Keep heavy modules (the MCP SDK, exceljs, csv and faker) out of the boot graph, and
build with `--minify`. `--bytecode` starts faster and was rejected because of the binary size. See
[../decisions/boot-critical-path](../decisions/boot-critical-path.md).

## What can go wrong

- **`fetchRequestHandler` throws on a tRPC route.** The server logs the error and answers `500 Internal server error`.
- **An error that nothing catches.** The `uncaughtException` handler logs it with `logger.fatal`, flushes the log and exits 1.
- **`startApplication()` fails before `SERVER_READY`**, for example in `AppDatabase.getInstance()`. Its catch in `app.ts` first calls `reportStartupFailed` (`platform/hostLines.ts`), which writes a `STARTUP_FAILED` line on stdout. Then it logs the error with `logger.error`, closes what start-up built in reverse, flushes the log and exits 1. A `StoreStartupError` puts its code, its message, its backup and its version on the line. The codes are in `storeErrors.ts`, for example `STORE_UNKNOWN_STAGE`, `STORE_BACKUP_FAILED` and `STORE_STAGE_FAILED`. Any other error gets the code `STARTUP_ERROR` and a fixed message. Its own text goes only to the log, because it can hold a URI or a row value. Both forms carry the data folder.
- **The app module fails to load.** Then `startApplication()` does not run. The try/catch in `index.ts` writes the error with `console.error`, calls `reportStartupFailed` with `MONGHOUL_DATA_DIR`, and exits 1.
- **The sidecar exits with no line**, for example on a crash in Bun itself. The host sees its stdout close before `SERVER_READY` and reports `SIDECAR_EXITED` to the renderer. See [flows/renderer-sidecar-handshake](renderer-sidecar-handshake.md) for what the host and the renderer do with these lines.
- **MCP saved port unavailable.** The host binds a dynamic port and logs a warning. It does not write that port to the saved setting. The settings read reports the bound port as `activePort`.
- **The shell dies before the sidecar is ready.** The watch of the parent process (`watchHost` in `platform/hostWatch.ts`) sees it at its next check, 5 seconds apart, and calls `gracefulShutdown('orphan')`.
- **A slow network does not delay the start.** `telemetryService.init()` is awaited, but it reads only the local setting and the fingerprint and sends nothing. An event before it does nothing.

## Related

- [modules/sidecar-bootstrap](../modules/sidecar-bootstrap.md): each phase in detail, and the shutdown.
- [decisions/sidecar-auth-token](../decisions/sidecar-auth-token.md): why the server asks for a Bearer token.
- [renderer-sidecar-handshake](renderer-sidecar-handshake.md): what the window does while it waits.
