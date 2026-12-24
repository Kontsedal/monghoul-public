# `tests/` — the server-side suites

**Topology, commands, CI jobs and the traps live in [`.wiki/guides/testing.md`](../.wiki/guides/testing.md).**
Read that first. This file covers only what is specific to the files in this directory: the cases
whose shape is surprising, and why.

The unit and client tests sit beside their subjects, in `__tests__` folders under `src/`,
`scripts/` and `.storybook/`. This folder holds what has no single subject:

- `integration/`, the server integration suite, under `bun test`;
- `clientIntegration/`, the client integration suite, under Vitest and documented in
  [`.wiki/guides/client-architecture.md`](../.wiki/guides/client-architecture.md);
- `rules/`, the rules over the whole tree, such as the client boundaries and the naming of tests;
- `helpers/`, the shared helpers, with the client ones in `helpers/client/`, imported as `@tests/...`;
- `fixtures/`, the fixture files.

There is no Playwright suite. `tests/clientIntegration/` covers the app end to end, and the flows
no automated suite can reach are in
[`.wiki/guides/manual-testing.md`](../.wiki/guides/manual-testing.md).

## Tests that are not what their name suggests

**`schemaParity.unit.test.ts` is a drift check.** The test helper runs the head `createTables()`, and
this test compares a test database with a fresh store of the real `AppDatabase`: columns, foreign
keys, UNIQUEs, CHECKs, indexes and the connection pragmas. It also compares every Drizzle table with
the head columns. It builds the real store in a child process (`tests/helpers/store/dumpRealSchema.ts`)
because `AppDatabase` is a singleton that grabs the log file and reads `appPaths` at import.

**`mcp/toolCategories.unit.test.ts` is also a drift check.** `toolCategories.ts` says "every tool
registered with `server.tool(...)` MUST appear here". `mcpServer.ts` only logs a warning and leaves
an uncategorised tool permanently ENABLED, outside the lazy-loading scheme. The test boots the real
server under `MONGHOUL_MCP_EXPOSE_ALL` and compares the registered surface against the map in both
directions. If it fails, the message names the offending tool.

**The telemetry tests are a privacy gate.** Telemetry sends only when `initialized && enabled`, and most of
the file is attempts to get an event out of a service that never got consent — before `init`, after
`setEnabled(false)`, after `shutdown`, and on the failure paths where an exception could leave a
flag half-set. The provider is a recording stub and the assertion throughout is whether a call
reached it at all, since that is the moment data would leave the machine.

**`routers/operations/operationLogsRetention.integration.test.ts` writes through the MODEL, not the DB.** Retention is
enforced inside `operationLogsRepository.create`, so the direct SQLite inserts the sibling
`operationLogs.integration.test.ts` uses would bypass the thing under test. The router has no "create a log"
procedure — production writes go through `executeWithLogging` — so `app.operationLogsModel` is
exposed on the harness as the narrowest seam that still runs the real write path. `create` mints
its own `nanoid` and ignores any id in the payload: identify rows by the id it RETURNS.

## `tests/integration/` (needs Docker)

Full flows against real MongoDB instances: `auth/` (SCRAM, X.509, LDAP, Kerberos, SSL,
username/password), the connection suites at the top level (basic connection, options, SSH tunnel,
SSH with auth, replica set, sync, services), and `routers/` (connection tree, connection secrets,
tabs, workspace, documents, snippets, sidebar tree, users, atlas, data transfer, monitoring, MCP,
operation logs + retention, themes), plus `providers/`, `query/`, `storage/` and `workers/`.
A folder over 20 tests splits by concern. `routers/` has `workspace/`, `dataTransfer/`, `query/`,
`sidebar/`, `operations/` and `connections/`. `mcp/` has `approval/`, `transport/` and `tools/`.
Each engine folder under `providers/` mirrors its source folder, such as `client/`, `catalog/`,
`run/`, `writes/` and `transfer/`, and keeps its fixture test and its profile tests at its root.
`providers/profile/` holds the profile tests every engine shares, and `providers/mongodb/` the
MongoDB feature tests.

**`atlas.integration.test.ts` and `connectionSecrets.integration.test.ts` make no network calls.** The Atlas router that
`api.ts` composes takes no client factory, so `discoverProject`/`saveCredentials` cannot be driven
without a live Atlas; those two are asserted on their input schema only. What IS driven is the
half carrying the security properties — `getConfigState` never returning the stored private key, and `probe`'s two short-circuits (not an
Atlas host / credentials incomplete), its only paths that make no API call. `connectionSecrets.integration.test.ts`
covers the same ground one layer down: that secrets reach the `auth_config` column as `$ENC$`
envelopes, that legacy plaintext rows still read, and what happens when a row cannot be decrypted.

**`dataTransfer.integration.test.ts` runs the real workers.** Export, import and generate do their work in a
worker thread spawned from `Bun.main`; the app sets that path at boot via `setBundlePath`, and the
test points it at `src/sidecar/index.ts` — the same thing dev mode does. So those tests drive the
actual worker and then assert on the real side effect (documents in Mongo, bytes on disk), waiting
on the operations registry the way the UI does rather than on the mutation's return.

**`users.integration.test.ts` runs in the main pass.** Its header records the native crash that once forced
it into a second process, which is what a return of that crash would look like.

## `tests/helpers/`

- `database.ts`: a fresh app database (temp-file SQLite, the head schema from `createTables()`)
- `testApp.ts`: wires models, repositories and the tRPC router for integration tests
- `repoRoot.ts`: `REPO_ROOT`, the root every test builds a path from
- `v1Launch.ts`: a frozen copy of the 1.14.1 launch code, for `v1StoreFixtures.unit.test.ts`

The other helpers sit in three sub-folders:

- `servers/`: the engine fixtures and the test servers, such as `docker.ts`, `mongo.ts`,
  `postgresFixture.ts`, `redisFixture.ts` and `sshTestServer.ts`
- `store/`: the store and schema helpers and their child processes, such as
  `dumpRealSchema.ts`, the child-process schema and pragma dump `schemaParity.unit.test.ts` needs
- `app/`: the helpers that drive the app, such as the test SQL and key-value providers
