---
title: Background workers (src/sidecar/dataTransfer/workers/)
type: module
covers:
  - src/sidecar/dataTransfer/workers/
  - src/sidecar/workerEntry.ts @ad5ed495499f
  - src/sidecar/dataTransfer/workers/workerProtocol.ts @97dfbc416f90
  - src/sidecar/dataTransfer/workers/workerClient.ts @cda842c22668
  - src/sidecar/dataTransfer/workerTargets.ts @0640f4841a69
  - src/sidecar/dataTransfer/transferFeature.ts @dde91700ce18
  - src/sidecar/dataTransfer/workers/workerDispatch.ts @99a81c9f6358
  - src/sidecar/dataTransfer/workers/workerUtils.ts @ccada5d232c9
  - src/sidecar/dataTransfer/workers/exportCollection.ts @c94c523105b3
  - src/sidecar/dataTransfer/workers/importCollection.ts @5e3a8169a3e6
  - src/sidecar/dataTransfer/workers/generateData.ts @c4b193c3a048
  - src/sidecar/dataTransfer/workers/copyCollection.ts @097e91aa740f
  - src/sidecar/platform/workerPaths.ts @593219584411
edges:
  - {type: uses, target: services.md}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/workers/__tests__/workerProtocol.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/workers/workerProtocol.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/dataTransfer/workers/__tests__/workerUtils.unit.test.ts}
last_verified: 2026-12-23
confidence: high
---

# Background workers (`src/sidecar/dataTransfer/workers/`)

Some long-running jobs run in Bun worker threads that `TransferFeature` spawns: collection export,
import, generate and copy. Read this page before you change one of these jobs, or to add another. A
worker posts typed messages to its parent. The parent writes progress and the outcome to the
running operation, and the renderer reads it through `trpc.operations.listOperations`.

The trap: a worker gets structured-cloned data only. It cannot receive a function, so every secret and every credential callback of a connection must become plain data in the worker target before the job starts.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/workerEntry.ts` | The one entry point of the four jobs. It calls `runWorker` with the thread's `workerData`, the four runners and `parentPort.postMessage`. For a non-zero code it calls `process.exit(code)` |
| `src/sidecar/dataTransfer/workers/workerDispatch.ts` | `runWorker(input, runners, post)` and the `WorkerRunners` interface |
| `src/sidecar/dataTransfer/workers/workerProtocol.ts` | The Zod schemas of the payloads and messages, `parseWorkerData`, `parseWorkerMessage`, `WORKER_STOP_MESSAGE`, `INVALID_WORKER_MESSAGE_TEXT` |
| `src/sidecar/dataTransfer/workers/workerUtils.ts` | `createWorker()` (spawns a `Worker`, parses and handles its messages) and the `workerUtils` helpers for progress, written, success, error and `listenForStop` |
| `src/sidecar/dataTransfer/workers/workerClient.ts` | `openWorkerClient(target)`, `OIDC_JOB_EXPIRED_TEXT` |
| `src/sidecar/dataTransfer/workerTargets.ts` | `WorkerTargets`, `nativeConfig`, `JOB_TOKEN_MIN_VALIDITY_MS` |
| `src/sidecar/dataTransfer/transferFeature.ts` | `TransferFeature`: starts the workers and owns the target, the tunnel close and the row reports |
| `src/sidecar/dataTransfer/workers/exportCollection.ts` | Streams documents from Mongo through `exportWriters` (CSV, JSON, XLSX) to a file. Used by `TransferFeature.exportCollection` |
| `src/sidecar/dataTransfer/workers/importCollection.ts` | Opens the client and runs `importFile`, which Import Database runs too. Used by `TransferFeature.importCollection` |
| `src/sidecar/dataTransfer/workers/copyCollection.ts` | Batched copy from a source collection to a target collection. Used by `TransferFeature.copyCollection` |
| `src/sidecar/dataTransfer/workers/generateData.ts` | Faker-driven document generation with batched inserts. Used by `TransferFeature.generate` |
| `src/sidecar/platform/workerPaths.ts` | `setBundlePath` and `getBundlePath`: the bundle path of the spawned thread |

Query execution does not use these workers. A MongoDB script runs in a worker thread of its own,
with its own entry and protocol (`src/sidecar/providers/mongodb/script/worker/`), and
`TransferFeature` does not spawn it. See [script-worker](script-worker.md) and
[flows/query-execution](../flows/query-execution.md).

## The typed protocol

- **The payload.** One schema per `workerType` (`exportCollection`, `importCollection`, `generateData`, `copyCollection`). Each has a `taskId`, its client target, its fields and its options. The client target is `connection: WorkerTarget`. A copy has `sourceConnection` and `targetConnection`. The generate config reuses `documentConfigSchema` from `src/sidecar/schema/schemas.ts`. `WorkerOptions.workerData` in `createWorker` is the union `WorkerData`, so a wrong payload fails the typecheck.
- **The option types.** `ExportOptions`, `ImportOptions` and `CopyOptions` come from the schemas. `exportService.ts` and `importService.ts` re-export the first two, and the copy service takes `CopyOptions`. A field cannot exist on the service side only.
- **The check.** `parseWorkerData(input)` returns the typed payload. It throws `Unknown worker type` or `Invalid <workerType> worker data: <field paths>`. The text names field paths and no value, because the payload carries the connection's credentials in `connection.nativeConfig.options`. A key of `projection`, `columnMapping` or `typeMapping` shows as `<key>`, because a user types those keys. The import route's `typeMapping` and the generate route's whole-number `count` follow the same rules as the schemas, so a route does not start a job that its worker refuses.
- **The dispatch.** `runWorker` checks the payload before any runner starts. It runs the runner of the payload's type in a `switch`. A refused payload or a throw that escaped a runner becomes a typed `error` message, and `runWorker` answers exit code 1. `createWorker` then rejects with the error text. The exit-code text remains only for a worker that dies without a message.
- **The messages.** A worker sends `progress`, `written`, `success`, `error` or `stopped`. `written` is the count that the server acknowledged, with a flag for a batch sent and not answered yet. The generate worker sends it before and after each batch, so a stopped run's log row keeps what it wrote. `createWorker` runs `parseWorkerMessage` on each message. A message of no known shape fails the job at once with `INVALID_WORKER_MESSAGE_TEXT` ("The background task sent an invalid message") and terminates the worker. The `workerUtils` senders post messages typed `satisfies WorkerMessage`, and `sendError` leaves out `details` when it is `undefined`.
- **The cooperative stop of a generation.** A Stop does not terminate the generate worker at once.
  `createWorker` with `stopGraceMs` sends `WORKER_STOP_MESSAGE` and waits for the worker's
  `stopped`. The generate worker checks `listenForStop()` before each batch, so it ends after its
  batch in flight with an exact `written` count. When `GENERATE_STOP_GRACE_MS` (3 seconds, in
  `transferFeature.ts`) ends first, `createWorker` terminates the worker and reports its last count
  with a batch in flight, so the row's outcome is `unknown`. A terminate at once was rejected
  because the sidecar's count can be one batch behind: the row could say 2,000 documents with a
  known outcome while 3,000 were saved. Exports, imports and copies terminate at once.

## The worker target

A worker builds its own `MongoClient`. It receives the connection's CA file, `directConnection`, timeout and the X.509, Kerberos and LDAP settings as data, so a transfer connects as the sidecar's own clients do. The SSH handshake of a tunnel takes the operation's signal, so a Cancel does not wait for it.

`createProviderRuntime` builds one `WorkerTargets` with the runtime's client factory, `connectionPool.assertCurrent` and the OIDC store. It passes it to `TransferFeature`.

- **`nativeConfig(connection, dialed, oidcTokens)`** returns `{ uri, options, aws?, oidc? }`. `options` is `buildMongoClientOptions(connection)`, the options of the sidecar's own clients. The password of the URI's userinfo goes into `options.auth`, and `proxyPassword` and `tlsCertificateKeyFilePassword` move from the URI query into the options. A strategy's own `auth` wins, because the driver lets `auth` replace the URI's credential. The URI holds no secret. A worker keeps no socket timeout, so a long count, read or index build does not fail at the profile's timeout. The server selection timeout stays.
- **`open(connection, signal)`** refuses a configuration that an edit ended, before the tunnel and after it. It opens the tunnel with `clientFactory.resolveUri(connection, signal)`, and the host key is verified as for every other client. It returns the target (`providerId: 'mongodb'`, `connectionId`, `configRevision`, `nativeConfig`) and the call that closes the tunnel.
- **The feature opens the targets.** `TransferFeature` calls `open` once for each connection, with the signal of the outer operation of its entry. It registers the close of each tunnel as a cleanup, and the cleanups close every tunnel on every exit. `signal.throwIfAborted()` runs before the worker starts, so a stop that lands late still ends the run before any worker.
- **`openWorkerClient(target)`** runs `new MongoClient(uri, options)` and rebuilds the AWS credential provider from `aws`. See [decisions/aws-credentials-go-through-a-provider](../decisions/aws-credentials-go-through-a-provider.md).
- **A MONGODB-OIDC token goes to the worker as data.** A function cannot cross to a worker, so `nativeConfig` removes `OIDC_HUMAN_CALLBACK` and asks the token store for a token with `tokenForJob`. The store refreshes a token with less than 5 minutes left (`JOB_TOKEN_MIN_VALIDITY_MS`) and opens no browser. A connection with no OIDC store fails with `OidcSignInRequiredError`. `openWorkerClient` gives the driver an `OIDC_CALLBACK` that answers this one token. The driver asks a second time when the server refused that token or it expired. The callback then throws `OIDC_JOB_EXPIRED_TEXT`, or `OIDC_JOB_REFUSED_TEXT` before the expiry.

## Conventions

- `TransferFeature` runs under the outer operation of its route. It reports progress to the row with the operation id. A worker gets a `taskId` and posts messages, and it does not read the row.
- Cancellation: the operation's signal stops the run. `TransferFeature` terminates the worker, or asks the generate worker to stop (see the cooperative stop above).
- Errors: a worker posts an `error` message. The outer operation records the failure on the `operations` row.
- Logging: a worker's own code logs nothing. It reports through its messages. Never use `console.log`: see [pitfalls/console-log-in-sidecar](../pitfalls/console-log-in-sidecar.md).

## How to change the common things

- Add a new long-running task type: create the worker file under `workers/`. Add its payload schema to `workerProtocol.ts`. Add a runner to `WorkerRunners` and a `case` to the `switch` in `workerDispatch.ts`. Pass the runner in `workerEntry.ts`. Then add a method to `TransferFeature` that calls `createWorker` with the matching `workerType`.
- Add a connection setting that a worker needs: put it in the options that `nativeConfig` builds. If it is a function, turn it into data in `nativeConfig` and back into a function in `openWorkerClient`.

## Related

- [modules/services](services.md): service-side orchestration.
- [flows/query-execution](../flows/query-execution.md): the in-process query path, not a worker.
- [pitfalls/console-log-in-sidecar](../pitfalls/console-log-in-sidecar.md): applies to worker code.
