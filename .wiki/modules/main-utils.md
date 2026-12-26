---
title: Sidecar utilities (src/sidecar/platform/)
type: module
covers:
  - src/sidecar/platform/
edges:
  - {type: related, target: mongo-utils.md}
  - {type: related, target: ../pitfalls/bun-dns-srv-lookups.md}
  - {type: related, target: workers.md}
  - {type: related, target: providers.md}
  - {type: related, target: ../flows/dialog-grant.md}
last_verified: 2026-12-22
confidence: high
---

# Sidecar utilities (`src/sidecar/platform/`)

The sidecar is the app's server process, and `src/sidecar/platform/` holds the small modules that
all of it uses. They are the logger, the data paths, the secrets, the HTTP server, the SSH tunnels
and the event bus. Read this page to find which module owns one of these. The MongoDB client layer is on
[mongo-utils](mongo-utils.md).

The trap: some of these modules must load first and import nothing, such as `dnsSetup.ts` and
`secretKeyEnv.ts`. An import added to one of them can make it run too late, and no error says so.

## Where the code is

| File | Purpose |
|---|---|
| `logger.ts` | Pino logger + `serializeError` + `flushLogger`. `LOG_SERIALIZERS` writes an `Error` under the key `error` with its message and stack; under any key but `error` and `err`, Pino writes it as `{}`. The **only** allowed logging path in the sidecar (`console.*` is banned — see [pitfalls/console-log-in-sidecar](../pitfalls/console-log-in-sidecar.md)) |
| `dnsSetup.ts` | `dns.setServers(['8.8.8.8','1.1.1.1','8.8.4.4'])` — first import in `app.ts` and in the four transfer runners. See [pitfalls/bun-dns-srv-lookups](../pitfalls/bun-dns-srv-lookups.md) |
| `paths.ts` | `appPaths.userData` and `appPaths.logs`. The shell always sets the data folder in `MONGHOUL_DATA_DIR`: [run-and-debug](../guides/run-and-debug.md#where-the-store-is) lists the real folders. The file's own folders, named `monghoul`, apply only to a sidecar that runs without the shell and without that variable. An import touches no file. `ensureAppDirectories()` creates both folders once per process and asks `filePermissions.ts` to restrict them on every start, so an older install gets the mode too |
| `filePermissions.ts` | `restrictDirectory` (`0700`) and `restrictDatabaseFiles` (`0600`, including `-wal` and `-shm`). It imports no app module: `paths.ts` imports it and `logger.ts` imports `paths.ts`, so a logger import here closes a cycle. `restrictDirectory` reports what it did instead of logging: `restricted`, `declined`, `unsupported` or `failed`. Declining a directory whose ownership is unproven is the guard working, so the caller must not log it as a failure |
| `secrets/secretKey.ts` | The root key from `MONGHOUL_SECRET_KEY`, its source label and its fingerprint. Strict: not canonical base64 of exactly 32 bytes means ABSENT. It decodes the value that `secretKeyEnv.ts` captured |
| `secrets/secretKeyEnv.ts` | Takes `MONGHOUL_SECRET_KEY` and `MONGHOUL_SECRET_KEY_SOURCE` out of `process.env` at import, because a worker thread inherits the environment when it starts. It imports nothing, so no module can load it late |
| `secrets/secrets.ts` | `SecretsContext` — which envelope to write, whether writing is safe at all, and whether a stored value is unreadable. Four states, and `degraded` is the only one that refuses to write: it has no key at all, while `mismatch` has a working one. Resolved once per launch, not per operation |
| `installKind.ts` | `installChannel()` names the store or package manager that owns updates (`flatpak`, `msstore`, `macappstore`, `snap`), or `null`. It also answers `system` for a Linux package that the updater cannot replace, which is every install that is neither an AppImage nor a deb. A `system` install still checks, and `platform/updater.ts` in the renderer opens the download page. `distributionChannel()` is wider and is for telemetry: it adds `appimage`, `deb`, `linux-other`, `direct` and `dev`. A snap needs `SNAP_NAME=monghoul` and the sidecar binary under `$SNAP`, because a snap terminal leaks `SNAP*` into other installs. An AppImage needs `APPIMAGE` and, when `APPDIR` is set, the binary under it. A deb is `/var/lib/dpkg/info/monghoul.list`. |
| `version.ts` | `APP_VERSION` — `__APP_VERSION__` compile-time define (baked by `scripts/release/build-server.ts`) with `package.json` fallback for dev, and `dev` when neither reads |
| `workerPaths.ts` | `setBundlePath(path)` / `getBundlePath()` — the transfer workers start from this path. Set by `app.ts` from `Bun.main` (handles both `/$bunfs/...` in compiled binaries and real fs paths in dev) |
| `sshTunnelService.ts` | `SSHTunnelService`. The provider runtime builds the one instance the app uses. It opens and closes SSH tunnels. Each tunnel listens on port 0 and reads the port the system assigns. A process-wide counter only keeps tunnel IDs distinct |
| `eventBus.ts` | In-process pub/sub (`broadcastEvent`) for atomic events the renderer subscribes to over SSE |
| `secrets/fieldEncryption.ts` | Two envelopes, both `$ENC$`-prefixed. Legacy: AES-256-GCM under `pbkdf2Sync` (100k iterations, cached) from `deviceId`. Current: `$ENC$v2.` under the keychain root key, with the exact field as AAD and strict parsing. The v2 marker sits INSIDE the legacy prefix on purpose — see [password-storage](password-storage.md#the-envelope) |
| `httpServer.ts` | `createHttpServer({ authToken, router, hostRoute })` — the tRPC-over-HTTP server + pure helpers (CORS, `bearerToken` for `/trpc` and `extractToken` for MCP, constant-time compare, gzip). A request under `/host/` goes to the `hostRoute` handler before the CORS preflight and the tRPC code, with no CORS headers added. Without a handler it answers 404 |
| `hostRoutes.ts` | `handleHostRoute(request, { secret, grants })` — the one host route, `POST /host/dialog-grant`. It needs the header `X-Monghoul-Host-Secret`, takes `{ path, purpose }` with an absolute path, and answers `{ grant }`. The secret comes from `app.ts`, which sends it to the host in `SERVER_READY` (`hostLines.ts` `serverReadyLine`). See [flows/dialog-grant](../flows/dialog-grant.md) |
| `dialogGrants.ts` | `DialogGrants`, the in-memory store of the dialog grants of this sidecar session. `issue(path, purpose)` and `redeem(grant, purpose)`. A write grant has a single use. The store keeps 1000 grants and drops the oldest. `DialogGrantError` has the reasons `unknown`, `purpose` and `used`. The export and import routes redeem the grants through `redeemGrant` in `dataTransfer/grantedPaths.ts` |
| `sshHostKey.ts` | The SSH host key check: `checkHostKey` and the typed refusals of an untrusted or changed key |
| `hostLines.ts` | The JSON lines the sidecar writes on stdout for the host: `SERVER_READY`, `STORE_MIGRATING` and `STARTUP_FAILED` |
| `hostWatch.ts` | `watchHost`, which tells the sidecar that its host is gone, and the shutdown deadline |
| `disposalStack.ts` | `DisposalStack`: what shutdown closes, in reverse order of its start |
| `abort.ts` | `withAbort` races a promise against an `AbortSignal`, and `sleep` |
| `exactTypes.ts` | The marks of the types a MongoDB result's relaxed value loses. See [exact-result-types](../flows/exact-result-types.md) |
| `jsonValues.ts` | The depth and the equality of a stored JSON value |
| `storage/` | The SQLite layer — `AppDatabase`, Drizzle schema, repositories ([modules/storage](storage.md)) |

The operation log is not here. It is in `operations/operationLogsService.ts`: see [operation-logs](operation-logs.md).

## Rules

- **The pool, the tunnel manager and the client factory have one owner each.** `providers/providerRuntime.ts` builds them. No module getter hands them out. Domain services live in their feature folders and take these owners by injection.
- **One client factory.** Every client path uses the one `MongoClientFactory` of the runtime. Do not wrap it in a second getter. See [pitfalls/trpc-and-mcp-share-one-runtime](../pitfalls/trpc-and-mcp-share-one-runtime.md) and [modules/providers](providers.md).

## How to navigate

- "Where does the sidecar log?" → `logger.ts`. The files and levels are on [run-and-debug](../guides/run-and-debug.md#where-the-logs-are). Always `import { logger } from '../platform/logger'`.
- "Where are paths resolved?" → `paths.ts`. Always read through `appPaths.userData` / `appPaths.logs`. Never hardcode.
- "How is a credential field encrypted in SQLite?" → `secrets/secrets.ts` decides, `secrets/fieldEncryption.ts` does it. Strings prefixed with `$ENC$` are encrypted; `$ENC$v2.` are under the keychain key; everything else is plain.
- "Why is my stored password reading as empty?" → the secrets state. `degraded` and `mismatch` cannot read what the keychain key wrote. Neither overwrites it, but `mismatch` does store a NEW value the user types, under the key it holds.
- "Does the boot sweep run without a keychain?" → yes, in `legacy`. It strips the URI, writes the legacy envelope, and does not stamp. Only `degraded` and `mismatch` skip it. See `storage/secretsMigration.ts`.

## Related

- [modules/mongo-utils](mongo-utils.md) — the structured MongoDB factory.
- [modules/workers](workers.md) — the transfer workers, which use `workerPaths` and `dnsSetup`.
- [pitfalls/bun-dns-srv-lookups](../pitfalls/bun-dns-srv-lookups.md), [pitfalls/console-log-in-sidecar](../pitfalls/console-log-in-sidecar.md).
