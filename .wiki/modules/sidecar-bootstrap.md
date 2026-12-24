---
title: Sidecar bootstrap (src/sidecar/index.ts + src/sidecar/app.ts)
type: module
covers:
  - src/sidecar/index.ts @853d6568a940
  - src/sidecar/app.ts @ba9512107000
  - src/sidecar/platform/disposalStack.ts @a23755e3ec30
  - src/sidecar/mcp/transport/mcpHttpHost.ts @d92c3d77257a
  - src/sidecar/platform/hostWatch.ts @c2d1db798bc5
  - src/sidecar/workerEntry.ts @ad5ed495499f
  - src/sidecar/platform/httpServer.ts @98f0486ac5ef
  - src/sidecar/platform/hostLines.ts @32fc4ccbaade
  - src/sidecar/mcp/transport/mcpCors.ts @167e21a3cd6f
edges:
  - {type: uses, target: api-composition.md}
  - {type: uses, target: storage.md}
  - {type: uses, target: telemetry.md}
  - {type: uses, target: mcp.md}
  - {type: uses, target: providers.md}
  - {type: related, target: ../decisions/sidecar-auth-token.md}
  - {type: related, target: ../flows/sidecar-startup.md}
  - {type: related, target: ../decisions/boot-critical-path.md}
  - {type: related, target: ../flows/dialog-grant.md}
last_verified: 2026-12-22
confidence: high
---

# Sidecar bootstrap (`src/sidecar/index.ts` + `src/sidecar/app.ts`)

The entry point is small, and the bootstrap is in `app.ts`. One compiled binary runs as the sidecar
HTTP server, as a data transfer worker, as a MongoDB script's worker, or as a SQLite host.
`index.ts` chooses. Read this page before you change what runs at start or at shutdown.

The trap: the `SERVER_READY` line is the sync point with the Tauri shell. Work that the renderer
does not need must run after it, or the UI waits on a spinner.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/index.ts` | The dispatcher for the modes below. |
| `src/sidecar/app.ts` | `startApplication` and its steps, `gracefulShutdown` and the process handlers. |
| `src/sidecar/platform/disposalStack.ts` | `DisposalStack`: what start-up built, closed in reverse at shutdown. |
| `src/sidecar/platform/httpServer.ts` | `createHttpServer`: the tRPC server, the token check, CORS and gzip. |
| `src/sidecar/platform/hostLines.ts` | `serverReadyLine` and `reportStartupFailed`. |
| `src/sidecar/mcp/transport/mcpHttpHost.ts` | `MCPHttpHost`: the MCP server's port and lifecycle. |
| `src/sidecar/mcp/transport/mcpCors.ts` | `buildMCPCorsHeaders`: the MCP origin allowlist. |
| `src/sidecar/platform/hostWatch.ts` | `watchHost`: the closed-stdin and orphan watchers. |
| `src/sidecar/workerEntry.ts` | The entry of a data transfer worker. |

## The dispatcher

`index.ts` reads `MONGHOUL_SQLITE_HOST`, then `isMainThread`:

- **SQLite host mode** (`MONGHOUL_SQLITE_HOST=1`) runs `import('./providers/sqlite/host/sqliteHostMain')`.
  The sidecar starts its own binary this way as a child process with an IPC channel, one for each
  SQLite file a run needs. It kills the child to stop a statement. The child loads no app code. See
  [sqlite](sqlite.md).
- **Script worker mode** (a worker thread whose `workerData.kind` is `mongo-script`) runs
  `import('./providers/mongodb/script/worker/scriptWorkerMain')`. It runs one MongoDB script, with
  no driver and no store.
- **Worker mode** (any other worker thread) runs `import('./workerEntry')`. A payload with no `workerType`
  reaches the protocol's refusal there. The entry checks the payload, then runs one worker from
  `src/sidecar/dataTransfer/workers/` (export, import, generate or copy). See [workers](workers.md).
- **App mode** (the default) runs `import('./app')`. When the module fails to load, the dispatcher
  writes `console.error` to stderr, because the logger is not ready. It then calls
  `reportStartupFailed` in `platform/hostLines.ts`, which writes a `STARTUP_FAILED` line for the
  host, and exits 1. A failure inside `startApplication()` does not reach this catch. Its catch in
  `app.ts` writes the same line, logs the error, closes what start-up built and exits 1. See
  [sidecar-startup](../flows/sidecar-startup.md).

`app.ts` calls `setBundlePath(Bun.main)` near the top, because a worker needs the path to start
itself again through the same binary.

## The phases of `app.ts`

`startApplication()` runs each step in order. A step takes what it needs as arguments and returns
what it built, and it pushes the close of what it built on the module's one `DisposalStack`. There
is no module variable that a later step reads. `startApplication()` returns the application: its
port, its runtime, its models, its MCP host and its telemetry.

### 1. The store, the secrets, the models and the runtime

- `openStore()` opens the store with `AppDatabase.getInstance()`: `prepareStore`, then
  `upgradeStore` for the backup and the pending stages, then `ensureDefaultWorkspace`. See
  [AppDatabase](../entities/AppDatabase.md) and [storage](storage.md). Its close is pushed first, so
  the store closes last.
- `openSecrets()` resolves the root key with `initSecretKey()` before any worker can start, because
  that call removes `MONGHOUL_SECRET_KEY` from `process.env` and the workers inherit the
  environment. It sweeps the stored secrets (`migrateSecrets`) before `MCPSettingsManager.init()`,
  which reads the token. A failed sweep is logged, and the database stays as it was.
- `buildModels()` settles the audit rows that a quit left `pending`
  (`MCPActivityRepository.expireStalePending`), builds the models, and runs
  `recoverInterruptedWork` before any new work marks a tab or begins a log row.
  `SidebarTreeModel` comes before `FavoriteQueriesModel`, because the favorites model writes the
  sidebar node of a favorite.
- `MCPSettingsManager.init()`, then `MCPActivityModel` over it.
- `startTelemetry()` builds `TelemetryService` and calls `init()`. The `getFingerprint` callback
  reads `getDeviceFingerprint`, and the random `deviceId` is the fallback identity. See
  [telemetry](telemetry.md).
- `startRuntime()` calls `createProviderRuntime` once, with `{ authorizeRun }`. See
  [providers-runtime](providers-runtime.md).
- `buildTransports()` builds `DatabaseMapModel`, the map providers of PostgreSQL, ClickHouse and
  SQLite, the tRPC router (`getRouter`) and the MCP dependencies. They come after the runtime, so
  none of them needs a late reference to it. See [api-composition](api-composition.md).
- `markStoreServed`, then the event loop stall watch, then `startHttpServer()`.

Between the steps, `checkNotStopping()` looks for a shutdown that began. A signal during start-up
makes the next check throw `StartupStopped`, and the shutdown that began ends the process. A step that finishes
after the shutdown began has its close run at once.

### 2. `startHttpServer()` and the tRPC server

`createHttpServer` (`platform/httpServer.ts`) calls `Bun.serve` with `hostname: '127.0.0.1'`,
`port: 0` and `idleTimeout: 255`.

- The server listens on loopback only. The sidecar is never a network service.
- The OS gives a free port, and `SERVER_READY` carries it to Tauri.
- `idleTimeout: 255` is the maximum. SSE subscriptions hold long connections.
- `authToken = nanoid(32)` is made once for each startup. A `/trpc` call needs it as
  `Authorization: Bearer <token>` (`bearerToken`). A token in the query gets 401, because a URL
  reaches logs, proxies and crash reports. The renderer's event stream sends the header too
  (`trpcLinks.ts`).
- `timingSafeEqualStr` compares the token in constant time.
- Every request must name the server in `Host`: `127.0.0.1`, `localhost` or `[::1]` with its port
  (`isLoopbackHost`). Another name is a DNS rebinding and gets 403.
- `originVerdict` allows the webview's origins (`tauri://localhost`, `http://tauri.localhost`,
  `https://tauri.localhost`), the Vite origins on 5173 and 5273 in a source run only, and no Origin.
  A page on a web host gets 403 on every platform. On Windows any other origin gets 403 too. On
  macOS and Linux an origin the webview could send (`null`, a custom scheme, a loopback or
  `.localhost` host) is `unmeasured`: served, because the webview's Origin there is not measured.
  The server logs each distinct Origin once. CORS echoes only an allowed origin, and a preflight
  names exactly `GET`, `POST`, `Authorization`, `Content-Type` and `Last-Event-ID`. A preflight
  that asks `Access-Control-Request-Private-Network` gets `Access-Control-Allow-Private-Network:
  true`, so Chromium's private network check lets the webview reach the loopback server.
- gzip applies to a response of 1024 bytes or more when the client accepts it. It skips
  `text/event-stream`, because SSE must not buffer.
- The tRPC handler is at `/trpc` through `fetchRequestHandler`. Other paths answer 404.
- The `hostRoute` option takes `handleHostRoute` with `{ secret: hostSecret, grants: dialogGrants }`.
  `startApplication` creates `dialogGrants` before `getRouter`, and the export, import and
  `connectionTree` routers redeem grants from it. A request under `/host/` goes to it before the tRPC code, with no CORS headers.
  The tRPC token does not open it. Its own secret does. See [dialog-grant](../flows/dialog-grant.md).

See [sidecar-auth-token](../decisions/sidecar-auth-token.md) for the reasons.

### 3. `SERVER_READY` on stdout

```json
{ "type": "SERVER_READY", "port": <tRPC port>, "token": "<auth token>", "hostSecret": "<host route secret>" }
```

`serverReadyLine` builds it. The Tauri shell parses the line from the sidecar's stdout, stores the
port and the token, and emits `sidecar-ready` to the webview. This is the sync point between the
shell and the sidecar.

Before it, the sidecar can write two other host lines on the same stdout: `STORE_MIGRATING` before
each slow step of the store startup, and `STARTUP_FAILED` when startup stops. See
[renderer-sidecar-handshake](../flows/renderer-sidecar-handshake.md).

Right after the line, `warmScriptWorkers()` starts the waiting script workers, so the first script
does not pay a worker's start.

The line only says that the tRPC server is listening. MCP has its own port and lifecycle. See
[boot-critical-path](../decisions/boot-critical-path.md).

### 4. The MCP dependencies

`mcpDependencies()` builds the `MCPDependencies` object from the provider runtime and the models,
and `startApplication` hands it to the MCP host after `SERVER_READY`. It builds no service and no
owner, so tRPC and MCP share one tunnel manager and one pool. MCP has its own HTTP server, port and
lifecycle, but stopping that server does not dispose the runtime. See
[trpc-and-mcp-share-one-runtime](../pitfalls/trpc-and-mcp-share-one-runtime.md).

### 5. `MCPHttpHost.start()` (only if enabled)

`MCPHttpHost` (`src/sidecar/mcp/transport/mcpHttpHost.ts`) owns the MCP server. `startApplication` builds it
after the runtime, hands it the tool context with `setDependencies`, and awaits `start()` after
`SERVER_READY`, only when MCP is enabled.

- `start()` stops any running server first, then starts a new transport generation. The unattended
  runs of that start belong to it.
- It runs a second `Bun.serve` on the saved MCP port, or a dynamic port when the saved one is not
  free. Both calls take `mcpServeOptions` from `mcp/transport/transport.ts`: `idleTimeout: 255` and an 8 MiB
  `maxRequestBodySize`.
- `state()` says `off`, `starting`, `running` with the port, or `failed` with the reason. When no
  port opens, the host keeps the reason and broadcasts an error toast that points to AI Access.
  `stop()` clears the reason.
- CORS comes from `buildMCPCorsHeaders` (`mcp/transport/mcpCors.ts`). It emits the allow-origin header only for
  an allowed origin: a `tauri:` origin, a loopback host or a `.localhost` host. The tRPC server and
  the MCP server both bind `127.0.0.1`.
- `handleMCPRequest` loads through a dynamic `import('./transport')` inside `start`. That import
  reaches the MCP SDK and the tool modules, and their evaluation is most of the process's boot
  time. MCP is off by default, so in the common case none of it loads.
- `mcp.updateSettings` returns `getMCPUrl()` in the same response, so it awaits `onSettingsChange`
  (`applySettings`). Without the await, the URL is read before the server starts. See
  [boot-critical-path](../decisions/boot-critical-path.md).

After MCP starts, `recordLaunch()` records the launch (`uiStateModel.recordLaunch`). It reports the previous
session as `app:shutdown`, with `clean` set when that session wrote an end time. It reports
`app:first_run` or `app:updated`, then `app:started`. A failure here is logged at debug level,
because telemetry must not stop a boot.

## Graceful shutdown

`gracefulShutdown(signal)` runs once (`shuttingDown`). A timer (`forceExitTimer`) logs
"Shutdown timed out" and forces `flushLoggerAndExit(1)` when cleanup hangs. `shutdownTimeoutMs`
(`platform/hostWatch.ts`) sets it: the shell's grace from `MONGHOUL_SHUTDOWN_GRACE_MS` less 300 ms,
or 5 s with no shell, as from source or in a test. So the sidecar logs its timeout before the
shell's kill.

It then disposes the stack: each close runs in the reverse of the order start-up pushed it, one at a
time. A close that fails logs its own line, and the next one runs. A start-up that fails disposes
the same stack before it exits, so it closes exactly what it built. The order:

1. Stop the HTTP server and call `mcpHost.stop()`. The MCP stop first cancels the running
   unattended MCP operations of its generation. It also expires the approvals still pending under it
   (`endTransportGeneration` with the operations model and the runtime's approval broker). Then it
   closes the sessions and the listener.
2. `markSessionEnded` closes the session record. It runs before the steps that can hang, because a
   missing end time reads as a crash at the next boot.
3. `operationsModel.stopAll()` ends the running workers and operations.
4. `stopWarmScriptWorker()` ends the script workers that wait for a run.
5. Stop the event loop stall watch. Then call the runtime's `dispose()` once. It stops the approval
   broker's timers, then closes each engine's clients, then the SSH tunnels. See
   [providers-runtime](providers-runtime.md).
6. `telemetryService.shutdown()` flushes the pending events.
7. `AppDatabase.close()` closes SQLite.
8. Log "Shutdown complete" and call `flushLoggerAndExit(0)`.

## Host watch

`watchHost` (`platform/hostWatch.ts`) starts two watchers. `app.ts` passes it `gracefulShutdown`.

- A closed stdin (a real quit) calls `gracefulShutdown('stdin-closed')`. A TTY skips this watcher.
  The Tauri host closes stdin and waits briefly before it kills the process, so the SIGTERM and
  SIGINT handlers do not run in production.
- The orphan check runs `setInterval(5000, ...)` and polls `process.kill(parentPid, 0)`, which tests
  for the process and does not kill it. When the Tauri shell is gone, it calls
  `gracefulShutdown('orphan')`. It is a safety net for a job object (Windows) or a POSIX
  signal that does not deliver SIGTERM.

## Crash handlers

- `uncaughtException` logs `logger.fatal`, flushes and exits 1.
- `unhandledRejection` logs `logger.error` and broadcasts a toast, and the process stays alive. A
  desktop server does not end in an undefined state on a benign async rejection.

## How to change the common things

- **Add a model or a repository.** Build it in `buildModels` after the models it needs, and pass it
  to `getRouter` and, for the assistant, to `mcpDependencies`.
- **Add work at startup.** Put it after the `SERVER_READY` line unless the renderer needs it before
  its first call.
- **Add a shutdown step.** Push its close on the stack in the step that builds the thing it closes,
  with the line it logs on failure. The shutdown runs it in reverse order, inside the time limit.
- **Change what a host line carries.** Edit `serverReadyLine` and the Rust parse together. See
  [renderer-sidecar-handshake](../flows/renderer-sidecar-handshake.md).

## Related

- [sidecar-auth-token](../decisions/sidecar-auth-token.md): why the bearer token gate.
- [sidecar-startup](../flows/sidecar-startup.md): the startup sequence from end to end.
- [mcp](mcp.md): the contents of the second HTTP server.
- [storage](storage.md): the store that `openStore` opens.
