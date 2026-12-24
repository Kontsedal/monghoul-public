---
title: Grid edits of a SQL result, the sidecar (capture, snapshots, prepare and apply)
type: module
covers:
  - src/sidecar/providers/postgresql/writes/postgresqlEditShape.ts @7adaba33979d
  - src/sidecar/providers/postgresql/writes/postgresqlEditCapture.ts @192fd6c53a6f
  - src/sidecar/providers/postgresql/writes/postgresqlEditSnapshots.ts @c662840c3426
  - src/sidecar/providers/sql/writes/sqlEditSnapshots.ts @7789f6064234
  - src/sidecar/providers/postgresql/writes/postgresqlEditStatements.ts @1843041157da
  - src/sidecar/providers/sql/writes/editInputError.ts @c829a1fd238a
  - src/sidecar/providers/postgresql/writes/postgresqlMutations.ts @de20fa74c75f
  - src/sidecar/providers/sql/writes/sqlMutationStore.ts @760347675d32
  - src/sidecar/providers/postgresql/writes/postgresqlMutationApply.ts @381847dc70c8
  - src/sidecar/providers/postgresql/writes/postgresqlMutationExecutor.ts @f732196f98d6
  - src/sidecar/providers/sql/writes/sqlRecordedWrite.ts @c1e3ceefcc08
  - src/sidecar/providers/postgresql/run/postgresqlExecutor.ts @9537c155c4fc
  - src/sidecar/providers/providerRegistry.ts @1cb24240ea43
  - src/sidecar/providers/run/operationResults.ts @1653f0c799a8
  - src/sidecar/query/actions/providerMutations.ts @f1f2f557c902
  - src/shared/providers/postgresql/postgresqlEdit.ts @88c89df962b3
  - src/shared/providers/sql/sqlEdit.ts @fb1927449f62
edges:
  - {type: uses, target: postgresql-edits.md}
  - {type: uses, target: postgresql-reads.md}
  - {type: uses, target: postgresql-parser.md}
  - {type: related, target: postgresql-writes.md}
  - {type: related, target: clickhouse-edits.md}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/writes/__tests__/postgresqlEditShape.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/writes/__tests__/postgresqlEditSnapshots.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/sql/writes/__tests__/sqlEditSnapshots.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/writes/postgresqlEditCapture.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/writes/__tests__/postgresqlEditStatements.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/writes/__tests__/postgresqlMutations.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/writes/__tests__/postgresqlMutationApply.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/writes/providerMutationsRoute.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/writes/providerMutationsApply.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Grid edits of a SQL result, the sidecar

This page covers the sidecar's part of a grid edit. It says which read may be edited, how the
capture reads the row versions, and how the snapshot store keeps them. It then covers the batch of
statements, prepare and apply. The map of all the parts is [postgresql-edits](postgresql-edits.md).

The trap: the apply finds a row by its key and its row version (`tableoid`, `xmin`, `ctid`). A
statement that changes no row is a conflict and rolls back the whole batch. Do not loosen the
predicate to make a conflict go away.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/postgresql/writes/postgresqlEditShape.ts` | `editableSelect`: the SELECT shape that may be edited. |
| `src/sidecar/providers/postgresql/writes/postgresqlEditCapture.ts` | `captureEdit`, `readEditCatalog`, `editFingerprint`, `hasEditCodec`, `hasKeyCodec`, `insertDescriptor`. |
| `src/sidecar/providers/sql/writes/sqlEditSnapshots.ts` | `SqlEditSnapshots`: the store of every engine. `PostgresqlEditSnapshots` is its subclass. |
| `src/sidecar/providers/postgresql/writes/postgresqlEditStatements.ts` | `buildEditBatch` and `codecRefusal`. |
| `src/sidecar/providers/sql/writes/sqlMutationStore.ts` | `SqlMutationStore`: the preview and the claim of every engine. |
| `src/sidecar/providers/postgresql/writes/postgresqlMutations.ts` | `PostgresqlMutations`: prepare and the fingerprint check. |
| `src/sidecar/providers/postgresql/writes/postgresqlMutationApply.ts` | `mutationBody`: the body of the apply's transaction. |
| `src/sidecar/providers/postgresql/writes/postgresqlMutationExecutor.ts` | `createPostgresqlMutationExecutor`: the coordinator's executor of `row-changes`. |
| `src/sidecar/query/actions/providerMutations.ts` | The routes `editState`, `prepare`, `applyBatch`, `discard` and `setPending`. |
| `src/shared/providers/postgresql/postgresqlEdit.ts` | The change types, `PG_MUTATION_LIMITS`, `PgPreparedMutation`, `ROW_CHANGES_COMMAND`. |

## Which read may be edited

- The executor's `readEditRefusal` (`postgresqlExecutor.ts`) refuses before any capture. It gives
  `read-only` for a read-only profile, and `shape`
  for a statement that is not a cursor read of the editable shape.
- `editableSelect` takes one SELECT of one table, with plain columns or `*`, and WHERE, ORDER BY,
  LIMIT and OFFSET. A join, a CTE, DISTINCT, GROUP BY, HAVING, a window, a lock, SELECT INTO,
  VALUES, a set operation, a computed column or a subquery gives `shape`.
- The shape is the first gate and not the proof. The capture maps each result column to the table
  by the driver's relation OID and attribute number.
- Only a tab's read captures. An MCP read or an approval run with no tab has no snapshot route, so
  it does not capture and does not fill the store.
- A refused read keeps its refusal in the store, so the window can say why.

## The capture

- `PostgresqlReads.run` with `edit` calls `captureEdit` after the result fits its budget. The
  capture runs in the read's REPEATABLE READ transaction and on its lease, in the savepoint
  `monghoul_edit`, which it rolls back at the end.
- The capture sets `search_path` to `pg_catalog, pg_temp`, so a temporary type or table cannot stand
  in for a catalog name.
- Its budget is the lesser of 2 s (`EDIT_CAPTURE_BUDGET_MS`) and the read's own deadline. Before
  each query it sets `statement_timeout` to the time left. With no time left it refuses `capture`.
- The capture is a step of the run, so a Stop cancels it. The store gets the snapshot only after the
  cleanup, and only when the run was not stopped or timed out.
- A failure or a slow catalog gives a refusal and never an error. The result stays a read.
- The catalog queries pass the driver's own parsers (`PARSED`), because the read's client keeps each
  value as text, and a boolean `f` would read as true.
- `readEditCatalog` reads the relation, its attributes with `format_type`, and the primary key.
  `editFingerprint` hashes them with SHA-256: the relation's kind, rules, row security and
  privileges, each attribute's name, type, NOT NULL, default expression, identity, generated flag
  and privileges, and the key.

### The refusals of a whole result

| Refusal | When |
|---|---|
| `columns` | A result column names no table, another table, or the same attribute twice. |
| `relation-kind` | A view, a foreign table, a system table: any relation kind other than `r` or `p`. |
| `inheritance` | A partitioned table, a partition, or a table in an inheritance tree. |
| `rules` | The table has rules. |
| `no-select-privilege` | No SELECT on the whole table. `xmin`, `ctid` and `tableoid` need it. |
| `no-key` | No primary key, or a deferrable one. |
| `key-columns` | A key column is not in the result, holds NULL or a cut value, or has no exact comparison. |
| `capture` | The catalog is gone, the budget ran out, or a row was not found exactly once. |

### The row versions

- `captureRows` joins the key values of the loaded rows through a parameterized VALUES list, 100
  rows a batch (`EDIT_CAPTURE_BATCH`), against `ONLY` the table.
- Each key column is cast to its catalog type and compared with `OPERATOR(pg_catalog.=)`.
- Each row must match exactly once. A row that the join does not find, or finds twice, refuses the
  whole result.

### The column facts

- `columnRefusal` gives `key`, `identity`, `generated`, `type` (no codec) or `no-update-privilege`.
- `hasKeyCodec` takes the listed built-in scalars, an enum, and a string type from `pg_catalog`.
  JSON, bytea and the float types are not keys, because they have no exact `=`.
- `hasEditCodec` also takes an array, a domain, a range, a multirange and a composite. The value
  goes to the server as text with its cast, and the type's input function refuses a bad literal.
- A base type outside that list has no codec, such as `inet` or an extension's `citext`. An array or
  a domain over it, such as `citext[]`, edits as text.
- An enum sends its labels in sort order, also through a domain, when it has 500 labels at most
  (`ENUM_LABELS_MAX`). A domain sends its base type, which picks the editor in the window.
- `insertDescriptor` lists each column an INSERT may name, also the columns the SELECT left out. It
  skips identity and generated columns. A required column the login cannot write gives the refusal
  `required-column`, and no INSERT privilege gives `no-insert-privilege`.

## The snapshot store

- `SqlEditSnapshots` is session-only. Nothing is stored, so a restart ends each snapshot.
- A snapshot lives 30 minutes from its read (`EDIT_SNAPSHOT_TTL_MS`). The store keeps 20
  snapshots and 32 MiB at most, and drops the oldest first. The apply checks each row's version,
  so the time bounds memory and not safety.
- Each row gets an opaque token of 128 random bits. The window gets the tokens and never a row
  version.
- A committed or unknown write to a database ends that database's snapshots. A snapshot of an
  older profile revision, or of a deleted profile, reads as `expired`.

## The route of the facts

- `providerMutations.editState({tabId, operationId})` answers `PgResultEdit`: the tokens, the
  columns and the insert descriptor, or the refusal.
- A result that is not the tab's last one is `expired`.
- The answer is never stored. The tab's stored result has no edit field, so a restored tab has no
  edit authority, and no token reaches `tab_results`, an export, a log or an MCP answer.

## The batch

`buildEditBatch` is pure. It throws `EditInputError` for each of these:

- a snapshot ID of another result, no change, or more than 100 changes (`PG_MUTATION_LIMITS`);
- a token the snapshot does not hold, a column with a refusal, or an unknown insert field;
- a required field with no value, or DEFAULT for a required column with no default;
- two changes of one row, or one new row two times;
- a value over 1 MiB, or values over 4 MiB together;
- a value that `codecRefusal` refuses.

`codecRefusal` checks the text by the type OID. It checks a boolean, an integer, a numeric, a
float, a uuid, JSON, bytea as `\x` hex, and a non-empty date or time. A numeric also takes `NaN`
and `Infinity`. A text, an enum label and the types that `hasEditCodec` added pass, and the server
checks them at apply.

- **The order.** Deletes, then updates, then inserts. Rows sort by their key's JSON and inserts by
  the draft ID, both in UTF-8 byte order. Columns sort by attnum. `changeIndex` is the place after
  the sort, so shuffled input gives the same digest.
- **The statements.** Each names `ONLY` the table and returns the result's columns. An update or a
  delete compares each key column and `tableoid`, `xmin` and `ctid` with `OPERATOR(pg_catalog.=)`.
- **The values.** Each value is a text parameter with a cast, so no value goes through a
  JavaScript number. NULL is a null parameter. DEFAULT is the keyword in the text. An insert of
  defaults only is `DEFAULT VALUES`.
- **The cast.** `cast_type` is `text` for a string type, `varbit` for a bit string, `text[]` or
  `varbit[]` for their arrays, and the full `format_type` for any other. An explicit cast to
  `varchar(5)` or `bit(3)` cuts a value with no error, but the assignment to the column refuses a
  long value.
- **The key.** A key compares as its own full type (`EditAttribute.keyType`), never as `text`, so
  a `char(5)` key keeps its trailing blanks. The captured key is the server's own text, so the cast
  never cuts it.
- The preview hides the row versions: their parameters have `version: true` and no text.

## Prepare

- `PostgresqlMutations` subclasses `SqlMutationStore`, which keeps one preview a tab for 60 s
  (`PG_PREVIEW_TTL_MS`), single use.
- `prepare` needs the read's live snapshot of the same profile and revision. Without it the answer
  is `EDIT_SNAPSHOT_EXPIRED`. A batch that `buildEditBatch` refuses is `EDIT_INPUT_INVALID`.
- Prepare reads the table's fingerprint again on a metadata client with
  `PostgresqlCatalog.editFingerprint`. A new fingerprint is `SCHEMA_CHANGED`.
- Prepare writes nothing and holds no transaction and no row lock.
- A new prepare of the tab drops the old preview, also when the new one is refused.
- The route answers `PgPreparedMutation`: the statements, the counts, the digest, the preview ID,
  its end, the database, the connection's name and its write protection. A failed protection
  lookup answers `writeProtected: true`.
- The route answers `CONFLICT` for a result that is not the tab's last one, and for a tab with an
  open transaction: "Grid changes commit on their own. Commit or roll back the tab's transaction
  first."
- `MutationError` carries the code to the window as `appCode`. `discard` forgets the tab's preview.

## Apply

- `providerMutations.applyBatch` takes `tabId`, `previewId`, `expectedDigest`, `operationId` and
  `confirmedProtection`. tRPC keeps the name `apply` for itself.
- A live preview must still match the tab's result, its connection and its revision. Then the
  route claims it one time (`SqlMutationStore.claim`).
- The claim needs the read's snapshot live with the same ID. While an apply of a snapshot runs, no
  prepare of it is taken. This stops a second preview of one read from applying after the first one
  committed, also for an insert, which has no row version.
- The same operation ID again answers its own run, or its receipt after a restart. Another ID is
  `MUTATION_CONSUMED`. A preview past its time, or replaced, is `PREVIEW_EXPIRED`.
- Each request checks the revision and the write protection, a same-ID retry too, so a retry never
  runs past a check that its first request failed. Only a receipt skips the revision check.
- An engine with no apply answers `FORBIDDEN` with "Writes are not available for this engine."
- A write-protected connection takes the batch only with `confirmedProtection`.
- A claim whose run never started releases its preview, so a new review can follow.
- The route runs a `row-changes` request through the run coordinator with
  `publication: 'mutation-receipt'`. The coordinator picks the executor by
  `QueryExecutor.requestKind`, holds the tab as for a write, and does not write the tab's result.

### The transaction

- The executor registers the receipt with the requester `user` and the batch digest as both
  digests. It runs the batch through `PostgresqlWrites` with `mutationBody` (`recordedWrite`), so
  a Stop, the final recheck, the commit and an unknown outcome are as for a SQL write.
- `mutationBody` runs in a READ COMMITTED transaction. It sets `search_path` to
  `pg_catalog, pg_temp`, because a built-in cast name is bare in the statements.
- It takes the AccessShareLock with `SELECT <key> FROM ONLY t WHERE false`, then reads the
  fingerprint again under the lock (`SCHEMA_CHANGED`). The lock keeps DDL off the table until the
  commit.
- Each statement must change exactly one row. Zero rows is `ROW_CONFLICT`: the row changed, went
  away, or a policy or a trigger hid it. More than one row ends the read's snapshot too.
- The texts are `ROW_CONFLICT_TEXT`, `ROWS_AMBIGUOUS_TEXT` and, for an insert a trigger skipped,
  `ROW_SKIPPED_TEXT`. A server error and a conflict carry the `changeIndex`.
- All returned rows go to one collector, so the batch has one output budget.

### After the outcome

- A committed or unknown batch ends the read's snapshot and the database's, and each window hears
  `providerData:changed`. Each outcome sends `providerMutations:complete`.
- The log row keeps the placeholder SQL and the counts, and no value. Logs can open it as a SQL
  draft.
- Each batch result names `ROW CHANGES` (`ROW_CHANGES_COMMAND`), also a refused one.
  `operationResults.ts` answers such an operation to MCP as `suppressed`, because a database
  message can quote a draft value. The operations list gets the code only.
- The window reports its pending count with `providerMutations.setPending`. An assistant's
  `tab_close`, `window_detach` and `window_reattach` refuse with `GRID_CHANGES_PENDING` while the
  count is above 0.

## How to change the common things

- **Take a new column type.** Add its OID to `CODEC_OIDS` or a rule to `hasEditCodec`, add its
  check to `codecRefusal`, and add a case to
  `src/sidecar/providers/postgresql/writes/__tests__/postgresqlEditStatements.unit.test.ts`.
- **Add a result refusal.** Add the code to `SqlResultEditRefusal` and its text to
  `RESULT_EDIT_REFUSAL_TEXT` in `src/shared/providers/sql/sqlEdit.ts`, and return it from
  `captureEdit`.
- **Change a limit.** Edit `PG_MUTATION_LIMITS`. The window's draft reads the same constant through
  `sqlClientAdapters.ts`, so both sides move together.
- **Change what the fingerprint holds.** Edit `editFingerprint`. A new fact makes each live
  preview of a changed table answer `SCHEMA_CHANGED`.

## Related

- [postgresql-edits](postgresql-edits.md): the map of the grid edit pages
- [postgresql-edits-draft](postgresql-edits-draft.md): the draft, the review and the apply in the
  window
- [postgresql-reads](postgresql-reads.md): the read whose transaction the capture uses
- [postgresql-writes](postgresql-writes.md): `PostgresqlWrites` and the receipt
- [clickhouse-edits](clickhouse-edits.md): the same store and claim for ClickHouse
