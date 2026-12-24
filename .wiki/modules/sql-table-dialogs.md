---
title: The SQL table dialogs (Create Table, Add Column, Create Index, Copy as, Maintenance)
type: module
covers:
  - src/shared/providers/sql/tableDesign/tableDesign.ts @3578b513b0d6
  - src/shared/providers/sql/tableDesign/fragments.ts @ea732e412a95
  - src/shared/providers/sql/tableDesign/postgresqlDesign.ts @b30224c244fb
  - src/shared/providers/sql/tableDesign/sqliteDesign.ts @7c90171fae2c
  - src/shared/providers/sql/tableDesign/clickhouseDesign.ts @73544bdde906
  - src/shared/providers/sql/tableDesign/copyStatements.ts @7797148033f7
  - src/sidecar/query/actions/providerDesignActions.ts @0170a45e1c0f
  - src/sidecar/query/actions/providerActionChecks.ts @4b60277f7dd1
  - src/renderer/workspace/providers/sql/sqlDesignActions.ts @59114e65b34d
  - src/renderer/features/modals/sql/tableDesignDialog.ts @2c2f0ff4e69f
  - src/renderer/features/modals/sql/columnEditor/columnEditor.ts @ae1d893c588b
  - src/renderer/features/modals/collection/createIndexModal/createIndexModal.sql.ts @3822e98032c8
  - src/renderer/features/sidebar/menu/sidebar.tableDesignMenu.ts @201cefc2bcb4
  - src/renderer/features/sidebar/menu/sidebar.tableDesignRows.ts @78e74cba2af5
  - src/renderer/features/modals/sql/tableFacts.ts @b04d65ff1664
edges:
  - {type: related, target: postgresql-writes.md}
  - {type: related, target: sidebar.md}
  - {type: related, target: sqlite.md}
  - {type: related, target: providers.md}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/statements/__tests__/postgresqlDesign.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/writes/postgresqlDesignActions.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/writes/clickhouseDesignActions.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/writes/sqliteDesignActions.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---
# The SQL table dialogs

This page covers Create Table, Add Column and Create Index on PostgreSQL, SQLite and ClickHouse. It
also covers Create Table Like This, Copy as and the Maintenance rows. A create row opens a dialog that
builds the statement. Copy as writes a statement to the clipboard, and a Maintenance row runs at once.
The tree has no Create drafts, because a template draft distracts.

The trap: the renderer sends a design and no SQL. The sidecar builds the statement again. Do not add a
path that runs text the renderer wrote.

## Where the code is

| File | What it holds |
|---|---|
| `src/shared/providers/sql/tableDesign/tableDesign.ts` | `designStatement`, `designCommandMatches`, `designTableName`. |
| `src/shared/providers/sql/tableDesign/postgresqlDesign.ts`, `sqliteDesign.ts`, `clickhouseDesign.ts` | One pure builder for each engine. |
| `src/shared/providers/sql/tableDesign/fragments.ts` | `fragmentProblem`: the check of raw type, default and condition text. |
| `src/shared/providers/sql/tableDesign/copyStatements.ts` | The Copy as statements. |
| `src/sidecar/query/actions/providerDesignActions.ts` | The routes `providerActions.prepareDesign`, `executeDesign` and `stopDesign`. |
| `src/sidecar/query/actions/providerActionChecks.ts` | `planOneStatement`: plans one statement. |
| `src/renderer/workspace/providers/sql/sqlDesignActions.ts` | `runSqlDesignAction` and `cancelSqlDesignAction`. |
| `src/renderer/features/modals/sql/tableDesignDialog.ts` | The dialog's state: `previewHint`, `placeOf`, `noteOf`, `executing`, `blocked`. |
| `src/renderer/features/modals/sql/columnEditor/columnEditor.ts` | The column rows and `columnEditorEngine`. |
| `src/renderer/features/modals/sql/tableFacts.ts` | `readTableFacts`: a table's facts from the tree's description. |
| `src/renderer/features/modals/collection/createIndexModal/createIndexModal.sql.ts` | Create Index for SQL. |
| `src/renderer/features/sidebar/menu/sidebar.tableDesignMenu.ts`, `sidebar.tableDesignRows.ts` | The menu actions and the row builder. |

## A design, never SQL

A dialog holds a design: the form's values (`tableDesign.types.ts`). One pure builder for each
engine turns a design into one statement, or into every problem it has with the field's path, such
as `columns.2.type`. The renderer calls `designStatement` for the preview and for Open as Draft.
The sidecar calls it again in `providerActions.prepareDesign` and `executeDesign`, so the text the
user sees is the text that runs. The builder writes the final layout. Nothing formats it, because a
formatter would make the draft differ from the preview.

A type, a default or a condition is raw SQL text, and three checks hold it to one statement.

- `fragmentProblem` refuses a semicolon, a comment, an open quote and brackets that do not pair.
- The plan refuses two statements.
- `executeDesign` checks that the planned command is the builder's command (`designCommandMatches`).
  The SQLite planner names the verb only, so on SQLite the check compares the first word of the
  builder's command, such as `CREATE`.

A column's type, default or codec takes no comma outside brackets. In an ALTER TABLE, that comma
starts another change.

## The run

- `prepareDesign` plans with `maintenance: 'all'`, as a draft does, so VACUUM and CREATE INDEX
  CONCURRENTLY plan. It refuses a read-only profile and answers with a single-use token.
- `executeDesign` builds and plans again, spends the token and runs the statement through the run
  coordinator with no tab. A tree action runs the same way.
- An index build, a skip index build and the maintenance rows (`LONG_ACTIONS`) get the time limit
  `SQL_MAINTENANCE_MS`, 60 minutes, or the profile's query limit when that is longer. A CREATE INDEX CONCURRENTLY cut at the query limit leaves an
  INVALID index.
- The renderer makes the operation ID, so Stop can name the run (`providerActions.stopDesign`). A
  Stop while the sidecar still plans the design is kept, and the statement does not go out.
- `runSqlDesignAction` asks MongoDB's write confirm only when the review has reasons or the
  connection is write-protected. The dialog shows the statement, so a plain create asks nothing
  more.
- The answer goes back with no toast. A dialog shows the server's text in place and stays open. A
  menu row shows a toast.

## Stop and problems in the dialog

- A problem shows at once, unless it is an empty required field. A builder marks a problem
  `required` when its field is empty and must hold a value, such as the table's name. It waits for
  the first Create.
- With only required problems, Create stays on and a click marks them. The line under the
  statement names the first one by place, such as "Column 4: Enter a name." (`previewHint`,
  `placeOf`).
- Any other problem holds Create (`blocked`).
- Stop shows once the statement went out (`executing`, set by the `onExecute` hook of
  `runSqlDesignAction`). A Stop before that keeps the statement back (`stopped`).
- A Stop can reach the sidecar before the `executeDesign` request does. `cancelSqlDesignAction`
  then asks up to five times in all, 250 ms apart.

## ClickHouse

- The classifier takes ALTER TABLE ... ADD INDEX as a plain DDL. It takes MATERIALIZE INDEX alone as
  a mutation with the reason `mutation` (`isClickhouseMutationCommand`). DROP INDEX and CLEAR INDEX
  stay refused.
- Every ClickHouse ALTER TABLE runs with `mutations_sync = 2`, so the run waits for the build.
- ON CLUSTER stays refused, so the dialog has no cluster option. The Engine field suggests no
  ReplicatedMergeTree.
- A key of two expressions takes brackets, because `system.tables` gives `id, ts` with none.
- Only the MergeTree family takes keys, Create Index and OPTIMIZE (`isKeylessEngine`).
- COMMENT goes before CODEC, because ClickHouse 26.3 refuses it after the codec.
- `clickhouseKeyName` quotes a column for Order by when its name needs quotes or reads as a literal
  such as `null`.
- The fixture's writer user has no ALTER ADD INDEX grant. The integration test uses the admin user.

## The dialogs

- The column editor lays the row and its settings well on one grid template. The engine's
  descriptor (`columnEditorEngine`) replaces engine checks in the view.
- Create Index is MongoDB's window with an optional `sql` prop. The key rows are shared. The view's
  contract has an optional `sql` block for the engine's options, fields, condition and statement,
  so MongoDB's window does not change.
- `tableFacts.ts` reads a table's facts from the tree's description. The key picker and the
  position of Add Column take its column names. Create Index takes PostgreSQL's partitioning.
  Create Table Like This and Copy as take its columns.
- The props live in `tableDialogs.types.ts`. A controller import in `modalProps.ts` closes a
  type-only cycle through `deps`, and the cycles gate counts those.

## The menu rows

The three engines share one action set, `sidebar.tableDesignMenu.ts`, and one row builder,
`sidebar.tableDesignRows.ts`. Each engine's menu (`sidebar.*Menu.ts`) places the rows.

- Create Table is on a PostgreSQL schema and database, a ClickHouse database and a SQLite file.
- A table has Copy as, a Maintenance submenu and one New submenu after Rename. New holds Column,
  Index and Table Like This. SQLite has one maintenance command, so it shows a plain Analyze row.
- A view has a plain Copy as SELECT row, and a PostgreSQL materialized view a plain Create Index row.
- A system schema or database has none of these rows but Copy as.
- The tree's menu has no height cap of its own. A menu that scrolls shows a fade at its bottom
  (`components/menu/index.tsx`), so Drop Table is not cut off unseen.

## How to change the common things

- To add a field to a dialog: add it to the design type, the engine's builder and the dialog's
  state. Do not add a path that sends SQL.
- To add an engine option that is a raw fragment: pass it through `fragmentProblem`.
- To add a long action: add it to `LONG_ACTIONS` in `providerDesignActions.ts`.
- To add a menu row: edit `sidebar.tableDesignRows.ts`, then the engine's `sidebar.*Menu.ts`.

## Related

[postgresql-writes](postgresql-writes.md), [sidebar](sidebar.md), [sqlite](sqlite.md) and
[providers](providers.md).
