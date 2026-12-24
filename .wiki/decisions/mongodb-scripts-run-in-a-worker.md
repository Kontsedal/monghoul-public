---
title: MongoDB scripts run in a worker of their own
type: decision
covers:
  - src/sidecar/providers/mongodb/script/worker/scriptHost.ts @7808729c04b4
  - src/sidecar/providers/mongodb/script/worker/scriptPool.ts @7f100f1ec01b
  - src/sidecar/providers/mongodb/script/worker/scriptWorkerMain.ts @890ce4668040
  - src/sidecar/providers/mongodb/script/mongoKernel.ts @f704f67ea9cd
  - src/sidecar/providers/mongodb/script/sandboxGlobals.ts @1790b0cdc6b2
edges:
  - {type: related, target: ../modules/script-worker.md}
  - {type: related, target: ../flows/query-execution.md}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/script/worker/__tests__/scriptWorker.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/mongodb/script/__tests__/sandboxHostRealm.unit.test.ts}
last_verified: 2026-12-23
confidence: high
---

# MongoDB scripts run in a worker of their own

A MongoDB query tab holds JavaScript, and the sidecar runs it in a worker thread while the database
driver stays in the sidecar. This page says why, what the other options were, and what the worker
costs. Read it before you move the script or the driver to another thread. The trap: the worker is
not a sandbox.

## The problem

A `vm` context on the sidecar's main thread, beside the drivers, the store and the token, has two
faults:

- A loop after the script's first `await` holds the sidecar's one event loop. The `vm` timeout
  covers only the code up to the first `await`, so the app cannot stop the script, and every other
  call waits.
- A host function's `.constructor` is the host `Function`. So
  `faker.seed.constructor('return process')()` returns the sidecar's `process`. From there a script can read the store, the token
  and every connection's client.

## The options

| Option | Stops a spinning script | Keeps the sidecar's objects out of reach | Cost |
|---|---|---|---|
| Keep the `vm` context on the main thread | no | no | none |
| A child process per run | yes | yes | a process start per run, about 100 ms or more, and a second runtime in the package |
| A worker thread per run, with the driver in the sidecar | yes | yes | a message per database call, and a worker start |
| A worker thread with its own driver and client | yes | no: the worker would hold the credentials | a connection per run |
| A JavaScript engine in WebAssembly, such as QuickJS | yes | yes | no Node.js APIs, no libraries; every script would change |

The worker with the driver in the sidecar is the one that keeps every guard where it was. The
write guard, the confirm digest, write protection and the explain still run in the sidecar,
on the calls the worker asks for.

## What it does not do

The worker is not a sandbox. Bun gives a worker no permission model, so a script that uses a host
function's `.constructor` reaches the worker's `process`, `fetch` and `Bun.spawn`. It can read
files, open connections and start programs. `docs/security-model.md` states this limit, and
`src/sidecar/providers/mongodb/script/__tests__/sandboxHostRealm.unit.test.ts` pins what each route
reaches.

## What it costs

- **One run costs about 2 ms more** than on the main thread, at the speed a person presses Run.
- **A burst of runs waits for a worker to load**, 10 to 20 ms for each one it starts. Several tabs that run
  on open show this once, at the start of the app.
- **A large read costs up to about 20% more.**
- **Each waiting worker holds about 25 MB.** So the pool keeps two at rest, grows to six in a burst, and
  shrinks after 30 seconds with no run (`scriptPool.ts`).

These costs depend on two choices, so keep them:

- A read sends the raw BSON bytes of the driver, which the worker decodes, and `for await` reads ahead in
  growing batches. Without them a large read costs more than twice as much in the worker.
- A library that a script names loads on its first use. A worker that loaded all of them would start
  several times slower.

The crossing marks a BSON value with a `Map`, so no document key can read as a mark
([modules/script-worker](../modules/script-worker.md)).
