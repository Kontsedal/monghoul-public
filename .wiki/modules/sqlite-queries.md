---
title: SQLite queries (statements, the run plan, reads, bound values, Explain and scripts)
type: module
covers:
  - src/sidecar/providers/sqlite/statements/sqliteClassify.ts @489e9c4a3192
  - src/sidecar/providers/sqlite/statements/sqlitePragma.ts @7c0aa4a85c73
  - src/sidecar/providers/sqlite/statements/sqliteStatements.ts @0d219a0c0dd6
  - src/sidecar/providers/sqlite/run/sqliteRunPlan.ts @ae3889ebada6
  - src/sidecar/providers/sqlite/statements/sqliteAnalysis.ts @1b1945bc703a
  - src/sidecar/providers/sqlite/run/sqliteResult.ts @dd7e3188c1ff
  - src/sidecar/providers/sqlite/run/sqliteReads.ts @f51bf5d35e5e
  - src/sidecar/providers/sqlite/run/sqliteSqlAdapter.ts @3d977a1912da
  - src/sidecar/providers/sqlite/run/sqliteExecutor.ts @e061c0574bc6
  - src/sidecar/providers/sqlite/run/sqliteExecutors.ts @e4df0c14cd3e
  - src/sidecar/providers/sqlite/run/sqliteScriptPlan.ts @a613bf959f27
  - src/sidecar/providers/sqlite/run/sqliteScriptExecutor.ts @a8c4c3134579
  - src/sidecar/operations/activity/sqliteTarget.ts @badd8b052b3b
  - src/shared/providers/sqlite/sqliteTokens.ts @1d830c29db95
  - src/shared/providers/sqlite/sqliteParameters.ts @1a11ce7e654f
  - src/shared/providers/sqlite/sqliteReviewReasons.ts @9e86cd4108d5
  - src/shared/providers/sqlite/sqlitePlan.ts @ce3141d1d978
  - src/renderer/results/views/explainView/planModel/explainView.sqlite.ts @24d28e0cd571
  - src/sidecar/providers/sqlite/run/sqliteTableStats.ts @e5431c833986
  - src/shared/providers/plan/planFindings.sqlite.ts @a4a0c84e8afa
edges:
  - {type: uses, target: sqlite.md}
  - {type: uses, target: sqlite-host.md}
  - {type: related, target: sqlite-catalog.md}
  - {type: related, target: sqlite-writes.md}
  - {type: related, target: providers.md}
  - {type: tested-by, target: ../../src/sidecar/providers/sqlite/statements/__tests__/sqliteStatements.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/sqlite/statements/__tests__/sqlitePragma.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/sqlite/run/__tests__/sqliteRunPlan.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/sqlite/__tests__/sqliteParameters.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/sqlite/run/__tests__/sqliteResult.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/sqliteReads.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/sqliteRun.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/views/explainView/planModel/__tests__/explainView.sqlite.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# SQLite queries

This page covers how a SQLite statement gets from the editor to a result: the split, the class,
the refusals, the plan, a read, bound values, Explain and scripts. The host that runs a statement
is on [sqlite-host](sqlite-host.md), and a write is on [sqlite-writes](sqlite-writes.md). The
file's objects and the tree in the sidebar are on [sqlite-catalog](sqlite-catalog.md).

The trap: the plan has no connection, so it classes a statement by its keywords. Only the host's
`classify` reads SQLite's bytecode. A new statement form must be right in both
`sqliteKeywordClass` and `classifyStatement`, or a write can pass as a read.

## Where the code is

| File | What it holds |
|---|---|
| `src/shared/providers/sqlite/sqliteTokens.ts` | `lexSqlite`: the tokens a split needs. |
| `src/sidecar/providers/sqlite/statements/sqliteStatements.ts` | `splitSqlite`, `selectSqliteStatement` and `sqliteStatementRefusal`. |
| `src/sidecar/providers/sqlite/statements/sqliteClassify.ts` | `classifyStatement`: the host's class from `EXPLAIN`. |
| `src/sidecar/providers/sqlite/statements/sqlitePragma.ts` | `READ_PRAGMAS`, `VALUE_PRAGMAS` and `sqlitePragmaReads`. |
| `src/sidecar/providers/sqlite/statements/sqliteAnalysis.ts` | `sqliteKeywordClass` and the editor's `analyzeSqliteSql`. |
| `src/sidecar/providers/sqlite/run/sqliteRunPlan.ts` | `planSqliteRun`, `sqliteCommandOf` and `sqliteReviewReasons`. |
| `src/sidecar/providers/sqlite/run/sqliteReads.ts` | `SqliteReads.run` and `sqlitePayloadOf`. |
| `src/sidecar/providers/sqlite/run/sqliteResult.ts` | `sqliteColumnsOf`, `sqliteCategoryOf` and `sqliteResultCell`. |
| `src/sidecar/providers/sqlite/run/sqliteSqlAdapter.ts` | `sqliteSqlAdapter`: SQLite's entry in the SQL provider table. |
| `src/sidecar/providers/sqlite/run/sqliteExecutor.ts` | The coordinator's executor of a run. |
| `src/shared/providers/sqlite/sqliteParameters.ts` | `sqliteParametersOf` and `sqliteBindingOf`. |
| `src/shared/providers/sqlite/sqlitePlan.ts` | `SQLITE_EXPLAIN_PREFIX` and `readSqlitePlan`. |

The renderer paths in the table are under `src/renderer/`.

## The statement split

- `lexSqlite` reads only what a split needs: strings with doubled quotes, names in double quotes,
  brackets or backticks, blob literals `X'…'`, comments, numbers and bound parameters.
- `splitSqlite` splits at a semicolon token. A semicolon in a string, a quoted name or a comment
  is not a token of its own.
- A statement that starts `CREATE [TEMP|TEMPORARY] TRIGGER` runs to the semicolon after the `END`
  that closes its `BEGIN`. `CASE` and `END` in the body nest, so `CASE … END;` does not end it.
- A `BEGIN` outside a trigger is an ordinary statement.
- A statement runs from its first token to its semicolon, less the white space before that.
- `selectSqliteStatement` takes the selection when it holds one statement. With no selection it
  takes the statement under the caret (`statementUnderCaret`).
- It refuses with the shared codes: `PARSE_ERROR` for an unclosed string, name or comment,
  `EMPTY_QUERY`, and `MULTIPLE_STATEMENTS` for a selection of two.

## Statement classes

- A class is `read`, `write`, `transaction` or `attach`.
- Bun exposes no `sqlite3_stmt_readonly`. `classifyStatement` reads SQLite's answer from the
  bytecode of `EXPLAIN`: the `Transaction` opcode's p2 is 1 for a write and 0 for a read.
- The opcodes `JournalMode`, `Vacuum`, `SqlExec`, `Checkpoint` and `IncrVacuum` change the file
  with no write `Transaction`, so each marks a write.
- A `JournalMode` whose p3 is -1 only reads the mode, as `PRAGMA journal_mode` with no value does.
- The first keyword decides before the bytecode for two groups. BEGIN, COMMIT, END, ROLLBACK,
  SAVEPOINT and RELEASE are `transaction`. ATTACH and DETACH are `attach`.
- An EXPLAIN statement never reaches `classifyStatement`. SQLite refuses `EXPLAIN EXPLAIN …` as a
  syntax error, so the host's prepare throws first, and a read with `command: 'EXPLAIN'` skips the
  class check (`checkRead`).
- VACUUM and REINDEX are `write` when the bytecode has no `Transaction` opcode.
- A statement that names a missing table does not prepare, and the host answers SQLite's error.
- `sqliteKeywordClass` is the class with no host. SELECT, VALUES and EXPLAIN read, a WITH takes
  the verb after its tables, and a PRAGMA reads only when `sqlitePragmaReads` says so. Another
  verb is a write.

## The PRAGMA read list

- The bytecode misses some PRAGMAs that write. `PRAGMA optimize` runs an ANALYZE, and
  `PRAGMA wal_checkpoint` copies the WAL into the file.
- A PRAGMA that sets a connection setting, such as `case_sensitive_like(1)`, has no write opcode
  too, and the setting would stay on a pooled host.
- So a PRAGMA is a read only when it is in `READ_PRAGMAS` in any form, or in `VALUE_PRAGMAS` with
  no value. `READ_PRAGMAS` holds `table_info`, `index_list`, `integrity_check` and the other lists.
- Each other PRAGMA is a write and follows a write's rules.
- SQLite takes a quoted name, such as `PRAGMA "locking_mode"(x)`. `sqlitePragmaOf` reads the name
  from a word, a quoted name or a string, past an optional schema prefix.
- `SqliteReads.run` kills the host of a PRAGMA, or of an Explain of one, at its release
  (`PRAGMA_TEXT`). This way no setting reaches the next read.

## What a draft refuses

`sqliteStatementRefusal` takes a statement and its class and answers a text of `SQLITE_REFUSALS`
or null.

- ATTACH and DETACH do not run, because Monghoul shows the main file of the connection only.
- BEGIN, COMMIT, ROLLBACK and the other `transaction` statements do not run. Each statement
  commits on its own, and two statements can run in different hosts.
- A `load_extension(` call does not run. The same text inside a string is one string token and
  does not refuse.
- `VACUUM INTO` does not run, because it writes another file.
- A PRAGMA of `OPEN_PRAGMAS` that sets a value does not run: `journal_mode`, `locking_mode`,
  `writable_schema`, `key`, `rekey`, `mmap_size`, `temp_store_directory` and
  `data_store_directory`. Each changes how the host opens or locks the file. A read of one runs.
- The function has a `run` argument that would let a script pass a `transaction` statement. No
  caller passes `'script'`, so a script refuses it too.

## The run plan

`planSqliteRun` picks the statement and `planSqliteStatement` checks it, in this order:

1. The bare `?` check. The window numbers a bare `?` over the whole text, and the statement alone
   numbers it from 1. When the two differ, the plan refuses with `SQLITE_BARE_PARAMETER_TEXT`.
2. The binding. `sqliteBindingOf` refuses a mix of named and numbered placeholders, and a name
   with no value entered.
3. The class from `classOf`, then the refusals of a draft.
4. Explain. It puts `EXPLAIN QUERY PLAN ` before a read or a write, because that never runs the
   statement. Explain of an EXPLAIN and of a PRAGMA is refused. SQLite applies a flag PRAGMA when
   it prepares it, so an Explain of one would set the flag.
5. A write where writes are off is refused with `WRITE_NOT_AVAILABLE_TEXT`.

- `sqliteCommandOf` names the command by the verb, or by the verb after a `WITH`'s tables. A
  write is `ddl` for CREATE, DROP, ALTER, VACUUM, REINDEX, ANALYZE and PRAGMA, else `dml`.
- `sqliteReviewReasons` gives `no-where`, `drop`, `drop-column` and `vacuum`. `drop-column` is an
  ALTER with a `DROP` that is not `DROP CONSTRAINT`.
- `no-where` is a DELETE or UPDATE whose WHERE is missing or holds for each row. A WHERE holds
  for each row when it names no column. It also does when one branch of its ORs has only parts that
  name no column or compare one side with the same text, such as `a = a`, `a >= a` or `a IS a`.
- The plan keeps the used parameter entries as its `bind`.

## The adapter and the executor

- `sqliteSqlAdapter` is SQLite's entry in the SQL provider table, and `isSqlProviderId` has
  `sqlite`. Therefore the tab routes, MCP and the review claim dispatch a SQLite draft as the other
  engines' drafts.
- A request names the database `main`, SQLite's name of the main file, and no schema
  (`sqliteRequestSchema`).
- `SqlRun.plan` gets no connection, so the adapter passes `keywordClassOf` as the plan's
  `classOf`.
- The executor sets `checkRead` on a read. The host then classes the text on the read's own lease
  before the query. A class other than `read` ends the run with `STATEMENT_NOT_SUPPORTED` and
  `SQLITE_NOT_A_READ_TEXT`, because the statement had no write review and no receipt.
- A run whose command is `EXPLAIN` skips that check, because it runs no statement.
- A write runs when the adapter has a run. Else the plan refuses it, and the editor's analysis
  marks it as refused.
- `analyzeSqliteSql` reads keywords only, so typing starts no host.
- The executor binds the values again before the run, with `sqliteBindingOf` on the request.
- The executor refuses a row offset on a write with `ONLY_READS_PAGE_TEXT`. Only a read pages.
- `sqliteExecutors` builds the executors, and `registerEngines` registers them only when the
  registry holds SQLite.
- `sqliteActivityTarget` gives a log row the profile's ID, revision and name. It has no native
  locator, so the row does not hold the file's path.
- `sqliteExecutionDigest` tags the digest `sqlite-v1`.

## A read

- `SqliteReads.run` leases a host and sends `query` with the result cap, the row offset as `skip`
  and the payload budget `SQL_RESULT_PAYLOAD_BYTES`.
- `sqlitePayloadOf` maps the answer with the shared completeness rules: `byte-limit`, then
  `row-limit`, then `value-limit`. `fitResultBudget` then cuts the whole result to the budget.
- Stop and the deadline kill the host through `release(true)`. The coordinator's abort reason
  tells the two apart.
- The deadline gives `QUERY_TIMEOUT`, which is retryable.
- A stop after the send is `server-confirmed`, because a killed process ends its statement for
  certain. A stop while the run waits for a slot is `not-dispatched`.
- A host that an edit, a delete or the shutdown closed during the read gives a `profile-change`
  cancel.
- A SQLite error is `DATABASE_ERROR` with SQLite's text, and its code name in `serverCodeName`.
  `SQLITE_BUSY` and `SQLITE_LOCKED` are retryable.
- A host that ended with no Stop is `CONNECTION_LOST`, which is retryable.
- A refused open at the lease is an error result with the words of `sqliteOpenError`.
- A host whose read failed with SQLite's error stays in the pool, because the host finalizes the
  statement on each path.

## The result mapping

- `sqliteColumnsOf` names the columns `c0`, `c1` and so on. The type text is the declared type,
  and the format is `sqlite-text`.
- `sqliteCategoryOf` follows SQLite's affinity rules in their order: INT, then CHAR, CLOB or TEXT,
  then BLOB, which is `binary`, or no type, which is `other`, then REAL, FLOA or DOUB.
- A NUMERIC affinity is `other`, because it holds a value of any class. The category is a hint
  only, because each value has its own storage class.
- `sqliteResultCell` keeps a number's exact text and NULL as null. A cut text is a `truncated`
  cell with the whole value's byte count, and a BLOB is a `bytes` cell.

## Bound values

- `sqliteParametersOf` names each placeholder as written: `?3`, `:id`, `@id`, `$id`. A bare `?`
  takes the number after the largest before it, as SQLite numbers it.
- `sqliteBindingOf` binds numbered placeholders by position and named ones by name with their
  prefix, as `bun:sqlite` takes them.
- A value binds as TEXT unless its text is a number in its plain form. `10` and `-2.5` bind as
  numbers. `007`, `1e3` and an integer past 2^53 stay text.
- That rule makes `LIMIT ?` work. A comparison with a TEXT column converts the number back.
- The request schema takes `?1` to `?999` or a prefixed name of 128 characters at most.
- In the window, the parameter strip reads the same names (`ParameterDialect`).

## Explain

- Explain sends `EXPLAIN QUERY PLAN` and gets rows of `id`, `parent`, `notused` and `detail`. SQLite
  has one request, `SQLITE_EXPLAIN` (mode `estimate`, no option). The run plan puts it on the
  result, and the executor keeps it there.
- `readSqlitePlan` builds the tree under one root, `QUERY PLAN`. Each step is under its parent in
  its row's order. A step whose parent no earlier row named goes under the root.
- It reads only a result whose command is `EXPLAIN`. Therefore a read of a table with those four
  column names stays a grid.
- `explainView.sqlite.ts` gives the plan's document to the Explain view and builds the result
  header's badge. The badge is the first read's step with its table's name, such as `SCAN orders`, or
  SQLite's own text when the table is not known. The plan table draws the plan model
  (`planModel.sqlite.ts`, see [sql-plan-model](sql-plan-model.md)): each step names its table,
  its index and its constraint, and the model describes it in plain words.
- `sqliteStepOf` reads a step's text into fields. They are the table and an alias the line gives with
  `AS`, the index, covering, automatic, the constraint's terms, a temporary B-tree's purpose and a
  subquery's kind. A line it does not know is `other`, with its text.
- After the plan, `SqliteReads.run` reads the table facts (`sqliteTableStats.ts`): which names of
  the plan are tables of `main`, whether the file has `sqlite_stat1`, and their stat1 rows. The
  result carries them as `tableStats`. SQLite 3.53 names an aliased table by its alias alone, so
  the sidecar cannot match it, and an aliased table gets no facts from the plan alone. The window
  knows the statement: `sqliteNamesOf` (`planStatement.ts`) maps each word to its table, and `sqliteNamedOf` then
  finds the table's facts. A word the statement uses both as an alias and as a table's name maps
  to nothing, so no index statement names it.
- The insights are the plan model's findings (`planFindings.sqlite.ts`):
  - An automatic index.
  - A full scan with the table's rows.
  - A sort in a temporary B-tree.
  - A correlated subquery that scans a table.
  - A covering search.
  - ANALYZE, when the file has no `sqlite_stat1` and the plan reads two tables or more.
- A step takes no colour for its kind, because the plan does not say a table's size. SQLite gives
  no rows, cost or time, so every finding has weight 0 and the findings keep the plan's order.
- A statement to copy (`CREATE INDEX` for an automatic index, `ANALYZE;`) names a
  table only when the plan line gives it with `AS` or the statement names it. The file's table list
  alone does not confirm it, so an alias never gets a statement.

## Scripts

- Run script runs each statement of the selection, else of the whole text, in order. The client
  adapter's `scripts` flag gives Run its menu with Run script.
- `planSqliteScript` plans each statement first with `planSqliteStatement`. A refused statement
  refuses the whole script, with its number, before anything runs.
- A script holds 200 statements at most (`SQL_SCRIPT_MAX_STATEMENTS`).
- `createSqliteScriptExecutor` is the shared script executor with no session. Each statement runs
  as a single Run does: in its own host from the pool, with its own deadline, Stop and log row.
- A script has no transaction. A write in it runs in autocommit, as a single Run's write does.
- The shared On error choice applies. The summary table's columns are `INTEGER` and `TEXT`.

## The query tab

- A SQLite draft opens in the shared provider-query tab. SQLite's entry in
  `src/renderer/workspace/providers/sql/sqlClientAdapters.ts` gives its plan's shape, its Explain
  prefix and its catalog. Its plan reader is in `sqlPlanReaders.ts`, which loads with the first
  plan.
- The target picker names `main` alone.
- Completion offers the file's tables and views from the one cached listing, and the columns of
  the Browse table. It does not complete the columns of another table that the text names.
- The date helper has three SQLite outputs: Text, Date and Epoch. Text and Date carry the note
  that SQLite compares the text as text.

## How to change the common things

- **Let a PRAGMA run as a read.** Add its name to `READ_PRAGMAS` or `VALUE_PRAGMAS` in
  `sqlitePragma.ts`, and a case to `src/sidecar/providers/sqlite/statements/__tests__/sqlitePragma.unit.test.ts`.
- **Refuse a statement form.** Add its text to `SQLITE_REFUSALS` and its rule to
  `sqliteStatementRefusal`. The plan and the editor's analysis both call it.
- **Add a review reason.** Add the code and its label to `SQLITE_REVIEW_REASON_LABELS`, and give
  it in `sqliteReviewReasons`.
- **Mark a new write opcode.** Add it to `WRITE_OPCODES` in `sqliteClassify.ts`. Add the keyword
  rule to `sqliteKeywordClass` too, because the plan reads that one.

## Related

- [sqlite](sqlite.md): the map of the SQLite pages
- [sqlite-host](sqlite-host.md): the host process, the pool and the profile
- [sql-plan-model](sql-plan-model.md): the plan model, the rules and the plan table
- [sqlite-catalog](sqlite-catalog.md): the file's objects, the tree and the draft that Browse opens
- [sqlite-writes](sqlite-writes.md): writes, the tree's write actions and grid edits
- [sqlite-data-tools](sqlite-data-tools.md): export, import, Schema Analysis and the Database Map
- [query-run-coordinator](query-run-coordinator.md): the lifecycle around the executor
