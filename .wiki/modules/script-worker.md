---
title: The script worker and its port protocol
type: module
covers:
  - src/sidecar/providers/mongodb/script/worker/scriptHost.ts @7808729c04b4
  - src/sidecar/providers/mongodb/script/worker/scriptCalls.ts @edd4f5ee6a0c
  - src/sidecar/providers/mongodb/script/worker/scriptPool.ts @7f100f1ec01b
  - src/sidecar/providers/mongodb/client/bson.ts @1e77ffa6d4fb
  - src/sidecar/providers/mongodb/script/worker/scriptWorkerMain.ts @890ce4668040
  - src/sidecar/providers/mongodb/script/worker/scriptProtocol.ts @29186ff6e40c
  - src/sidecar/providers/mongodb/script/worker/scriptStubs.ts @5943a3add2ca
  - src/sidecar/providers/mongodb/script/worker/scriptSurface.ts @305be30159b6
  - src/sidecar/providers/mongodb/script/worker/scriptValues.ts @b84456dc0214
  - src/sidecar/providers/mongodb/script/worker/scriptResults.ts @bf741639d98d
  - src/sidecar/providers/mongodb/script/worker/scriptFunctions.ts @7c0ff2c6f80d
  - src/sidecar/providers/mongodb/script/mongoKernel.ts @f704f67ea9cd
  - src/sidecar/index.ts @853d6568a940
edges:
  - {type: related, target: query.md}
  - {type: related, target: ../flows/query-execution.md}
  - {type: related, target: ../decisions/mongodb-scripts-run-in-a-worker.md}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/script/worker/__tests__/scriptHostHostile.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/script/worker/__tests__/scriptWorker.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/script/__tests__/sandboxHostRealm.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/query/scriptWorkerParity.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/query/scriptFunctions.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/script/worker/__tests__/scriptValues.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/script/worker/__tests__/scriptWorkerLifetime.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/query/scriptWorkerLifetime.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/query/scriptWireKeys.integration.test.ts}
last_verified: 2026-12-23
confidence: high
---

# The script worker and its port protocol

A MongoDB script runs in a `node:worker_threads` worker, inside a `vm` context there. The driver,
the client, the guarded proxy, the write guard and the store stay in the sidecar. The worker sends
each database call to the sidecar as a message and gets the answer back. Why it is built this way,
and what it costs, is in
[decisions/mongodb-scripts-run-in-a-worker](../decisions/mongodb-scripts-run-in-a-worker.md). Read
this page before you add a message, a value kind or a method that a script can call.

## The two sides

```
 sidecar main thread                                   script worker (one per run)
 ─────────────────────                                 ─────────────────────────────
 runMongoKernel                                        scriptWorkerMain.run
   createDbProxy (guarded)                               vm context: buildQuerySandbox
   runScript ── takeWorker ─────── start {data} ──────▶   db = createScriptStubs(port)
     │                                                    compileUserCode, runInContext
     │   ◀── open / chain / call / batch / bulk / log ──  each db call is a message
     │   validate (parseScriptMessage, scriptSurface)
     │   run it on the proxy, keep the handle
     │   ── reply {seq, ok, value | error, raw?} ──────▶   decode, resolve the call
     │   ◀── done {value | handle, maps} / failed ──────
   materialize, explain, serialize                     the worker is never reused
   on Stop: settle calls, terminate()
```

`src/sidecar/index.ts` is the entry of both. When `workerData.kind` is `mongo-script`, it runs
`scriptWorkerMain.ts` and nothing else of the sidecar. The worker starts with `env: {}` apart from
`TZ`.

## The messages

The sidecar checks every message from the worker with `parseScriptMessage` (`scriptProtocol.ts`).

| From | Message | What it does |
|---|---|---|
| worker | `ready` | The worker loaded and waits for `start`. |
| sidecar | `start {data}` | The code, the database, the origin, the time limit, and the collection a tab names. |
| worker | `open {id, target, method, args}` | A call that returns a cursor, a change stream or a bulk builder, such as `find`. No answer: a failure shows at the next awaited call on it, or fails the run at its end. |
| worker | `chain {id, method, args}` | A cursor method that returns the cursor, such as `sort` or `limit`. |
| worker | `call {seq, target, method, args}` | Any other call. The sidecar answers with `reply`. |
| worker | `batch {seq, id, max}` | Up to `max` documents of a cursor, at most `MAX_BATCH` (10,000). |
| worker | `bulk {seq, id, steps, options}` | A bulk builder's recorded steps, run as one `execute`. |
| worker | `log {entry}` | One `console` or `print` line. |
| worker | `done {value \| handle, maps, answer}` | The script's value, or the handle of a cursor it returned. |
| worker | `failed {error}` | The script threw. |
| sidecar | `reply {seq, ok, value \| error, raw?}` | The answer to `call`, `batch` or `bulk`. |
| sidecar | `map {id, docs}` | Documents of a returned cursor for the worker to pass through its `map` functions. The run's Stop and time limit cover it. |
| worker | `mapped {docs}` | The documents after `map`. |

A target is `db`, `collection`, `admin` or the id of a handle the run opened. The sidecar accepts
only the methods in `scriptSurface.ts` and only the handles that run opened: `createScriptCalls`
(`scriptCalls.ts`) holds the handles and runs each call. `runScript` (`scriptHost.ts`) owns the
worker, the replies and the run's end. The 10,001st handle ends the run (`MAX_HANDLES`), and so does
a message the sidecar cannot read. A call past 1,000 in flight gets an error reply, and a log
message past 501 is dropped (`SCRIPT_LIMITS`).

## How a value crosses

`postMessage` copies by structured clone, which drops every class. `scriptValues.ts` handles the
rest. A value that needs more than the clone crosses as a **mark**: a `Map` with one entry, whose
key names the kind and whose value holds the data.

| Kind | What crosses | The data |
|---|---|---|
| `oid` | an `ObjectId` | its hex string |
| `bson` | any other BSON value | canonical Extended JSON of `{ v: value }` |
| `script` | an object the script built, in its own realm | its fields; it comes back as an object of another realm (`newScriptObject`), so the result serializer can still tell that the script built it |
| `class` | `BulkWriteResult` or `WriteError` | `[name, fields]`, rebuilt with the driver's methods (`scriptResults.ts`) |
| `map`, `set` | a `Map` or a `Set` of the value | its entries |

Only a mark crosses as a `Map`, because a `Map` in a value crosses as a mark of its own. A document
is a plain object or an array, so no key of a document can read as a mark. A plain object with a key
such as `__monghoulOid` was rejected as the mark: a document with that key would lose its sibling
fields or fail the read.
`src/sidecar/providers/mongodb/script/worker/__tests__/scriptValues.unit.test.ts` crosses documents
with such keys, and `tests/integration/query/scriptWireKeys.integration.test.ts` reads and writes
them on the fixture.

- A BSON value is known by the bson version symbol its class carries, `@@mdb.bson.version`, not by
  its `_bsontype` key. So a plain document with a `_bsontype` field crosses as a document.
- A plain object costs one prototype check. 1,000 documents with an `ObjectId` each cross in about
  1.1 ms, and 1,000 plain documents in about 0.45 ms.
- A mark of no known kind, or with data of the wrong kind, throws on read. Only a hostile worker
  sends one.
- An error crosses with its name, message, code, `codeName`, `errorLabels`, `errInfo`,
  `writeErrors` and `keyValue`. A field that cannot cross is left out.
- A function or a symbol is left out, as the driver's serializer leaves it out. The exception is a
  place where the server runs JavaScript: `$where`, a `$function` body, an `$accumulator` part, and
  `map`, `reduce` and `finalize` of a `mapReduce` command. There the function crosses as a BSON
  `Code` of its source (`scriptFunctions.ts`). A source that does not read as a function
  expression, such as a method in short form or a built-in, fails the run.

## How a run settles

Every message handler of the host settles the run once, whatever it throws. The host reads the
script's value before it marks the run ended, so a value it cannot read fails the run. Any error a
handler throws goes to one place, which ends the run with that error and terminates the worker. An
answer the host cannot send crosses as an error reply, so the script's call still settles. The
worker rejects a call whose reply it cannot read.

## Reads

For a read the worker asked for (`next`, `tryNext`, `toArray`, `batch`), the sidecar sets the
driver's `raw` option around the read and sends the BSON bytes. The worker decodes them with the
cursor's own options. `for await` and `forEach` read ahead in batches that grow from 100 to 5,000.
A change stream is read one event at a time. A cursor with a `map` reads documents, not bytes,
because the sidecar applies an identity `map` to record that the shape changes.

## The warm pool

`scriptPool.ts` keeps workers loaded and waiting for `start`: `IDLE_AT_REST` (2) at rest. Taking
one starts its replacements at once. Each further run in the last second raises the number by one,
up to `IDLE_AT_MOST` (6). So a burst or several tabs at once do not wait for a worker's start. After 30 s with no run the pool goes back to two (`shrinkScriptPool`). A worker
that ran a script is never reused: the kernel terminates it when the run settles, and
`takeWorker` hands out only a worker that ran nothing. `warmScriptWorkers` starts the two after the
handshake (`app.ts`), so the first query does not pay a worker's start. `stopWarmScriptWorker` ends
the waiting ones at sidecar shutdown, and `endScriptWorkers` ends every one, a running one
included, for a test that may leave a script spinning. The libraries `faker`, `luxon`, `dayjs`, lodash and zod load on a
script's first use of the name, so a waiting worker holds only `bson` and the shell helpers.

## One copy of bson

The sidecar and the worker take BSON from `src/sidecar/providers/mongodb/client/bson.ts`, which requires the driver's
copy, `bson.cjs`. An ESM import of `bson` loads `bson.node.mjs`, whose classes fail `instanceof`
against the driver's values. `src/sidecar/providers/mongodb/client/__tests__/bson.unit.test.ts` holds the rule. In a script, each
shell constructor answers `instanceof` by the value's `_bsontype`, as the MongoDB shell does
(`sandboxGlobals.ts`, `tests/integration/query/scriptInstanceof.integration.test.ts`). Only a BSON value, known
by the bson version symbol of its class, answers true: a document with a `_bsontype` field does
not.

## Stop

The kernel keeps its abort listener armed until the run settles, not only until the script ends. A
cursor the script returned still runs the script's `map` functions in the worker while the sidecar
reads the result (`mapDocs`). Stop, a newer run and the time limit end that too. On any of them the
kernel calls `terminate()` on the worker, then waits for the calls already sent to the server to
settle before it closes the run's cursors. Each call takes the run's signal (`issueCall` in
`dbProxyCalls.ts`). The `db.admin()` helpers that wrap `Admin.command`, which takes none, go as
their command through `Db.command` on the admin database (`ADMIN_COMMAND_HELPERS`). A call with no
place for the signal, such as `validateCollection`, which would copy it into its command, is held
only until the signal aborts.
`src/sidecar/providers/mongodb/script/dbProxy/__tests__/dbProxyCalls.unit.test.ts` stops each
helper, and `tests/integration/query/adminHelpers.integration.test.ts` stops a full validate on the
fixture. A stopped run that sent a write is `unknown`. The export stream keeps its listener until
the stream closes.

A worker that exits, fails or is ended answers nothing more. The run's end and every `mapDocs`,
pending or later, reject with that error. Nothing awaits a dead worker.
`src/sidecar/providers/mongodb/script/worker/__tests__/scriptWorkerLifetime.unit.test.ts` and
`tests/integration/query/scriptWorkerLifetime.integration.test.ts` stop a map that never returns, at
the time limit, on Stop and when the worker exits. They also check that a later or a parallel run
sees nothing another script left.

A stopped cursor is closed by the driver, which sends its `killCursors` itself. The run skips a
cursor the driver reports `killed`. See
[pitfalls/a-cursor-a-script-leaves-open-stays-on-the-pooled-client](../pitfalls/a-cursor-a-script-leaves-open-stays-on-the-pooled-client.md).
