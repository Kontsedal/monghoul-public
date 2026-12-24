---
title: PostgreSQL write review (the token, the confirm, the tree's Drop, Clear All Rows and Rename)
type: module
covers:
  - src/sidecar/providers/writes/writeReviews.ts @e88a5fc81569
  - src/sidecar/query/providerWriteReview.ts @9b138e6211b9
  - src/sidecar/query/providerTabs/providerTabsRun.ts @b18f1092a27e
  - src/shared/providers/sql/sqlWriteReview.ts @b0772d018258
  - src/sidecar/providers/postgresql/statements/postgresqlWriteTargets.ts @c287ce00a33d
  - src/sidecar/providers/postgresql/contract/postgresqlSqlAdapter.ts @ec625bba4747
  - src/renderer/workspace/providers/runSubmissions.ts @9e00876082f8
  - src/renderer/workspace/providers/sql/sqlRunPrepare.ts @efa9050dada9
  - src/renderer/workspace/providers/runSubmissions.types.ts @d6ef94c04abc
  - src/renderer/workspace/providers/sql/sqlWriteConfirm.ts @cbe42f90451c
  - src/sidecar/query/actions/providerActions.ts @92340aa8f744
  - src/sidecar/query/actions/providerActionChecks.ts @4b60277f7dd1
  - src/shared/providers/sql/sqlTreeAction.ts @5624e4aff337
  - src/shared/providers/clickhouse/clickhouseTreeAction.ts @a7f1314e4f5b
  - src/sidecar/providers/clickhouse/run/clickhouseSqlAdapter.ts @d5eb6c6a3667
  - src/renderer/workspace/providers/sql/sqlTreeActions.ts @91b49aea2ed3
  - src/renderer/features/sidebar/menu/sidebar.postgresqlMenu.ts @654b8800a9d8
  - src/renderer/features/modals/collection/renameCollectionModal/renameCollectionModal.controller.ts @55e73f0f94a5
  - src/renderer/features/modals/collection/renameCollectionModal/index.tsx @85826e1e56a5
  - src/shared/providers/postgresql/postgresqlAnalysis.ts @d9e2c2b0432c
edges:
  - {type: uses, target: postgresql-writes.md}
  - {type: uses, target: postgresql-writes-executor.md}
  - {type: related, target: postgresql-runs.md}
  - {type: related, target: sql-table-dialogs.md}
  - {type: related, target: clickhouse.md}
  - {type: related, target: sidebar.md}
  - {type: tested-by, target: ../../src/sidecar/providers/writes/__tests__/writeReviews.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/statements/__tests__/postgresqlWriteTargets.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/writes/postgresqlWritesRoute.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/writes/providerActionsRoute.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/writes/clickhouseActionsRoute.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/writes/clickhouseDatabaseActions.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/workspace/providers/sql/__tests__/sqlWriteConfirm.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/workspace/providers/sql/__tests__/sqlTreeActions.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/sql/__tests__/sqlTreeAction.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# PostgreSQL write review

This page covers the user's review of a SQL write: when a write needs one, the token and the
confirm. The tree's Drop, Clear All Rows and Rename write through the same review. ClickHouse and
SQLite take the same routes and the same window. ClickHouse's tree actions are here too, and
SQLite's are on [sqlite-writes](sqlite-writes.md). Read it before you change a confirm or a tree
action. How the write then runs is on [postgresql-writes-executor](postgresql-writes-executor.md).

The trap: the token binds the exact text, the target and the profile's revision. A change to any
of them after the confirm makes the token invalid, and a refused token is spent.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/writes/writeReviews.ts` | `WriteReviews`: the tokens, `WRITE_REVIEW_TTL_MS`, the two binding shapes. |
| `src/sidecar/query/providerWriteReview.ts` | `needsWriteReview`, `reviewBindingOf`, `actionBindingOf`, `reviewSchemaOf`, `requireWriteReview`. |
| `src/sidecar/query/providerTabs/providerTabsRun.ts` | `providerTabs.execute` and `prepareWriteReview`. |
| `src/sidecar/providers/postgresql/statements/postgresqlWriteTargets.ts` | The schemas a write targets, for the confirm. |
| `workspace/providers/runSubmissions.ts` | The window's Run: the refusal and the second send. |
| `workspace/providers/sql/sqlRunPrepare.ts` | The review of a draft's write: the token and the confirm. |
| `workspace/providers/sql/sqlWriteConfirm.ts` | `sqlWriteConfirm`, `sqlWriteProtection`, `PROTECTED_WRITE_CONFIRM`, `WRITE_CAP_NOTE`. |
| `src/sidecar/query/actions/providerActions.ts` | `providerActions.prepare` and `execute`: the tree actions. |
| `src/shared/providers/sql/sqlTreeAction.ts` | `postgresqlActionStatement`, `sqlRenameProblem`, `treeActionConfirmText`. |
| `src/shared/providers/clickhouse/clickhouseTreeAction.ts` | `clickhouseActionStatement` and ClickHouse's rename and database rules. |
| `workspace/providers/sql/sqlTreeActions.ts` | `runSqlTreeAction`: prepare, confirm, execute and the toasts. |

The renderer paths in the table are under `src/renderer/`.

## When a write needs a review

- `needsWriteReview` asks a review for a destructive write and for any write on a
  write-protected profile.
- A read needs none. A read-only profile asks none, because it refuses the write first.
- `requiresDestructiveReview` comes from the classifier. Its reasons and their labels are in
  `DESTRUCTIVE_REASON_LABELS`. They are every row with no WHERE, DROP, TRUNCATE and CASCADE.
  They are also DROP COLUMN, ALTER COLUMN TYPE and a MERGE that deletes or has NOT MATCHED BY SOURCE.
  The rest are DO and CALL, OR REPLACE, a sequence RESTART, REFRESH, CLUSTER or VACUUM FULL, a RULE
  and DISABLE TRIGGER.
- The classifier allows DROP VIEW and DROP MATERIALIZED VIEW as destructive DDL, and a plain
  CREATE VIEW. A draft and an assistant can run them after the same review.

## The token

- `WriteReviews.prepare` issues a random token that lives 60 seconds (`WRITE_REVIEW_TTL_MS`). It
  keeps 256 tokens at most and drops the oldest first.
- `consume` spends the token in each case, so one review authorizes one Run. It answers true only
  when the token has not expired and its binding has the same keys with the same values.
- `reviewBindingOf` binds a draft's token to the tab, the request revision, the statement's
  range and the SHA-256 of the executed text. It also binds it to the profile, the tab's database
  and schema, the class and the configuration revision. Its `subject` is null.
- `actionBindingOf` binds a tree action's token with no tab: the subject `<action>:<locator key>`,
  the whole text, the target, the class and the configuration revision. Therefore a token of one
  table cannot run on another table or as a draft's Run.
- A Redis token has another shape (`CommandWriteReviewBinding`), and it does not equal a SQL one.

## The review of a draft's write

- `providerTabs.execute` checks the token before anything registers. With no token it answers
  BAD_REQUEST whose cause has the reason `write-review-required`. A token that does not review
  this Run gives `write-review-invalid` and `WRITE_REVIEW_INVALID_TEXT`.
- The route then sends the Run with `reviewed: true` in its policy, and the executor's second
  check lets the write through.
- The window answers `write-review-required` with `providerTabs.prepareWriteReview` for the same
  tab, revision and offsets. That route plans the statement as `execute` does and answers a
  `SqlWriteReview`.
- A `SqlWriteReview` holds the token, the exact text, the bound values, the command, the class,
  the reason codes and labels, the protection, the connection, the database and the schema.
- `prepareWriteReview` answers BAD_REQUEST for a statement that needs no review. Nothing runs.
- Both review routes refuse while a write runs on the tab (`refuseWhileWriting`), with FORBIDDEN
  and `WRITE_BUSY_TEXT`, before any token or confirm. The Run after the confirm would get
  `WRITE_IN_PROGRESS`, and the spent token would confirm nothing.
- The token's 60 seconds run while the user reads the confirm. After a yes the window asks a new
  token when the old one has less than `REVIEW_MARGIN_MS` (10 seconds) left.
- The window shows the confirm again only when the new review's facts differ (`sameFacts`).
- Run all asks `providerTabs.prepareScriptReview`. Its confirm counts the statements and the
  writes, and in Manual commit it says that nothing is saved until the commit
  ([postgresql-scripts](postgresql-scripts.md)).

## The schema the confirm names

- `reviewSchemaOf` names the schemas of the statement's targets, in order and once each. A name
  with no schema takes the tab's schema. With no name it can give, the confirm names no schema.
- `postgresqlWriteTargets` reads the targets from the parse tree. DO, CALL, a data-modifying CTE,
  a COMMENT, a temporary relation and each node it does not list give no schema row. The confirm
  then names no schema, so it does not name a wrong one.
- DROP TRIGGER, RULE and POLICY name the table, then the object. The reader takes the object's
  name off before it reads the table's schema. It takes an operator class's index method off the
  front.
- An engine with no `targetSchemas`, such as ClickHouse, names the tab's schema.

## The confirm

- The confirm is MongoDB's dialog through `sqlWriteConfirm`, and not a lookalike.
- A protected connection asks with `PROTECTED_WRITE_CONFIRM`: "Write-Protected Connection" and
  Execute Anyway. A destructive write on another connection asks "Destructive Write".
- `sqlWriteProtection` draws the strip: the kind `protected` or `destructive`, the connection,
  the database, the schema, the reason labels (the command when there is none), the statement
  and the bound values. A PostgreSQL value shows as `$1`, a ClickHouse value by its name.
- The labels come from the review. A review with no labels takes `DESTRUCTIVE_REASON_LABELS` or
  `CLICKHOUSE_REVIEW_REASON_LABELS`, else the code.
- `WRITE_CAP_NOTE` is the confirm's `note`: "Result caps do not limit the rows a write changes."

## The tree's actions

- A PostgreSQL table has Clear All Rows and Drop Table. A view, a materialized view and a schema
  have their Drop. A foreign table, a sequence, a type, a routine and a pin have none.
- A table, a view, a materialized view and a schema have Rename. A system schema and its objects
  show no action that writes (`isSystemSchema`).
- `providerActions.prepare` and `execute` run each action, through the draft's plan and executor
  with no tab. The renderer sends no SQL.
- `postgresqlActionStatement` builds `TRUNCATE TABLE` or `DROP <KIND> IF EXISTS`, each name
  quoted, with no CASCADE and no system schema. A dependency stops a drop with the server's text.
- Both calls run the same checks in order (`plannedAction`). They need a SQL profile, the
  engine's tree actions, the statement and its plan with writes allowed. Then they need a profile
  that is not read-only, and the `precheck` passes.
- A read-only profile gets `ACTION_READ_ONLY_TEXT` before any token. In a runtime with no review
  tokens, `prepare` answers `ACTION_UNAVAILABLE_TEXT`. These three actions plan with no
  maintenance. The tree's Maintenance rows have their own route, below.
- `execute` builds and plans the statement again and consumes the token against the same
  binding. It spends the token before the run, so a second call asks a new review.
- A token that expired or does not match answers `ACTION_REVIEW_INVALID_TEXT`: "The confirmation
  of this change is no longer valid. Choose the action again to confirm it." The tree has no Run,
  so the draft's text would point nowhere.
- `execute` runs with `policy.reviewed` from the `sidebar`. The log row is `administration` with
  the action `drop`, `rename`, or `other` for a truncate. The executor's own refusals stay the
  second wall, and the receipt and the catalog events follow as for a draft's write.
- `runSqlTreeAction` shows a prepare refusal as a toast, with no confirm. The confirm takes SQL
  nouns from `treeActionConfirmText`: Clear Table, Delete Table, Drop Schema, and the strip of
  `sqlWriteProtection`.
- Drop Schema says that only an empty schema is dropped, because the statement has no CASCADE.
- Create Table, Add Column, Create Index and Maintenance open a dialog that runs through
  `providerActions.prepareDesign` and `executeDesign` ([sql-table-dialogs](sql-table-dialogs.md)).
  A schema, a view and a database are created in a SQL draft.

## Rename

- `postgresqlActionStatement('rename', locator, newName)` builds `ALTER TABLE|VIEW|MATERIALIZED
  VIEW "s"."x" RENAME TO "n"` or `ALTER SCHEMA "s" RENAME TO "n"`, with no IF EXISTS. The new name
  is in the text, so the token renames to that name only.
- `sqlRenameProblem` refuses an empty name, the same name, a NUL, a space at an end, more than 63
  bytes, and a schema name that starts with `pg_`. The server would cut a longer name to another
  one. Any other character passes, because the name is quoted.
- A system schema is refused as the old name and as the new name.
- A rename has no destructive reason. `runSqlTreeAction` asks Rename Anyway only on a
  write-protected profile, and the run needs the token in each case.
- The window is MongoDB's rename window with a `sql` prop. Its controller picks the rule by the
  locator's `providerId` and passes `sqlProvider`, so the view shows the engine's own note.
- The log row of a relation's rename keeps `renamedTo: { collection }`, which the coordinator adds
  once the run succeeded. A schema's new name stays in the command only.
- A schema's rename needs CREATE on the database, so a role without it gets the server's
  "permission denied for database" text.
- Open drafts keep their text, and their next run gets the server's error. A pin of the old name
  shows unavailable after the catalog event. Views on a renamed table follow it.

## ClickHouse's tree actions

- A ClickHouse table has Clear All Rows, and a table, a view, a materialized view and a
  dictionary have Drop and Rename. A system database has no row.
- `clickhouseActionStatement` builds `TRUNCATE TABLE` or `DROP <KIND> IF EXISTS`. A materialized
  view drops with `DROP VIEW`.
- A rename is `RENAME TABLE` for a table and both views, or `RENAME DICTIONARY`, with the new name
  in the same database and no IF EXISTS.
- `clickhouseRenameProblem` refuses an empty name, the same name, a NUL and a space at an end. A
  dot, a slash and a backslash are names. The longest name depends on the database's name, so the
  server checks the length.
- ClickHouse keeps a view's source name as text, so the note says that views, materialized
  views, dictionaries and queries that read the object stop working.
- A database has Drop and Rename: `DROP DATABASE IF EXISTS` or `RENAME DATABASE`. A system name is
  refused as the new name, and a database's rename keeps `renamedTo: { database }`.
- `clickhouseActionPrecheck` runs at prepare and again at execute. It refuses a server user with
  `readonly` 1 or 2. `clickhouseDatabasePrecheck` refuses the connection's own database for both
  actions (`defaultDatabaseText`), because the profile would name a database that is gone.
- DROP DATABASE drops each table inside, so the precheck reads the object count with
  `ClickhouseCatalog.databaseFacts`. It refuses a database that holds an object with
  `databaseNotEmptyText`. A table made between the check and the DROP is dropped with it.
- RENAME DATABASE works for an Atomic database. The server's text says so for another engine.

## How to change the common things

- **Add a destructive reason.** Add the code to `PostgresqlDestructiveReason` and its label to
  `DESTRUCTIVE_REASON_LABELS`, and give it in the classifier.
- **Add a field to the token.** Add it to `SqlWriteReviewBinding`, and fill it in both
  `reviewBindingOf` and `actionBindingOf`, or no token matches.
- **Add a tree action.** Add the verb to `SqlTreeActionId` and to `targetInput`, and build its
  statement in `postgresqlActionStatement`. Give it a confirm in `treeActionConfirmText` and a
  menu row in `sidebar.postgresqlMenu.ts`.
- **Name a new statement's schema.** Add its node to `targetsOf` in `postgresqlWriteTargets.ts`,
  with a case in `src/sidecar/providers/postgresql/statements/__tests__/postgresqlWriteTargets.unit.test.ts`.

## Related

- [postgresql-writes](postgresql-writes.md): the map of the write pages
- [postgresql-writes-executor](postgresql-writes-executor.md): the second check and the run
- [postgresql-writes-results](postgresql-writes-results.md): an assistant's review and the results
- [sql-table-dialogs](sql-table-dialogs.md): the dialogs that design a table
- [clickhouse](clickhouse.md): the ClickHouse engine
