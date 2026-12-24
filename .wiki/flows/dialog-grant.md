---
title: The dialog grant (a picked path becomes a grant)
type: flow
covers:
  - src-tauri/src/dialog_grant.rs @d8d26fdfba8b
  - src/sidecar/platform/dialogGrants.ts @68f468098331
  - src/sidecar/platform/hostRoutes.ts @0244e46f56b8
  - src/sidecar/platform/hostLines.ts @32fc4ccbaade
  - src-tauri/src/sidecar.rs @b9e2cd6ac3d0
  - src/renderer/platform/services/dialogService.ts @c78ff26ab78f
  - src/sidecar/dataTransfer/grantedPaths.ts @289f0ff4cf4c
  - src/sidecar/dataTransfer/export/exports.ts @f451fbeee3eb
  - src/sidecar/dataTransfer/import/imports.ts @3119a2fbe864
  - src/sidecar/connections/databaseTransfer.ts @ee66b643831f
  - src/sidecar/api.ts @597ad878d75c
  - src/sidecar/system/system.ts @74b064495092
  - src/renderer/platform/diagnostics.ts @fd58f7a137eb
  - src/renderer/features/themeEditor/themeEditorPanel.io.ts @bcb6e9946a16
  - src/sidecar/app.ts @ba9512107000
  - src/renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.controller.ts @7e90d830cff1
  - src/sidecar/dataTransfer/export/redisKeysExportRouter.ts @f17ccf9f7714
  - src/sidecar/dataTransfer/import/redisKeysImportRouter.ts @5305988e2aa8
  - src/sidecar/dataTransfer/export/sqlTableExportRouter.ts @80f16c3689f4
  - src/sidecar/dataTransfer/import/sqlTableImportRouter.ts @d7ca3dfc3ec2
  - src/sidecar/operations/operationLogs.ts @eefec515461c
  - src/sidecar/providers/sqlite/sqliteProfileFile.ts @b3e761171d07
edges:
  - {type: uses, target: ../modules/tauri-shell.md}
  - {type: uses, target: ../modules/main-utils.md}
  - {type: uses, target: ../modules/logic.md}
  - {type: related, target: ../decisions/sidecar-auth-token.md}
  - {type: related, target: ../modules/mac-app-store.md}
  - {type: related, target: ../guides/picked-files-in-tests.md}
  - {type: related, target: ../modules/sidecar-bootstrap.md}
  - {type: related, target: ../modules/dataTransfer.md}
  - {type: tested-by, target: ../../src/sidecar/platform/__tests__/dialogGrants.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/platform/__tests__/hostLines.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/platform/__tests__/httpServer.unit.test.ts}
  - {type: tested-by, target: ../../src/renderer/platform/services/__tests__/dialogService.client.test.ts}
  - {type: tested-by, target: ../../tests/integration/workers/grantedRoutes.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/routers/system.integration.test.ts}
  - {type: tested-by, target: ../../scripts/lib/__tests__/appSidecarReady.unit.test.ts}
last_verified: 2026-12-23
confidence: high
---

# The dialog grant (a picked path becomes a grant)

When the user picks a file in a native dialog, the sidecar must read or write that file and no other.
The Tauri host therefore tells the sidecar which path was picked, and the sidecar answers with a
**grant**: a random token that stands for the path. The renderer sends the grant to a route, and the
route redeems it for the path. Read this page before you add a route that reads or writes a file.

The trap: a write grant works once. A second export to one picked file needs a new pick, and so does a
retry after a failure.

This is the check of the sidecar. On the Mac App Store build the operating system has a second one,
which [mac-app-store](../modules/mac-app-store.md) covers.

## The channel, end to end

```
renderer                     Tauri host (Rust)                    sidecar (Bun)
────────                     ─────────────────                    ─────────────
dialogService
  .openFileGrant(type)
  .openDirectoryGrant()
  .saveFileGrant(type, name)
 │  invoke('dialog_open' |
 │   'dialog_directory' |
 │   'dialog_save')
 ▼
                             native dialog (tauri-plugin-dialog)
                             user cancels  ──────────────►  answers null
                             user picks a path
                              │  POST /host/dialog-grant
                              │  X-Monghoul-Host-Secret
                              │  { path, purpose }
                              ▼
                                                             handleHostRoute
                                                              secret, method, body checks
                                                              DialogGrants.issue(path, purpose)
                              ◄──  200 { grant }  ───────────
 ◄── { path, grant } ─────────
```

1. The renderer calls `dialogService.openFileGrant`, `openDirectoryGrant` or `saveFileGrant`.
   Each one runs a host command with `invoke`. The filters come from `FILE_FILTERS` and `SAVE_FILTERS`.
2. The host command shows the native dialog. A cancel answers `null` and no request goes out.
3. For a picked path, the host sends `POST /host/dialog-grant` to `127.0.0.1:<port>`. The request
   is plain HTTP/1.1 over a `TcpStream`, so the host has no HTTP client crate. The connect, the
   read and the write each have a 5 second limit (`GRANT_TIMEOUT`).
4. The sidecar checks the request and issues the grant. The host answers the renderer with
   `{ path, grant }`.
5. A refused or failed request answers an error to the renderer, with no path. The error text names
   the status and holds no path and no secret.

## Three purposes

A grant has one purpose, set by the dialog that produced it.

| Dialog | Host command | Purpose |
|---|---|---|
| open one file | `dialog_open` | `read` |
| save | `dialog_save` | `write` |
| choose a directory | `dialog_directory` | `directory` |

`DialogGrants.redeem(grant, purpose)` answers the path. It throws `DialogGrantError` in three
cases, checked in this order. The reason is `unknown` for a grant that the store does not hold. It
is `purpose` for a grant of another purpose. It is `used` for a write grant that was redeemed
before. The message holds no path and no grant.

- **A write grant has a single use.** The first redeem marks it used. A second redeem fails.
- **A read grant and a directory grant can be redeemed again.** A retry reads the same file again.
- **A grant of the wrong purpose is not used up.** The store checks the purpose before it marks a
  write grant as used.
- **A grant lives for one sidecar session.** The store is a `Map` in memory. A restart of the
  sidecar drops every grant, and a grant from an earlier session is `unknown`.
- **The store keeps at most `MAX_GRANTS` (1000) grants.** A new grant past the limit drops the
  oldest grant, which is then `unknown`. A session of picks does not grow the store without bound.
- A grant is 32 random bytes in base64url. It is not a path, and it does not hold one.

## The host secret

The host routes accept one proof of identity: a second secret that only the host holds.

1. **The sidecar generates it.** `app.ts` takes 32 random bytes in base64url at start.
2. **The sidecar sends it to the host on stdout.** `serverReadyLine` puts it in the `SERVER_READY`
   line as `hostSecret`, beside the port and the tRPC token. Only the host reads the sidecar's
   stdout.
3. **The host keeps it.** `parse_server_ready` reads `hostSecret`, and the stdout thread of
   `spawn_sidecar` stores it in the managed state `HostSecret`. The host logs only the port.
4. **The renderer does not get it.** No Tauri command returns it, and no tRPC procedure carries it.
   The renderer gets only `{ path, grant }`.

The secret goes on stdout and not in an environment variable. Linux keeps the first environment of
a process in `/proc/<pid>/environ` after the process deletes the variable. A renderer that could
read files could read that file.

## What the route refuses

`handleHostRoute` answers in this order.

| Case | Status |
|---|---|
| a path other than `/host/dialog-grant` | 404 |
| a missing header or a wrong secret (constant-time compare) | 401 |
| a method other than `POST` | 405 |
| a body that is not JSON | 400 |
| a purpose other than `read`, `write` or `directory` | 400 |
| a path that is not absolute | 400 |

The secret check comes before the method check, so a caller without the secret learns nothing
about the route.

The tRPC token does not open a host route, and the host secret does not open `/trpc`. A sidecar
that starts without the host, as in development with a bare `bun run`, still has a secret, but only
the process that reads its stdout knows it.

## No CORS on `/host/`

`httpServer.ts` sends a request under `/host/` to the `hostRoute` handler before the CORS
preflight and before the tRPC code. The handler adds no CORS header. A preflight to `/host/` gets a
401 or a 404 with no `Access-Control-Allow-Origin`, so no page in a browser can call the route.
Without a `hostRoute` option, a `/host/` request answers 404.

## Which routes redeem a grant

A route that takes `grant` in place of `filePath` or `dirPath` calls `redeemGrant`
(`dataTransfer/grantedPaths.ts`) with the purpose in the table. It redeems the grant before it
starts an operation or a worker, and before it touches a file or a directory.

| Router | Routes | Purpose |
|---|---|---|
| `export` | `exportToCSV`, `exportToJSON`, `exportToExcel`, `exportQuery` | `write` |
| `export` | `exportQueryResultToJSON`, `exportQueryResultToCSV`, `exportQueryResultToExcel`, `exportSqlResult`, `exportRedisResult` | `write` (they also take a `source`, checked first) |
| `import` | `importFromJSON`, `importFromCSV`, `importFromExcel` | `read` |
| `import` | `scanDirectory`, `importDatabase` | `directory` |
| `connectionTree` | `exportDatabase` | `directory` |
| `sqlExport` | `exportQuery`, `exportTable` | `write` |
| `sqlExport` | `exportDatabase` | `directory` |
| `sqlImport` | `preview`, `start` | `read` |
| `redisExport` | `exportKeys` | `write` |
| `redisImport` | `preview`, `prepare`, `start` | `read` |
| `operationLogs` | `exportActivities` | `write` |
| `system` | `readFile` | `read` |
| `system` | `writeFile`, `writeBinaryFile` | `write` |
| `providerProfiles` | save and test of a SQLite profile (`sqliteProfileFile.ts`) | `write` for a new file, `read` for an existing one |

`tests/integration/workers/grantedRoutes.integration.test.ts` checks the MongoDB export and import routes. How a
test gets a grant is on [picked-files-in-tests](../guides/picked-files-in-tests.md).

- **A refused grant answers `BAD_REQUEST`.** `redeemGrant` calls `DialogGrants.redeem` and turns a
  `DialogGrantError` into a `TRPCError`. The text is the text of the store: "The file grant is not
  known", "The file grant is for another purpose" or "The file grant was used". It holds no path.
  The refusal creates no file and no operation.
- **A route may check its connection or its tab first.** These checks start no operation and
  touch no file. An unknown connection answers `NOT_FOUND` before the redeem. A refusal of a
  missing profile, a missing tab or a query under review leaves a valid write grant unused.
- **A second export to one picked file needs a new pick.** The same holds after an export that
  failed, when the route had already redeemed the grant.
- **One directory grant serves the scan and the import.** `import.scanDirectory` and
  `import.importDatabase` redeem the same grant. A retry works because a directory grant can be
  redeemed again. A refused grant fails the scan. An unreadable directory still answers no files.
- **A SQLite Test leaves a new file's write grant for the save.** `sqliteTestPath` returns `null`
  for a new file, because a write grant has one use. The save makes the file and redeems the
  grant. The service checks the name and the revision before `prepare`, so a refused save
  spends no grant. `undo` removes a file that the save made when the write failed.
- **The services and the workers take a path**, which the route redeemed. The `dirPath` in the log metadata of a database export and import is the path.
- **Some pickers keep the path.** `dialogService.openFile` and `openDirectory` serve the
  credential files of a profile (an SSH key, a certificate). The profile saves the path, and the
  sidecar reads the file when it connects (`dialog_open_path`).

### The system file routes

The three `system` routes redeem a grant before any file access.

- **The inputs are strict.** `z.strictObject` takes `{ grant }`, `{ grant, content }` or
  `{ grant, base64 }`. A request with a `path` key fails the input check, so the renderer cannot
  name a path for the sidecar to read or write.
- **A refused grant answers `BAD_REQUEST`, and no file is touched.** A second write with one write
  grant is refused. A read grant and an unknown grant are refused for a write. A refused write
  creates no file.
- **`readFile` strips a leading byte-order mark** after it reads the path. See
  [pitfalls/byte-order-marks-at-read-boundaries](../pitfalls/byte-order-marks-at-read-boundaries.md).

`hasDialogHost()` in `dialogService.ts` is true when `__TAURI_INTERNALS__` or `__TAURI__` is on
`window`. `downloadDiagnostics` uses it. With a host it takes a grant and calls `writeFile`. Without
one (a browser, Storybook) it makes a blob download. A rejected dialog or write rejects the call
and does not fall through to the blob download.

### One store for each sidecar

`app.ts` creates one `DialogGrants` at startup, and `buildTransports` passes it to `getRouter`.
`getRouter` takes it as `dialogGrants` and passes it to every router in the table. `startHttpServer`
gives the same store to the host route. The host route therefore issues a grant, and a tRPC route
redeems it from one store. The routers get the type `GrantRedeemer`, which is `Pick<DialogGrants, 'redeem'>`,
so a route cannot issue a grant.

### The renderer callers

A caller picks with `saveFileGrant`, `openFileGrant` or `openDirectoryGrant`. It keeps the path for
display or a toast and sends only the grant.

- The export and import modals (collection, into collection, database), the SQL and Redis export
  paths, the result dropdown and the slow queries export send the grant to their route. A modal
  refuses to start until it holds both the path and the grant. The result dropdown opens the export
  query progress modal with the path and the grant.
- The map image and text exports, the theme export and import, the chart image, the server log
  export and the diagnostics save send the grant to a `system` route. The operation log export
  (`logsModal.export.ts`) sends it to `operationLogs.exportActivities`.
- The theme export and the map image export show an error toast when the dialog rejects.
- The SQLite form of the connection modal picks with `openFileGrant('sqlite')` and
  `saveFileGrant('sqlite', name)`.
- The directory scan query in the import database modal has the grant as its key.

The compression toggle of the export collection modal clears the picked file and its grant. The
grant covers the path as the user picked it, so the modal cannot rewrite the `.gz` suffix. The user
picks again, and the save dialog gets the file type for the new setting: `json.gz` or `csv.gz` when
compression is on. A failed export in the same modal also clears the pick. The route can redeem the
write grant before a later step fails, so a retry with the same grant would get "The file grant was
used". The other write callers pick again on each export, and the export query progress modal
closes on a failure.

## Where to look

- "A dialog answers an error, not a path" → `request_grant` in `dialog_grant.rs`. Check that the
  sidecar is ready (`ServerPort`), that the host has a secret, and the status in the error text.
- "A dialog answers 'The sidecar sent no host secret'" → the host holds no secret, for example
  after the sidecar stopped. A `SERVER_READY` line with no `hostSecret` is ignored by the host, and
  the packaged smoke check (`scripts/release/smoke-packaged.ts`) fails on such a line.
- "A grant is unknown after a restart" → the store lives in memory, so it lives as long as the
  sidecar process.
- "A route answers 'The file grant was used'" → the route redeemed a write grant before. The user
  picks the file again in the dialog.
- "A route answers 'The file grant is for another purpose'" → the caller picked with the wrong
  dialog. See the table in "Which routes redeem a grant".
- The route does not log the path or the grant.

## Related

- [modules/tauri-shell](../modules/tauri-shell.md): the host commands and the managed state.
- [modules/main-utils](../modules/main-utils.md): the files in `platform/`.
- [decisions/sidecar-auth-token](../decisions/sidecar-auth-token.md): the tRPC token, which is a different secret.
- [modules/password-storage](../modules/password-storage.md#how-the-key-reaches-the-sidecar): the root key, which crosses in the environment.
- [modules/mac-app-store](../modules/mac-app-store.md): the sandbox, folder access and bookmarks.
