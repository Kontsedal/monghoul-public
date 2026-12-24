---
title: SQLite writes (a write's run, the tree's write actions and grid edits)
type: module
covers:
  - src/sidecar/providers/sqlite/writes/sqliteWrites.ts @5843e5332ca2
  - src/sidecar/providers/sqlite/run/sqliteExecutor.ts @e061c0574bc6
  - src/sidecar/providers/sqlite/run/sqliteExecutors.ts @e4df0c14cd3e
  - src/shared/providers/sqlite/sqliteTreeAction.ts @7e8104435612
  - src/sidecar/providers/sqlite/run/sqliteSqlAdapter.ts @3d977a1912da
  - src/shared/providers/sqlite/sqliteQuote.ts @73b63d586dd1
  - src/sidecar/providers/sqlite/writes/sqliteEditShape.ts @7ef868a1906a
  - src/sidecar/providers/sqlite/writes/sqliteEditCapture.ts @f4c373a93c77
  - src/sidecar/providers/sqlite/writes/sqliteEditSnapshots.ts @51ecc187237a
  - src/sidecar/providers/sqlite/host/sqliteHostEdits.ts @bc33de69e1bb
  - src/sidecar/providers/sqlite/writes/sqliteEditStatements.ts @27009decffd9
  - src/sidecar/providers/sqlite/writes/sqliteMutations.ts @7919a2fbbb42
  - src/sidecar/providers/sqlite/writes/sqliteMutationExecutor.ts @40f329b4bd80
  - src/shared/providers/sqlite/sqliteRequest.ts @2b0bcd891416
  - src/renderer/features/sidebar/menu/sidebar.sqliteMenu.ts @58aa20ff57cc
  - src/renderer/features/sidebar/menu/sidebar.sqliteMenuActions.ts @5dc5a46379ed
  - src/renderer/features/sidebar/providerTrees/sqlite/sidebar.sqliteRows.ts @aadbc9617ec9
  - src/renderer/features/sidebar/providerTrees/sqlite/sidebar.sqliteTree.ts @9b377f9f8da8
edges:
  - {type: uses, target: sqlite.md}
  - {type: related, target: sqlite-data-tools.md}
  - {type: related, target: providers.md}
  - {type: related, target: sql-table-dialogs.md}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/writes/sqliteWrites.integration.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/sqlite/__tests__/sqliteTreeAction.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/sqlite/writes/__tests__/sqliteEditCapture.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/writes/sqliteEditCapture.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/writes/sqliteMutations.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sidebar/menu/__tests__/sidebar.sqliteMenu.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# SQLite writes

This page covers the writes of a SQLite profile: one write statement, the write actions of a tree
row, and the edits of a result grid. It also holds the tree rules that those actions depend on.
The host process and its protocol are on [sqlite-host](sqlite-host.md). The run plan and the
statement classes are on [sqlite-queries](sqlite-queries.md).

The trap: a Stop or a time limit kills the host process, so a write that went out has the outcome
`unknown`. The file holds the write only if its commit ended before the kill, and no code may send
the write again.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/sqlite/writes/sqliteWrites.ts` | `SqliteWrites.run`: one write, a grid batch or an import batch, with its receipt steps. |
| `src/sidecar/providers/sqlite/run/sqliteExecutor.ts` | The refusal of a write (`sqlWriteRefusal`), `executeWrite` and the edit gate of a read. |
| `src/sidecar/providers/sqlite/run/sqliteExecutors.ts` | The executors' registration and the one `afterWrite` effect. |
| `src/shared/providers/sqlite/sqliteTreeAction.ts` | `sqliteActionStatement` and `sqliteRenameProblem`. |
| `src/sidecar/providers/sqlite/run/sqliteSqlAdapter.ts` | `sqliteActionTarget`, and Browse's request with `rowid, *`. |
| `src/sidecar/providers/sqlite/writes/sqliteEditShape.ts` | `sqliteEditableSelect`: the shape of a read the grid may edit. |
| `src/sidecar/providers/sqlite/writes/sqliteEditCapture.ts` | `sqliteEditFacts` and `captureSqliteEdit`. |
| `src/sidecar/providers/sqlite/host/sqliteHostEdits.ts` | The host's `tableFacts`, `rowHashes`, `applyBatch` and `importRows`. |
| `src/sidecar/providers/sqlite/writes/sqliteEditStatements.ts` | `buildSqliteEditBatch`: the statements of a grid batch. |
| `src/sidecar/providers/sqlite/writes/sqliteMutations.ts` | The prepare and the claim store of a grid batch. |
| `src/sidecar/providers/sqlite/writes/sqliteMutationExecutor.ts` | The apply of a grid batch. |
| `src/renderer/features/sidebar/menu/sidebar.sqliteMenu.ts` | The menu rows of a SQLite tree row. |
| `src/renderer/workspace/providers/sql/sqlClientAdapters.ts` | SQLite's `gridEdits` rules in the window. |

## When a write may run

- The executor's `refuse` asks the shared rules (`sqlWriteRefusal`) before any lease. They refuse an
  executor with no write side, a read-only profile, a write-protected profile with no review, and
  a destructive write with no review.
- A write runs only when the executor has both `writes` and `writeReceipts`.
- A row offset with a write is refused, because only a read pages.
- A repeated operation ID answers from its receipt. The same request of the same requester on the
  same target gets the receipt's result. Any other input under the ID is a conflict.

## How one write runs

- A write is one `run` request to a host of the profile's pool, in autocommit.
- `recordedWrite` registers the receipt first. `SqliteWrites` then takes the lease.
- On the lease the order is: the deadline check, the final recheck of the profile's revision
  (`beforeSend`), receipt `executing`, receipt `commit-pending`, the send. No `await` stands
  between the recheck and the send.
- A receipt step that fails before the send ends the write with `WRITE_NOT_RECORDED`. Nothing
  goes out. When the second step fails, the outcome is `rolled-back`.
- SQLite's answer decides the outcome:

| What happened | Outcome | Why |
|---|---|---|
| The host answered | `committed` | Autocommit commits the whole statement. |
| SQLite answered an error | `rolled-back` | Autocommit rolls the whole statement back. |
| A Stop, the deadline, a closed profile or a crash after the send | `unknown` | The host was killed before its answer. |
| A Stop, the deadline or a refusal before the send | `not-dispatched` | Nothing went out. |

- A committed INSERT, UPDATE or DELETE carries SQLite's count. A DDL carries none, because SQLite
  keeps an older count after a DDL.
- A write with RETURNING answers its rows in a transaction of its own, within the cap and the byte
  budget of a read.
- A committed write whose receipt could not settle still answers success, with a warning notice.
- A killed write can leave a hot journal. SQLite's next read-write open rolls it back. A read-only
  connection answers `SQLITE_READONLY_ROLLBACK` until then.
- The unknown texts say which event came after the send: `SQLITE_STOPPED_AFTER_SEND_TEXT`,
  `SQLITE_TIME_LIMIT_AFTER_SEND_TEXT` or `SQLITE_ENDED_AFTER_SEND_TEXT`.

## What a write does to the host and the windows

- A host that ran a PRAGMA ends at its release, so no setting of its connection reaches the next
  run.
- A host that ran a DDL ends at its release too. A TEMP table or trigger would stay in the pooled
  host and hide the main file's object of the same name.
- For the same reason, each statement the sidecar builds names `main.`: the tree actions, the grid
  batch, the row hashes and the import.
- After a committed or unknown write, `sqlWriteEffects` says that the file's data changed and ends
  the file's edit snapshots. A DDL also marks the catalog listing stale, so the window lists the
  file again. ANALYZE, VACUUM and REINDEX do not, because they change no object.

## The tree's write actions

- A table has Rename, Clear All Rows and Drop Table. A view, an index and a trigger have their
  Drop. The file's Create Table and a table's Add Column, Create Index and Analyze are on
  [sql-table-dialogs](sql-table-dialogs.md).
- The rows go through the shared route `providerActions`. `sqliteActionTarget` builds the statement
  from the action, the locator and the new name, so the window sends no SQL.
- Drop is `DROP <KIND> IF EXISTS main."x"`. Clear All Rows is `DELETE FROM main."t"`, because SQLite
  has no TRUNCATE. Rename is `ALTER TABLE main."t" RENAME TO "n"`, because SQLite renames a table
  only.
- An object whose name starts with `sqlite_`, in any case, is SQLite's own and is refused.
- `sqliteRenameProblem` refuses an empty name, the current name, a name with a NUL, a name that
  starts or ends with a space, and a name that starts with `sqlite_`.
- Drop and Clear All Rows show the shared confirm with the statement. Rename opens the shared
  rename window, which asks only on a write-protected connection.
- A read-only profile shows the rows. The prepare refuses with a toast, before any confirm.

## The tree rows these actions use

- The root lists the file's tables and views only, as PostgreSQL's schema does.
- A table opens from its chevron to its columns, then an `indexes` group and a `triggers` group
  (`relationChildRows`). A view opens to its columns.
- Reveal of a pinned index or trigger opens its table and its group. The listing names the table.
- A double-click on a table or a view opens its Browse draft. Enter opens the row to its columns,
  as for the other SQL engines (`sidebar.rowInteraction.ts`).
- The other tree rules are on [sqlite-catalog](sqlite-catalog.md).

## Grid edits: which read can be edited

- SQLite has no row version, so the host hashes each row in full.
- Only a tab's read captures edit facts. `readEditGate` refuses a read-only profile and an Explain
  before any capture.
- `sqliteEditableSelect` takes one shape: `SELECT <names or *> FROM "t"` with an optional WHERE,
  ORDER BY and LIMIT. `main."t"` and a mix such as `rowid, *` fit too.
- A join, a subquery in FROM, GROUP BY, DISTINCT, a set operation, an alias or an expression
  column gives no shape, and the result stays a read.
- `sqliteEditFacts` refuses an object that is not a table, and a `sqlite_` table. Therefore a view
  and a virtual table are read only.
- It maps each result column to a table column by its name with ASCII case folding, as SQLite
  compares names. A name that comes two times is refused.
- The key is the primary key, and each of its columns must be in the result. A rowid table with
  no primary key uses `rowid`, when the read selects it and no column has a rowid name.
- A key column, a generated column and a column whose declared type holds BLOB cannot be edited.
- Browse of a rowid table with no primary key, and no column named like the rowid, reads
  `rowid, *` (`sqliteBrowseSql`), so its rows can be edited. The adapter reads the table's
  description for it. A failed description gives the plain read.

## Grid edits: the capture

- The read holds one transaction over the query and the capture (`holdRead`, then `endRead`), so
  each row's hash is of the row the read answered. A host that cannot end the read is not used
  again.
- The capture runs on the read's own host and has 2 seconds
  (`SQLITE_EDIT_CAPTURE_BUDGET_MS`). A slow capture kills its host and gives a refusal, so the
  result stays a read. Another program's write waits for those 2 seconds at most.
- The host op `tableFacts` gives the table's type and columns from `pragma_table_list` and
  `pragma_table_xinfo`. It finds the table's name with no case. Its `hash` covers the type, the
  rowid choice, STRICT and each column.
- The host op `rowHashes` reads each row by its key and answers the SHA-256 of all its values with
  their storage classes. A value that the result cut still counts whole.
- A key value binds with the key cell's storage class: an INTEGER as a `bigint`, a BLOB as bytes.
- The hash reads each column's `typeof()`. A TEXT counts as its bytes (`CAST(c AS BLOB)`), because
  two invalid UTF-8 byte strings decode to the same text. A REAL counts by its 8 bytes, because
  -0.0 and 0.0 read the same as text.
- A row cannot be edited when its key cell is NULL or cut, or when its key names no row or two
  rows.
- The snapshot (`SqliteEditSnapshots`) keeps each row's key and hash, and no value. The limits
  are the shared store's: 30 minutes, 20 snapshots and 32 MiB.

## Grid edits: the review and the apply

- `providerMutations` serves SQLite with the shared claim store. A preview is single use and lives
  60 seconds. A tab holds one, so a second prepare replaces the first.
- The prepare (`SqliteMutations`) builds the batch from the snapshot with `buildSqliteEditBatch`.
  It writes nothing and asks no host.
- The order is PostgreSQL's: deletes, updates, inserts. A batch holds 100 changes, 1 MiB a value
  and 4 MiB together at most (`PG_MUTATION_LIMITS`).
- An update or a delete names its row by the key. The key values bind last, with their storage
  class.
- A value binds as text, and the column's affinity converts it. A column with no declared type,
  or STRICT's `ANY`, binds a plain number as a number (`sqliteBoundValue`), so an edit keeps the
  storage class.
- SQLite sets a default only in a new row. An insert leaves the column out, an insert of defaults
  only is `DEFAULT VALUES`, and an update to DEFAULT is refused with `SQLITE_UPDATE_DEFAULT_TEXT`.
- The statements are `UPDATE OR ABORT` and `INSERT OR ABORT`. Therefore a table's own ON CONFLICT
  REPLACE or ROLLBACK cannot delete another row or end the batch's transaction.
- The apply (`createSqliteMutationExecutor`) runs the batch through `SqliteWrites` as one
  `applyBatch` host request, with the receipt and the recheck of a write.
- The host takes `BEGIN IMMEDIATE`, so no other writer comes between the checks and the changes.
- The host checks that the table's facts hash as at the capture (`SCHEMA_CHANGED`). It checks each
  row's hash before its statement, and that each statement changed one row. A failure is
  `ROW_CONFLICT` with the change's `changeIndex`.
- SQLite's refusal of a statement names its change too. Each of these rolls the whole batch back.
- A committed or unknown batch ends the file's snapshots. Each outcome sends
  `providerMutations:complete`. The log row holds the placeholder SQL and the counts, and no value.
- The host prepares each statement for one call and finalizes it (`once`). A statement in
  `db.query`'s cache keeps the file's read lock after its answer, so another program's write would
  get "database is locked" while the host is idle in the pool.

## Grid edits in the window

- SQLite's client adapter gives the grid these rules (`gridEdits`): one transaction a batch, at
  most 100 changes, no DEFAULT in an update, and `booleans: 'bits'`.
- A column whose declared type has BOOL in it takes 1 and 0 from the true and false choice,
  because SQLite has no boolean.
- The grid, the cell editor, Add row, the review and the outcome lines are the shared ones. The
  page [postgresql-edits](postgresql-edits.md) covers them.
- A SQLite profile can turn off Stage edits, as a PostgreSQL one can. Each edit is then written
  when it is saved, through the same apply. See [postgresql-edits-draft](postgresql-edits-draft.md).

## How to change the common things

- **Add a tree write action.** Add the statement to `sqliteActionStatement`, keep the `main.`
  prefix, add the menu row in `sidebar.sqliteMenu.ts` and its handler in
  `sidebar.sqliteMenuActions.ts`. Add a case to
  `src/shared/providers/sqlite/__tests__/sqliteTreeAction.unit.test.ts`.
- **Let the grid edit one more read shape.** Change `sqliteEditableSelect`. The result's reference
  links read the same shape, so check `sqliteColumnSources` on
  [sqlite-data-tools](sqlite-data-tools.md) too.
- **Change what a row's hash covers.** Edit `hashSelect` and `hashPart` in `sqliteHostEdits.ts`.
  The capture and the apply use the same functions, so both change together.
- **Add a host statement.** Use `once`, or `prepare` with `finalize`. Do not use `db.query`,
  because its cache keeps the read lock.
- **Change a grid limit.** `PG_MUTATION_LIMITS` is shared with PostgreSQL. The window reads the
  same constant through `sqlClientAdapters.ts`.

## Related

- [sqlite](sqlite.md): the map of the SQLite pages.
- [sqlite-host](sqlite-host.md): the host process, its protocol and the pool.
- [sqlite-queries](sqlite-queries.md): the run plan and reads.
- [sqlite-catalog](sqlite-catalog.md): the catalog and the tree.
- [sqlite-data-tools](sqlite-data-tools.md): Import into Table, which runs through `SqliteWrites`.
- [postgresql-writes](postgresql-writes.md) and [postgresql-edits](postgresql-edits.md): the
  rules SQLite shares.
- [write-protection](write-protection.md): the review of a protected connection.
