---
title: Bun's DNS fails on SRV lookups, so dnsSetup.ts must run first
type: pitfall
covers:
  - src/sidecar/platform/dnsSetup.ts @1fadc8b91ec7
  - src/sidecar/app.ts @ba9512107000
  - src/sidecar/workerEntry.ts @ad5ed495499f
  - src/sidecar/dataTransfer/workers/exportCollection.ts @c94c523105b3
  - src/sidecar/dataTransfer/workers/importCollection.ts @5e3a8169a3e6
  - src/sidecar/dataTransfer/workers/copyCollection.ts @097e91aa740f
  - src/sidecar/dataTransfer/workers/generateData.ts @c4b193c3a048
edges:
  - {type: related, target: ../modules/sidecar-bootstrap.md}
last_verified: 2026-12-23
confidence: high
---

# Bun's DNS fails on SRV lookups, so `dnsSetup.ts` must run first

Bun's DNS fails on SRV lookups with some DNS servers, and a `mongodb+srv://` connection needs them.
So `src/sidecar/platform/dnsSetup.ts` sets known-good DNS servers, and it must run before any code
that opens a MongoDB client. Read this page before you reorder the imports of `app.ts` or add a worker. The first
import in `src/sidecar/app.ts` is:

```ts
import './platform/dnsSetup';
```

The code of that file is:

```ts
import dns from 'node:dns';
dns.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);
```

## Why this matters

Bun's `dns` module fails with some router and ISP DNS servers when it does SRV record lookups. A `mongodb+srv://...` URI needs SRV resolution to find the replica set members. With the OS default DNS, these connections fail some of the time or all of the time. The failure shows as a vague `ENOTFOUND` or as a hang at connect.

`dns.setServers` with a known-good public set (Google and Cloudflare) avoids the problem.

## What the fix costs

The SRV and TXT names of a `mongodb+srv` address go to those three public servers and never to the DNS
of the user's own network. So two connections fail that work in another tool:

- **The name exists only in a company's private DNS.** The public servers do not know it.
- **The network blocks DNS to outside servers.** No server answers.

The way round is a plain `mongodb://` address that lists the hosts, with the `replicaSet` and `tls`
options that the SRV and TXT records would give. A host name in it goes through the DNS of the system,
because `dns.setServers` changes `dns.resolve` and not `dns.lookup`. The app has no setting for the
DNS servers.

## Why it has to be first

`dns.setServers` changes the process. If a Mongo SRV lookup runs before it, that lookup can use the OS default. The import-order rule:

- `app.ts` makes it the first import line, so nothing else that `app.ts` imports runs before it. The
  process entry, `src/sidecar/index.ts`, runs earlier. It loads only the `bunV8Shim` and the host
  lines, then imports `app.ts`.
- Each worker file that opens a MongoDB client must do the same: `exportCollection.ts`,
  `importCollection.ts`, `copyCollection.ts` and `generateData.ts`, all in
  `src/sidecar/dataTransfer/workers/`. Each one imports `../../platform/dnsSetup` on its first line.
  The comment in `dnsSetup.ts` says the call is needed in the main process and in worker threads.
- `src/sidecar/workerEntry.ts` and `src/sidecar/dataTransfer/workers/workerDispatch.ts` do not import it. The runner files carry the import.

If you move the import lower in `app.ts`, or add a new worker file without the import, `mongodb+srv://` URIs can fail on user machines with bad router DNS. They can still pass on your machine.

## How to apply

- Do not reorder the imports in `app.ts`. Keep `dnsSetup` at the top.
- A new worker file that opens a Mongo client must import `'../../platform/dnsSetup'` on its first line.
- If a task needs different DNS servers, for example to follow user proxy settings, change this file. Do not bypass it.

## Why this is not an upstream fix

Bun's DNS behavior can improve. The patch is small, so keep it as a second defense after Bun fixes
the problem.

## Related

- [modules/sidecar-bootstrap](../modules/sidecar-bootstrap.md) covers the import order in `app.ts`.
- [modules/workers](../modules/workers.md) covers the worker entry points.
