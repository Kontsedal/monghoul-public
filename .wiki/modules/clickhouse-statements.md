---
title: ClickHouse statements (the tokenizer, the classifier, SETTINGS, parameters and the draft)
type: module
covers:
  - src/sidecar/providers/clickhouse/statements/clickhouseTokens.ts @50b1e92808c7
  - src/sidecar/providers/clickhouse/statements/clickhouseStatements.ts @504a5520592b
  - src/sidecar/providers/clickhouse/statements/clickhouseClassify.ts @ab6c9350155b
  - src/sidecar/providers/clickhouse/statements/clickhouseSettingsClause.ts @668381013026
  - src/sidecar/providers/clickhouse/statements/clickhouseParams.ts @f1b8bb8a9437
  - src/sidecar/providers/clickhouse/statements/clickhouseScope.ts @2fb3f2b8c479
  - src/sidecar/providers/clickhouse/run/clickhouseScriptPlan.ts @afb9fa810b54
  - src/sidecar/providers/clickhouse/run/clickhouseSqlAdapter.ts @d5eb6c6a3667
  - src/sidecar/providers/sql/run/sqlSelection.ts @19f7c802d93c
  - src/shared/providers/sql/statementPick.ts @02379dda444a
  - src/shared/providers/sql/sqlAnalysis.ts @169083044072
  - src/shared/providers/clickhouse/clickhouseSettingsPolicy.ts @d18c34380eb6
  - src/shared/providers/clickhouse/clickhouseReviewReasons.ts @ebdcf50a0217
  - src/shared/providers/sql/formatSql.ts @51de5f42314f
  - src/renderer/editor/sql/sqlCompletion.ts @91cb9059a064
  - src/renderer/workspace/providers/sql/sqlClientAdapters.ts @0ba9d82e8611
edges:
  - {type: uses, target: clickhouse.md}
  - {type: related, target: postgresql-parser.md}
  - {type: related, target: postgresql-runs.md}
  - {type: related, target: sql-table-dialogs.md}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/statements/__tests__/clickhouseTokens.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/statements/__tests__/clickhouseStatements.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/statements/__tests__/clickhouseSettingsClause.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/statements/__tests__/clickhouseParams.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/statements/__tests__/clickhouseIndexClassify.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/statements/__tests__/clickhouseScope.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/run/clickhouseLexer.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/run/clickhouseSettingsAliases.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/run/clickhouseParameters.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# ClickHouse statements

This page covers how the sidecar reads ClickHouse source before anything runs. It holds the
tokenizer, the statement split, and the classifier with its lists and refusals. It also holds a
read's own SETTINGS, the query parameters, and what the draft shows from them.

The trap: the sidecar has no ClickHouse parser, so the tokenizer must find the same token edges
as the server's lexer. A difference can hide a clause, such as a `SETTINGS readonly = 0` that the
classifier did not see. `clickhouseLexer.integration.test.ts` compares the split with each server's
`EXPLAIN AST`.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/clickhouse/statements/clickhouseTokens.ts` | `lexClickhouse`: the tokens and `keywordOf`. |
| `src/sidecar/providers/clickhouse/statements/clickhouseStatements.ts` | The split, `planClickhouseRun`, `analyzeClickhouseSql`. |
| `src/sidecar/providers/clickhouse/statements/clickhouseClassify.ts` | `classifyClickhouse`: the class, the refusals, the review reasons, `inParts`. |
| `src/sidecar/providers/clickhouse/statements/clickhouseSettingsClause.ts` | `readSettingsClauses`: the `name = value` pairs of each SETTINGS clause. |
| `src/shared/providers/clickhouse/clickhouseSettingsPolicy.ts` | `deniedReadSetting`: the names a read's SETTINGS may not set. |
| `src/sidecar/providers/clickhouse/statements/clickhouseParams.ts` | The `{name:Type}` uses, the bind and the URL text of a value. |
| `src/shared/providers/clickhouse/clickhouseReviewReasons.ts` | The review reasons and their labels. |
| `src/sidecar/providers/clickhouse/statements/clickhouseScope.ts` | `clickhouseNamedTargets` and `clickhouseServerWideRead`: what a statement can reach, for MCP. See [mcp-scope](mcp-scope.md). |

## The tokenizer

- It knows only what a split needs: where a string, a quoted name, a comment, a `$tag$` string
  and a query parameter (`{name: Type}`) start and end. A semicolon inside one of them does not
  split.
- It follows ClickHouse's lexer. `$` is a name character. A `$tag$` string starts only where a
  token starts and only when its closing tag follows.
- A line comment is `--`, `# ` or `#!`, and it ends at a line feed only. White space is ASCII
  only, so a no-break space is a word character. Block comments nest.
- A backslash escapes the next character in a quoted part, and a doubled quote is one quote.
- A parameter's type holds no brace, semicolon or line break, so a stray `{` does not hide a
  split.

## The statements

- A statement runs from its first token to its semicolon or the end of the text, less the white
  space before that end. A comment after its last token is its own, so the caret in that comment
  takes the statement, as in PostgreSQL.
- A string, a quoted name or a block comment with no end is the one parse error. Its diagnostic
  runs from its opening mark to the end of the line, and the statements are empty.
- `selectClickhouseStatement` takes the statement at the caret with `statementUnderCaret`, as
  PostgreSQL does. A selection is the whole candidate: no statement, or two, is refused.
- `selectClickhouseScript` takes every statement of the selection, else of the whole text.

## The classifier

`classifyClickhouse` reads the first keywords and gives the plan's class.

| Class | Statements |
|---|---|
| Read | `SELECT`, `WITH ... SELECT`, `SHOW`, `DESCRIBE`, `EXISTS`, `EXPLAIN`, `CHECK TABLE`, a SELECT in brackets |
| Data change | `INSERT ... VALUES` or `SELECT`, `DELETE FROM`, `UPDATE t SET ... WHERE ...`, `ALTER TABLE ... UPDATE` or `DELETE`, `ALTER TABLE ... MATERIALIZE INDEX` |
| DDL | `CREATE` and `DROP` of a table, view, materialized view or database, `DROP DICTIONARY`, `TRUNCATE`, `RENAME TABLE`, `DICTIONARY` or `DATABASE`, `EXCHANGE TABLES`, `OPTIMIZE TABLE`, an `ALTER TABLE` of columns or `ADD INDEX` |

- `ALTER TABLE` takes ADD, DROP, MODIFY, RENAME and COMMENT COLUMN, and ADD INDEX. DROP INDEX and
  CLEAR INDEX are refused.
- A mutation (`UPDATE`, `DELETE`, `MATERIALIZE INDEX`) is the one command of its ALTER. A comma
  after the WHERE of an UPDATE or DELETE, or any comma after MATERIALIZE INDEX, starts a second
  command, and the statement is refused.
- A WITH list leads to the statement after it, so `WITH 1 AS x INSERT ...` is an INSERT.
- `UPDATE` with no WHERE is refused, as ClickHouse refuses it.
- `TRUNCATE ALL TABLES`, `TRUNCATE TABLES FROM` and `TRUNCATE DATABASE` are refused, because they
  empty a whole database.
- `FORMAT` is the clause only after an expression and before a name at the end, so `ORDER BY format`
  names a column. `INSERT INTO outfile` names a table, and `ON cluster.x = b.x` is a join.

## What is refused

A refusal happens before any request. Each has a code and a text (`REASON_TEXTS`), and the editor
marks the statement with the text.

- `INTO OUTFILE`, `ON CLUSTER`, `INSERT ... FORMAT` with inline data, and a read's own `FORMAT`.
  The app reads every result in one format and runs a statement on the profile's server only.
- A data change with its own `SETTINGS`, because it could set `mutations_sync` or the time limit.
  A DDL statement's SETTINGS run, because a table's settings are part of its DDL.
- `SET` and temporary tables, because each run has no session. `USE`: the toolbar picks the
  database.
- `SYSTEM`, `KILL`, `GRANT`, `REVOKE`, access-control objects, `BACKUP`, `RESTORE`, `ATTACH`,
  `DETACH`, `INSERT INTO FUNCTION`, and any statement not on the lists.

## A read's SETTINGS clause

- A read's SETTINGS runs. `readSettingsClauses` reads each `name = value` pair at any depth,
  because a subquery's own settings could change what the statement may do.
- `deniedReadSetting` refuses a name the app keeps (`settings-denied`), and the text names it.
  A clause wins over the URL settings, so the app refuses the name and sends the text unchanged.
- The denied names are these:
  - `readonly`, `allow_ddl`, `profile`, `additional_table_filters`, `additional_result_filter`,
    `max_execution_time` and `max_execution_time_leaf`.
  - Each name that holds `_overflow_mode`, the `_leaf` forms too.
  - `default_format`, `date_time_output_format`, `interval_output_format` and each
    `output_format_*`.
  - The HTTP settings of the app's own answer, among them each `http_native_compression_*`.
  - `format_display_secrets_in_show_and_select` and `extremes`.
- `profile` is denied because a named settings profile can set every denied name. The two filter
  settings hold SQL that could read outside an assistant's database allowlist.
- `url()`'s own `http_*` settings run. The match ignores case, because another case is the
  server's unknown-setting error.
- A shape the reader does not know is `settings-unreadable`, and nothing is sent: a quoted name, a
  query parameter, a call or a dotted name as the value.
- A test checks that each name `readSettings` sends is denied. A live test checks that each server
  alias of a denied name (`system.settings.alias_for`) is denied too.

## The review reasons

A write that needs the user's review carries its reason codes (`reviewReasons`). The adapter's
`reasons` gives their labels from `CLICKHOUSE_REVIEW_REASON_LABELS`, and the confirm lists them.

| Code | When |
|---|---|
| `no-where` | `DELETE` with no WHERE, a `DELETE` or `UPDATE` with a constant WHERE |
| `drop`, `truncate` | `DROP` of an object, `TRUNCATE` |
| `drop-column` | `ALTER TABLE ... DROP COLUMN` |
| `modify-column` | `MODIFY COLUMN` of a type, or with TTL, ALIAS, MATERIALIZED or EPHEMERAL |
| `mutation` | `ALTER TABLE` UPDATE, DELETE or MATERIALIZE INDEX |
| `exchange`, `or-replace` | `EXCHANGE TABLES`, `CREATE OR REPLACE` |
| `deduplicate`, `cleanup` | `OPTIMIZE ... DEDUPLICATE`, `OPTIMIZE ... FINAL CLEANUP` |

- A WHERE is constant when it names no column, or when one OR branch holds only such parts and
  comparisons of an expression with itself (`n = n`). A call such as `toUInt8(1)` names no column.
- A TTL, ALIAS, MATERIALIZED or EPHEMERAL word counts at any place in a MODIFY COLUMN, also after a
  DEFAULT, CODEC or COMMENT (`LOSSY_MODIFY`).
- A change of a COMMENT, CODEC or DEFAULT alone, a REMOVE, and a MODIFY SETTING or RESET SETTING of
  the column have no reason. `MODIFY COLUMN x FIRST` has the reason, because 26.3 and 26.8 read
  FIRST there as the column's type.
- `OPTIMIZE ... FINAL CLEANUP` removes the deleted rows of a ReplacingMergeTree for good.

## Writes in parts

The classifier marks `inParts` on a write that commits in parts: an INSERT ... SELECT, a CREATE
that holds a SELECT at any depth, POPULATE or `CLONE AS`, a RENAME or DROP list, and DROP
DATABASE. A CREATE VIEW is not in parts. An error of such a write does not say that nothing
changed. See [clickhouse-writes](clickhouse-writes.md).

## Query parameters

- A read's `{name:Type}` take the draft's values. `clickhouseParameterUses` finds the uses with
  the server's lexer rules, and the bind takes each saved value by its name in the order of first
  use.
- A missing value is `parameters-missing`, and a NULL for a type that is not `Nullable` is
  `parameter-null`.
- A write that uses a parameter is `parameters-write`, before its values are checked. The client
  adapter's `writesTakeNoValues` means that no value is asked for a write.
- A value of an escaped type escapes a backslash, a tab, a line break, a carriage return and a
  NUL, because the server reads those types in the escaped form. `ESCAPED_TYPE` lists them:
  `String`, `FixedString`, `Enum` and the SQL aliases such as `VARCHAR(255)`, `TEXT` and
  `BINARY(n)`.
- Any other type goes as typed, so the user writes ClickHouse's literal, such as `['a','b']`. NULL
  is `\N`.
- Under a database allowlist an `Identifier` parameter refuses the statement, because its value
  can name any database (`clickhouseNamedTargets` gives null).

## The plan and the analysis

- `planClickhouseRun` throws the selection's error or the refusal, so nothing is sent. With
  `writes` it plans a write with its class and the `destructive` fact.
- Explain plans a SELECT only. Explain of any other read, an EXPLAIN too, is
  `explain-not-available`.
- `analyzeClickhouseSql` answers the shared `SqlAnalysis`. Where no write runs, the editor marks
  an allowed write with `Only a read statement runs here.`
- The adapter tells the analysis that writes run when it has a run, so the editor allows a write
  wherever ClickHouse runs.

## The draft in the window

- The client adapter has `catalog: 'clickhouse'`, no `schemas`, `scripts` and no `sessions`. The
  toolbar shows no schema picker, and the Run menu has Run all and On error and no Commit group.
- Completion offers ClickHouse's words (`CLICKHOUSE_KEYWORDS`: PREWHERE, FINAL, SAMPLE, ARRAY
  JOIN, LIMIT BY and the rest), but not SETTINGS or FORMAT. A name goes in bare or in backticks
  (`clickhouseIdentifier`).
- Format uses the `clickhouse` dialect of `sql-formatter` (`formatSql.ts`). `#` and `#!`
  comments, backtick names, lambdas and `{name:Type}` parameters stay.

## How to change the common things

- **Allow a new statement.** Add its case to `classOf` in `clickhouseClassify.ts` with its class,
  its review reasons and `inParts`. Add a case to `clickhouseStatements.unit.test.ts`, and a live case
  to `clickhouseLexer.integration.test.ts` when it adds a clause.
- **Deny a new read setting.** Add the name to `NAMES` in `clickhouseSettingsPolicy.ts` with its
  group. Run the alias test against both servers.
- **Add a review reason.** Add the code and its label in `clickhouseReviewReasons.ts`, give it in
  the classifier, and test it.
- **Take a new parameter type.** Edit `ESCAPED_TYPE` in `clickhouseParams.ts` when the server
  reads the type in the escaped form.

## Not built

- A write takes no query parameter, until a live test shows that the server takes them in each
  write form.
- DROP INDEX and CLEAR INDEX of a skip index do not run.

## Related

- [clickhouse](clickhouse.md): the map of the ClickHouse pages
- [clickhouse-reads](clickhouse-reads.md): what a read sends
- [clickhouse-writes](clickhouse-writes.md): what a write sends
- [postgresql-runs](postgresql-runs.md): the shared draft and Format
- [sql-table-dialogs](sql-table-dialogs.md): the skip index dialogs
