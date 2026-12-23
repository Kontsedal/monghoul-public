---
title: Write protection (src/shared/writeProtection.ts)
type: module
covers:
  - src/shared/writeProtection.ts @bc45e07a0488
  - src/shared/writeConfirmation.ts @687dfeb0fe2f
  - src/sidecar/query/previewProcedures.ts @b26d5dec1ddf
  - src/sidecar/providers/mongodb/script/dbProxy/writeGuard.ts @e5c3ea716986
  - src/sidecar/providers/mongodb/script/mongoQueryExecutor.ts @082bb2309f84
  - src/sidecar/providers/mongodb/script/sandboxGlobals.ts @1790b0cdc6b2
  - src/sidecar/providers/mongodb/script/streamFeature.ts @9c7aa4b5c022
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxy.ts @2410bf474fb9
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyCollection.ts @ff99dc42d285
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyAdmin.ts @1bc11df584e6
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyShell.ts @ee8863ffbce1
  - src/sidecar/providers/mongodb/script/dbProxy/dbProxyNotes.ts @b25a996ca096
  - src/sidecar/providers/mongodb/script/dbProxy/sentForm.ts @8b518c649ea6
  - src/renderer/utils/writeProtection.ts @8fc88cda449e
  - src/renderer/features/modals/prompts/confirmModal/protectionNotice.tsx @c5f29c6188c3
  - src/renderer/features/modals/prompts/confirmModal/index.tsx @95f04fc91e7d
  - src/sidecar/mcp/tools/connectionTools.ts @1a0e5852db79
  - src/sidecar/providers/assistant/providerApprovals.ts @50231faf3f2f
  - src/sidecar/mcp/approval/approvalGate.ts @81c4be3383cf
  - src/sidecar/connections/writeProtectionGuard.ts @8a0e8b3d3ca0
  - src/sidecar/providers/mongodb/catalog/collectionAdmin.ts @9187c2dd35f9
  - src/sidecar/providers/mongodb/catalog/databaseRename.ts @4398c07e9faf
  - src/sidecar/connections/indexProcedures.ts @c4a245549516
  - src/sidecar/connections/validationProcedures.ts @2d9795af8040
  - src/sidecar/platform/storage/schema.ts @c87350cf7b32
edges:
  - {type: related, target: mongodb-staged-edits.md}
  - {type: related, target: ../flows/query-execution.md}
  - {type: related, target: shared.md}
  - {type: related, target: mcp.md}
last_verified: 2026-12-22
confidence: high
---

# Write protection (`src/shared/writeProtection.ts`)

Write protection is a setting of one connection. When it is on, the app asks for a confirmation
before a destructive MongoDB operation runs. Read this page before you add a path that can write to
a server. Two functions answer two questions: `checkWriteProtection` for query text, and
`isProtectedTarget` for a structured action.

The trap: the text scan only drives the warning. The sidecar enforces protection in the driver
proxy, and a digest the renderer sends is the only bypass. Do not trust a flag from the renderer.

## Where the code is

| File | What it holds |
|---|---|
| `src/shared/writeProtection.ts` | `DESTRUCTIVE_OPERATIONS`, `checkWriteProtection`, `isProtectedTarget`, `protectsMore`. |
| `src/shared/writeConfirmation.ts` | `writeConfirmationDigest`, and `STALE_REVISION`, which the renderer reads too. |
| `src/sidecar/providers/mongodb/script/dbProxy/writeGuard.ts` | `createWriteGuard` and the method sets the driver proxy refuses. |
| `src/sidecar/providers/mongodb/script/dbProxy/dbProxy.ts` | The guarded `db`: asks the guard at each `db` call and raw command. `dbProxyCollection.ts`, `dbProxyAdmin.ts` and `dbProxyShell.ts` ask it for a collection, `db.admin()` and the shell helpers. |
| `src/sidecar/providers/mongodb/script/mongoQueryExecutor.ts` | `protectionOf` and the auto-run rules. |
| `src/sidecar/query/previewProcedures.ts` | `confirmsWrite`, `tab.executePreview` and `tab.executeGenerated`. |
| `src/sidecar/connections/writeProtectionGuard.ts` | `assertNotWriteProtected` and `bypassWriteProtection`. |
| `src/sidecar/mcp/approval/approvalGate.ts` | The re-check of protection when an approval runs. |
| `src/sidecar/mcp/tools/connectionTools.ts` | What `profile_list` says about protection. |
| `src/renderer/utils/writeProtection.ts` | `adminProtection` for the administration call sites. |

## What counts as destructive

`DESTRUCTIVE_OPERATIONS` holds a regex and a label for each operation:

| Bucket | Operations |
|---|---|
| Delete | `deleteOne`, `deleteMany`, `remove`, `findOneAndDelete` |
| Update | `updateOne`, `updateMany`, `replaceOne`, `findOneAndUpdate`, `findOneAndReplace` |
| Insert | `insertOne`, `insertMany` |
| Drop, index, rename | `drop`, `dropDatabase`, `dropCollection`, `createCollection`, `dropIndex`, `dropIndexes`, `createIndex`, `createIndexes`, `renameCollection`, `rename` |
| Database administration | `removeUser`, `setProfilingLevel` |
| Bulk | `bulkWrite` |
| Aggregation side effects | `$out`, `$merge`, quoted and unquoted |

The detection reads the text and builds no syntax tree. A comment that names `updateOne` is a false
positive. Clever indirection is a false negative. The scan catches obvious intent and is not a
sandbox.

## The per-connection setting

The connection's `write_protection` JSON column holds the setting
(`src/sidecar/platform/storage/schema.ts`):

```ts
interface WriteProtectionInput {
  enabled?: boolean;
  protectedDatabases?: string[];
  protectedCollections?: string[];
}
```

- `checkWriteProtection(config, dbName, code)` returns the detected operations, or an empty list
  when nothing needs protection.
- `isProtectedTarget(config, dbName, collectionName?)` asks the same scope question for an action
  with no text to scan. It uses the same OR logic and the same empty-lists rule, so one setting
  means one thing on every surface.
- `protectsMore(before, after)` says whether an edit protects something the old setting did not:
  protection turned on, widened to everything, or a name added to a list. The profile edit stops
  the connection's running queries when it holds. Turning protection off or narrowing it stops
  nothing.
- A missing `collectionName` means a whole-database action. It fails safe: any collection filter
  protects it. `protectedCollections` is a connection-wide list of bare names, and the sidecar
  cannot prove a database holds none of them without a listing.

| Lists state | Rule |
|---|---|
| `enabled` false or missing | No protection. |
| Both lists empty | Protect everything. |
| Only `protectedDatabases` set | Triggers when `dbName` is in the list. |
| Only `protectedCollections` set | Triggers when a collection used in the code is in the list. |
| Both set | Either match triggers. |

The scan extracts collection names with `/\.collection\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g`. It sees
only the literal `db.collection('name')` form. A variable argument is invisible to it.

## The confirm and the digest

- The query editor calls `checkWriteProtection` before it runs. A non-empty result opens a
  confirmation that lists the operations and the target.
- On a yes, the renderer sends `confirmedWrite: { digest }` with `tab.execute`. A no sends nothing.
- The server sets the bypass. It computes `writeConfirmationDigest` from the connection, its
  `configRevision`, the database and the code of the stored tab. It bypasses only when that equals
  the digest the renderer sent. Code edited after the confirm runs under the guard.
- A Run of a selection asks and hashes the selected text on both sides. A confirm of the whole code
  does not approve a selection, and the reverse holds too.
- `tab.executePreview` and `tab.executeGenerated` take `confirmedWrite: { digest }` the same way.
  `confirmsWrite` in `previewProcedures.ts` checks it. The renderer builds the digest in
  `aggregationBuilder.previewRunner.ts` and in `resultViewer.writes.ts`.
- The digest uses the revision and the database the result was read at (`QueryResult.source`), not
  the tab's current target. A changed revision makes the write rows read-only until the query runs
  again. `executeGenerated` refuses a write for a revision the profile no longer has
  (`STALE_REVISION`), protected or not. See [result-menus-binding](../flows/result-menus-binding.md).
- A digest covers the exact code it showed. It unlocks no other code and no other database, and it
  expires when the configuration revision changes.
- `executeGenerated` scans the source with `checkWriteProtection` first. A protected write with no
  digest answers "Write protection blocked" before an operation starts, so the refusal registers
  no operation and writes no log row.
- The apply of a MongoDB result's staged edits is one generated script, so it asks one confirm for
  all its changes, with the source's revision in the digest. A refusal writes nothing and keeps the
  draft. See [mongodb-staged-edits](mongodb-staged-edits.md).

## An assistant's query

- An approved assistant query does not use `tab.execute`. The card calls
  `providerApprovals.approveAndExecute` with `overrideWriteProtection`. The server bypasses only
  when the review carried a protection notice and the user ticked the override. It bypasses only on
  the connection and database the review named. A tab switched to another target is refused before
  anything runs.
- The MCP path runs the same check on assistant queries.
- An approval can outlive the protection its card showed. The deferred call in `approvalGate.ts`
  runs `writeProtection.check` after the scope check. When protection now applies and differs from
  the notice on the card (none, or another `target` or `scope`), the call runs nothing and answers
  `PROTECTION_CHANGED_TEXT`. The assistant asks again. A protection that is gone since the card
  was shown does not stop the call.
- A SQL or Redis profile has one switch for the whole profile. The MCP guard reads MongoDB
  connections only. The SQL and Redis paths of `query_execute` read the profile's `writeProtection`
  themselves. A write to a protected profile opens a review every time with this notice, and its card waits
  for the override. The user's Run asks MongoDB's confirm first. See
  [postgresql-writes](postgresql-writes.md).
- A grid edit that writes when it is saved (Stage edits off, on a SQL or a Redis profile) asks the
  same confirm as an Apply, before each write.

## An auto-run on open

A tab that runs its query on open (`origin: 'autoRun'` on `tab.execute`, sent by
`queryTab.controller.ts`) is a run that no user started. The server treats it as the strictest case.

- `protectionOf` in `mongoQueryExecutor.ts` gives the scan and the kernel a guard that protects
  every target, whatever the connection setting is.
- It takes no bypass, even when a digest is sent.
- Its sandbox origin is `autoRun`, so the network globals are withdrawn with
  `AUTO_RUN_NETWORK_DENIED_MESSAGE`.
- When the text scan refuses, or the driver guard refuses a call, the run ends stopped:
  `QueryResult.autoRunStopped` and `AUTO_RUN_STOPPED_TEXT`. A query that caught the refusal and
  went on still ends there. `createWriteGuard` reports each refusal through `onRefuse`, and the
  kernel keeps it as `observations.refusedWrite`.
- The user presses Run. That run is an ordinary one with the usual confirm.

## Administration actions

A sidebar drop, a rename or an index change is the destructive operation, so there is no text to
scan. Each procedure calls `assertNotWriteProtected` (`connections/writeProtectionGuard.ts`) and
takes an optional `bypassWriteProtection`. Without it, a protected target throws `FORBIDDEN` with
"Write protection blocked: <action> on "<target>"". The sidecar is the boundary, so a caller that
never saw a dialog (a second window, a stale client) is still stopped. The guard runs before
`runAdminWrite`, so a refused write registers no operation and files no log row.

| Action text | Procedure file |
|---|---|
| drop collection, clear collection, create database, create collection, drop database, rename collection | `collectionAdmin.ts` |
| rename database | `databaseRename.ts` |
| create index, drop index, rebuild index | `indexProcedures.ts` |
| change validation rules, remove validation rules | `validationProcedures.ts` |
| duplicate database into | `databaseTransfer.ts` |
| copy into collection | `dataTransfer/export/exports.ts` |
| setProfilingLevel | `monitoring/mongodbMonitoring.ts` |

Drop-then-insert imports in `dataTransfer/import/imports.ts` and the kill-operation check in
`monitoring/killProtection.ts` use the same guard.

- A rename guards its source. Both renames copy and then drop the original, so the old name is
  destroyed and the new name is a create.
- `rebuildIndex` has no dialog of its own. It asks only for a protected target, so a routine
  maintenance click on an unprotected target asks nothing.
- `adminProtection` (`src/renderer/utils/writeProtection.ts`) gives the call sites one wording
  and one flag. It raises the confirmation the action already showed and opens no second modal.
- `adminProtection` returns a struct and not a sentence. The struct is `{connectionName, dbName,
  collectionName}` in `confirmProps.protection`. `ConfirmProvider` draws it as a labelled warning
  strip above the message (`features/modals/prompts/confirmModal/protectionNotice.tsx`) and marks each quoted
  run in the message as an identifier chip. A call site writes only its own question.
- The struct type is `ConfirmProtection` in `platform/services/confirm.ts`. A controller passes plain
  data and no JSX, so a controller test can assert on the object. The four query-execution
  confirms fill in `operations` as well, and the strip draws them as chips.

## The driver proxy enforces it

`script/dbProxy/writeGuard.ts` is asked by the proxy (`script/dbProxy/dbProxy.ts` and the `dbProxy*.ts` files beside it) at every collection call, every
`db`-level call and every raw command. A method name the code computed at run time is a real call
by then. Bracket notation, an alias and a variable method name are all refused there, although the
regex never saw them. The tests are in `src/sidecar/providers/mongodb/script/dbProxy/__tests__/writeGuard.unit.test.ts`.

| Write that names no destructive method | How the guard stops it |
|---|---|
| `$out` or `$merge` into a protected collection from an unprotected one | `assertPipelineWrites` scopes the source and the destination, which can name another database. |
| `db.aggregate([... { $out } ])` | The proxy sets `hasWriteStage`. That flag also stops the auto-explain pass from running the write a second time. |
| `.out()` or `.addStage({ $merge })` on an aggregation cursor | The proxy inspects the cursor's stages, not only the pipeline argument. |
| `db.getSiblingDB('other')` | The new `Db` gets `guard.forDatabase(name)`, its own scope question on the same connection. |

- `db.runCommand` is `db.command` under a shell name and takes the same read-only allowlist
  (`READ_ONLY_COMMANDS`). `db.adminCommand` is refused on a protected database, as `db.admin()` is.
  On any other database, `db.adminCommand` and the `command` of the `db.admin()` handle are judged
  as commands on `admin`.
- A raw command is also judged by every database it writes to, wherever it runs
  (`commandWriteTargets`). It reads an aggregate's `$out` and `$merge`, also under `explain`,
  `mapReduce` with `out.db`, and the namespaces of `renameCollection`, `applyOps` and `bulkWrite`.
  Command names match in any case, because the server takes `mapreduce` for `mapReduce`. A
  cross-database command whose targets it cannot read is refused, and so are `copydb`, `clone` and
  `cloneCollection`. Those three are refused before the target check, so only an `explain` of one
  reaches `UNREAD_CROSS_DATABASE_COMMANDS`.
- **The guard reads what is sent.** Under a guard the proxy makes each command document and
  pipeline into its sent form once (`script/dbProxy/sentForm.ts`, a BSON round trip with the
  connection's serializer options). The guard judges that copy and the driver sends it. The BSON
  serializer reads a value after the guard does. So without the copy a value that answers
  differently on a second read shows the guard a read and sends a write. Such values are an
  accessor, a `Proxy`, a `toBSON` function or getter, a `Map`, an array index getter, or a push
  onto `cursor.pipeline`.
  `src/sidecar/providers/mongodb/script/dbProxy/__tests__/writeGuardSecondRead.unit.test.ts` and
  `src/sidecar/providers/mongodb/script/dbProxy/__tests__/writeGuardCommandForms.unit.test.ts` hold the cases. Each also holds positive
  controls: the same shapes with values that answer the same on every read are sent unchanged to
  the right database. `src/sidecar/providers/mongodb/script/dbProxy/__tests__/sentForm.unit.test.ts` shows the copy serializes to the same
  bytes.
- The copy costs one BSON round trip of the command or the pipeline: about 60 to 130 ms for 50,000
  small documents. `insertMany` and the other methods whose name decides
  are not copied, so their cost does not change. A plain document whose `$db` comes after other
  fields comes back with `$db` third, as the serializer writes a `DBRef`.
- A bulk builder (`initializeOrderedBulkOp`, `initializeUnorderedBulkOp`) is refused on a protected
  collection when it is made. Its `execute()` takes the run's signal, is noted as a write and is
  held until it settles (`holdBulkExecute` in `dbProxyCollection.ts`).
- `DESTRUCTIVE_DB_METHODS` holds `dropDatabase`, `dropCollection`, `createCollection`,
  `renameCollection`, `createIndex`, `removeUser` and `setProfilingLevel`. Only `dropCollection`,
  `createCollection`, `renameCollection` and `createIndex` pass their first argument to the guard as
  a collection name. The other methods are database-wide, so a collection-scoped protection does
  not let `setProfilingLevel('all')` or `removeUser(name)` through.
- `removeUser` is also judged as the command `dropUser`, which changes the server. So any protection
  on the connection refuses it, from `db` and from `db.admin()`.
- Each helper of `db.admin()` is judged as the command it sends (`adminHelperCommand` in
  `script/dbProxy/dbProxyCalls.ts`). A helper that list does not know is refused. A test fails when
  a driver upgrade adds one.
- `validate` is a read command, but not with `repair` or `fixMultikey`. `validateRepairs` in
  `writeGuard.ts` refuses both, whatever value but `false` they hold.
- The Cluster Monitor's profiler switch sends the same command outside the kernel. The
  `monitoring.setProfilingLevel` route judges it with `assertNotWriteProtected`.
- `Collection.db` answers the query's own wrapped `Db`, so `db.orders.db.collection('x')` is guarded.
- No driver object the script can hold gives out a raw handle (`ESCAPES_THE_PROXY` in
  `script/dbProxy/dbProxyBoundary.ts`). `db`, a collection, a cursor and the `db.admin()` handle refuse
  `client` and `s`. A cursor or change stream the proxy does not wrap, such as the result of
  `listCollections`, `listIndexes`, `watch` or `runCursorCommand`, is sealed by `sealHandle`. It
  also refuses `parent` and `db`. A `Collection` that `createCollection`, `renameCollection` or
  `collections()` resolves to is wrapped like `db.orders`. `src/sidecar/providers/mongodb/script/dbProxy/__tests__/dbProxyEscapes.unit.test.ts`
  holds the cases.
- Every path that runs user code takes the guard: `tab.execute`, `tab.executePreview`, the Explain,
  the generated writes and the query-result export.
- `StreamFeature.open` (`providers/mongodb/script/streamFeature.ts`) builds its guard with `createWriteGuard`. Three
  cases in `tests/integration/routers/dataTransfer/exportQuery.integration.test.ts` pin it. `export.exportQuery` does not
  need the tab to have a result, so a tab that never ran can be exported. The route refuses a tab
  whose query waits for the user's review, as `tab.execute` does. The export takes no
  `bypassWriteProtection`, because no confirm step on that path could carry it.

## An assistant can read protection and cannot write it

- `profile_list` reports a protected MongoDB connection's coverage: `everything`, or the named
  databases and collections. It omits the key for an unprotected connection, so the most-called MCP
  tool pays nothing in its payload. It says nothing of protection on another engine's profile. Without it, an assistant sees protection only by tripping it. Knowing
  first lets the assistant offer to prepare the query.
- No MCP tool writes `write_protection`, because a guard an assistant can disarm is not a guard. Reading it
  gives away no capability, because `writeGuard.ts` refuses the same operations in any case.
- `protectedDatabases` is filtered through `scope.allowsDatabase`. A protected database outside the
  scope is a name the allowlist hides, and a settings read must not leak it.
- `everything` is decided from the raw config, before that filter. The setting means protect
  everything only when both lists are empty. A list that the scope emptied reports as the specific
  things it is, because the blanket would tell a client that the connection protects more than the
  user set.
- Tests: `src/shared/mcp/__tests__/mcpScopeEnforcement.unit.test.ts` covers the leak case and the emptied-list case.
  `tests/integration/mcp/tools/dataTools.integration.test.ts` covers the blanket shape and the absent key.

## What it protects against, and what it does not

It stops a query, a script or an AI assistant's request from writing to a protected target through
the app. It is not a sandbox against a hostile script. The app's whole threat model, with its
known limits, is in [`docs/security-model.md`](../../docs/security-model.md).

- A script can still read anything the connection can read, and it can use the CPU and memory of
  the sidecar until its time limit.
- Server-side JavaScript cannot write. On MongoDB 7.0.50, `$where`, `$function`, `$accumulator`
  and a `mapReduce` map each fail with `ReferenceError: db is not defined`.
- A script that reaches its worker's realm through an injected function reaches no driver, so it
  sends nothing past the guard. It can still open its own connection to a server whose address
  and credentials it knows, and the guard does not see that
  ([modules/script-worker](../modules/script-worker.md)).
- A command that changes the server rather than documents is refused on a connection with any
  protection, wherever it runs and by every route. Such commands are `shutdown`, `killOp`,
  `setParameter`, replication, users and roles, `compact` and the like. Only the read-only allowlist and the data
  commands in `DATA_COMMANDS` (`writeGuard.ts`) pass, and a data command is judged by the database
  it writes to. The refusal of a raw command is final, because the text scan raises no confirm for
  it. `src/sidecar/providers/mongodb/script/dbProxy/__tests__/writeGuardServerCommands.unit.test.ts` holds the cases.

## What it is not

- It is not authorization. MongoDB's own access control is the authorization layer. This is a guard
  rail on a connection where the user already can write.
- It is not a sandbox. A user who wants to drop a collection can confirm and go on. The sidecar sets
  the bypass only when the digest matches the code it runs.
- The text scan is not exhaustive. An unusual call shape that evades the regex costs a missing
  dialog and not an unguarded write, because the proxy refuses it when it runs.

## How to change the common things

- **Add a destructive operation.** Append a `pattern` and `label` to `DESTRUCTIVE_OPERATIONS` for
  the warning. Add the method to `DESTRUCTIVE_COLLECTION_METHODS` or `DESTRUCTIVE_DB_METHODS` in
  `writeGuard.ts` for the enforcement. Only the second one stops the call.
- **Find why an operation is not detected.** Check whether its text matches the regex, and whether
  the call shape evades it.
- **Find why an administration action is refused or not.** Read `assertNotWriteProtected` in
  `src/sidecar/connections/writeProtectionGuard.ts`, the procedure that calls it, and `adminProtection`
  at the call site.
- **Edit the setting in the UI.** `ConnectionModal`
  (`src/renderer/features/modals/system/connectionModal/`) holds the `write_protection` fields.

## Related

- [shared](shared.md): where the file lives. It is pure logic with no I/O.
- [query-execution](../flows/query-execution.md): the path that consumes the check before a run.
- [postgresql-writes](postgresql-writes.md): the PostgreSQL profile's switch.
- [mcp](mcp.md): the assistant's approval path.
