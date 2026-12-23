# v2 store fixtures

These files are stores that a released v2 build writes, as SQL text. The first one is the input of
the 2.0 to 2.1 upgrade route. Never write to the committed files: load them into a temporary or
in-memory database first, inside one transaction with foreign keys off, as the v1 fixtures are
loaded.

## Provenance

`scripts/v2-store-fixture.ts` made every file in this folder, with `scripts/lib/v2StoreChild.ts`
and `scripts/lib/sqliteSqlDump.ts`. It exports `src/main`, `src/shared` and `package.json` at the
ref in the manifest and runs the child against that tree in its own process. So the 2.0 code
writes the store, and a store built at run time from today's head cannot stand in for it. Only
the npm packages come from the checkout that ran the script.

`manifest.json` records the date, the checkout revision, the generator files and their SHA-256,
and for each fixture its ref, its last stage, its input and that input's SHA-256, its own SHA-256,
the steps the child ran (`written`) and a row count per table (`counts`).
`src/sidecar/platform/storage/__tests__/v2StoreFixture.unit.test.ts` fails when a file no longer matches its hash.

A run is repeatable: the same ref, input and generator give the same bytes. The child fixes the
clock, `performance.now`, `crypto.randomUUID` and `crypto.getRandomValues` before the 2.0 code
loads. The served marker's ID comes from `node:crypto`, which that patch does not reach, so the
child sets it to fixed text after the writes. No step writes a secret, so no random IV enters
the store.

## What is here

`v2.0-mg01.sql`: the store of the 2.0 release candidate. Its ledger holds the ten 2.0
stages, from `v1-baseline` to `m07-tabs-drop-page-size`, with the app version `2.0.0-rc.1`, and the
store is marked served. It starts as the v1 seeded fixture `v1.14.1-legacy` (the `legacy` secret
state), upgraded by the 2.0 stages on a first launch. Then the 2.0 repositories and models write
the data only 2.0 code writes:

- catalog listings: the databases of the SCRAM profile, the collections of `shop` and of a new
  `analytics` database (a view and a collection with validation among them), and the indexes of
  `analytics.events`;
- a pin of `analytics.events` with its sidebar node, through the 2.0 pin owner;
- a favorite of the LDAP profile, which the 2.0 delete path then deletes with "keep the
  favorites", so the favorite keeps the name `Fixture LDAP` and no profile;
- a query tab that an assistant opened, with a stored result in the 2.0 payload: the operation
  ID, the run target and the payload version;
- six operation log rows, each with the fields its 2.0 writer stores:
  - a query and an assistant's query, from the 2.0 query executor's `logEntry`
    (`query/execution/mongoQueryExecutor.ts`), which takes the response through
    `prepareQueryResponse` under the fixture's own setting, so the row holds a stripped response;
    the 2.0 coordinator then hands the entry to `OperationLogsModel.create`;
  - an index create, from `logOperation`, as the 2.0 `connections/adminWrite.ts` writes it;
  - a completed collection export with the full local path of its file
    (`dataTransfer/exports.ts`, `{documentCount, filePath, format}`);
  - a failed collection export whose error message names the full path of the file it could
    not open, as the worker raised it;
  - a cancelled database import with the full path of its folder and no error
    (`dataTransfer/imports.ts`, `{dirPath, format}`);
  The transfer rows are the `OperationLogsModel.create` calls of their 2.0 writers, with the
  same fields: the writers' MongoDB runs and workers are not needed for the rows they store.
  The paths and the folder in the error are the input of stage 15 (`p01-legacy-log-redaction`);
- an MCP audit row with the v2 identity columns: the operation ID, the submitted and executed
  digests, and the user's change before approval.

One row is written by SQL, because no 2.0 route writes one: the profile `fixture-conn-future` of
the provider `test-kv`, which no build registers.

## What the child does not run

The child opens the store and writes through the 2.0 models, but it does not run the rest of a
2.0 launch:

- the startup sweeps of 2.0 `app.ts` (the secrets sweep, `expireStalePending`,
  `clearStaleExecutingFlags`) and `recordLaunch`, so `ui_state.last_version` stays NULL and
  `launch_count` stays 0;
- `MCPActivityModel.record`: the MCP audit row goes through `MCPActivityRepository`, so
  `mcp_activity.args_full` is NULL although the activity mode is `full`, and `args_summary` is
  the child's own.

No upgrade stage reads these values. The manifest records the npm packages the child ran with:
each runtime dependency of the ref, with the ref's range and the installed version
(`packages`). `src/sidecar/platform/storage/__tests__/v2StoreFixture.unit.test.ts` checks that the generator files still hash to
`generatorSha256`.
