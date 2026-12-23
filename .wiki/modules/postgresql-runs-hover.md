---
title: Functions, values, the hover and the signature help in a SQL draft
type: module
covers:
  - src/renderer/editor/sql/functions/sqlFunctions.ts @55489880c828
  - src/renderer/editor/sql/functions/sqlSuggestFunctions.ts @20c84ab4d6ae
  - src/renderer/editor/sql/sqlOperandContext.ts @6f3c91400546
  - src/renderer/editor/sql/sqlWriteSuggest.ts @65e2cd221cc1
  - src/renderer/editor/sql/sqlValueContext.ts @8d7f842cca23
  - src/renderer/editor/sql/sqlHover.ts @196a436a070f
  - src/renderer/editor/sql/functions/sqlSignature.ts @cf9761ddb43e
  - src/renderer/editor/sql/sqlHoverProvider.ts @9e3a0c031e2a
  - src/shared/providers/clickhouse/clickhouseEnum.ts @1d806e714a37
edges:
  - {type: uses, target: postgresql-runs-completion.md}
  - {type: uses, target: postgresql-runs.md}
  - {type: tested-by, target: ../../src/renderer/editor/sql/functions/__tests__/sqlFunctions.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/sql/__tests__/sqlWriteSuggest.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/sql/__tests__/sqlValueContext.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/sql/__tests__/sqlHoverSignature.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# Functions, values, the hover and the signature help in a SQL draft

This page covers four parts of the SQL editor's help: the function entries, the values of a
column, the hover and the signature help. The source, the column loader and the scope of the
caret are on [postgresql-runs-completion](postgresql-runs-completion.md).

The trap: no list is better than a wrong one. When two relations can own a column, or a body's
outputs cannot be told, the code gives nothing. Do not add a guess.

## Where the code is

| File | What it holds |
|---|---|
| `editor/sql/functions/sqlFunctions.ts` | The parser of the function lines, `functionEntries`, `functionKindAllowed`. |
| `editor/sql/functions/sqlFunctionsPostgresql.ts`, `editor/sql/functions/sqlFunctionsClickhouse.ts` | The function lines of each dialect. |
| `editor/sql/functions/sqlSuggestFunctions.ts` | `functionsFor`: the functions a clause takes. |
| `editor/sql/sqlOperandContext.ts` | `operandAt`: the column whose value the caret types. |
| `editor/sql/sqlWriteSuggest.ts` | The INSERT and UPDATE helpers and `valueItems`. |
| `editor/sql/sqlValueContext.ts` | `valueContextAt`, `valueColumn`, `valueText`: values in a string. |
| `editor/sql/sqlHover.ts` | `hoverAt` and `plainText`. |
| `editor/sql/functions/sqlSignature.ts` | `signatureAt`, `namesCall`, `signatureInfo`, `parameterIndex`. |
| `editor/sql/sqlHoverProvider.ts` | `registerSqlHover` and `registerSqlSignatureHelp`. |

`editor/` in the table is `src/renderer/editor/`. The modules are pure and read the
completion source's memory.

## Functions

- Each dialect has a hand-written list, one signature a line: `[kind:]name(args) -> result | doc`.
  The kind is `agg:`, `win:`, `tbl:` or `kw:`. `kw:` is a word with no brackets, such as
  `current_date`. The lists are `sqlFunctionsPostgresql.ts` and `sqlFunctionsClickhouse.ts`.
- `sqlFunctions.ts` parses the lines one time and makes one entry a name. The entry shows the
  shortest signature, and its details show each overload.
- The entry inserts a snippet with the caret in the brackets. A ClickHouse parametric aggregate
  inserts `quantile($1)($0)`, and a window function adds `OVER ($0)`.
- `functionsFor` gives the functions a clause takes. No aggregate goes in WHERE, ON, GROUP BY, SET
  or VALUES. A window function goes in the select list, ORDER BY and ClickHouse's QUALIFY only. A
  clause that the scope cannot name takes each function.
- A table function goes in FROM and JOIN. On PostgreSQL it goes in the select list too, for `unnest`
  and `generate_series`.
- No function comes at the start, in LIMIT, in a column list, in a SET target, in USING or in a
  write's target.
- Functions come only after a typed letter, because an empty word would list hundreds.
- The keyword lists hold no function word.

## INSERT, UPDATE and values

- INSERT's column list holds the columns that the role may insert and the list does not name yet.
  The required columns come first, and an identity by default comes last. A required column is NOT
  NULL with no default. An identity ALWAYS column and a computed column are left out.
- Right after `INSERT INTO [schema.]t `, one snippet writes the required columns with their VALUES.
  With no required column, it writes the first 8 insertable columns that have no default.
- More than 12 required columns give no snippet (`TEMPLATE_LIMIT`), because a part of them makes an
  insert that the server refuses. MERGE's target and a place after a column list give none.
- A SET target holds the columns that the role may update and the list does not set yet. Only the
  left side of each top-level item counts as set: a name, or a tuple `(a, b) = (...)`. A computed
  and an identity ALWAYS column are left out.
- A ClickHouse key column stays in a SET target, marked KEY and last. The key is the primary, the
  sorting or the partition key.
- `operandAt` finds the column whose value the caret types outside a string: after `=`, `<>`, `!=`
  or `==`, after IS or IS NOT, and at a slot of `INSERT INTO t (cols) VALUES (...)`. A cast, a
  function call, LIKE or `||` gives none.
- A boolean column after a comparison or at a slot starts the list with `true` and `false`.
- A VALUES slot adds NULL for a nullable column, DEFAULT on PostgreSQL, and the enum's labels
  quoted. On ClickHouse only a `Nullable` type gets NULL.
- The slot of a generated or identity ALWAYS column gets DEFAULT only. The slot of a column that the
  role may not insert, or that ClickHouse computes, gets nothing.
- After IS, the list holds IS's words only. TRUE and FALSE come for a boolean column only.
- A column that two relations share gives no value.

## Enum values inside a string

- Inside a string that is compared with an enum column, the list holds the enum's labels in the
  enum's order, and nothing else. The values have no profile switch.
- `valueContextAt` finds the column of the string: after `=`, `<>`, `!=` or `==`, inside
  `col IN (...)`, in `SET col = ...`, and at a position of `INSERT INTO t (cols) VALUES (...)`.
  `NOT IN` and `GLOBAL IN` count too.
- A cast after the string, a function call, `LIKE`, `||`, a dollar-quoted string and an INSERT with
  no column list give no context.
- `valueColumn` finds the relation through the scope: the alias or the table name, else the one
  relation of the innermost block that has the column.
- Two owners, or a block with a body whose outputs cannot be told, give no list, because no list is
  better than a wrong one.
- A PostgreSQL table named past its alias, `FROM orders o ... orders.status`, gives none, as the
  server refuses it. ClickHouse reads it.
- PostgreSQL's description gives `enumLabels` from `COLUMNS_SQL` in `postgresqlDescribe.ts`, also
  through a domain over an enum. An enum of more than `PG_ENUM_LABELS_MAX` (500) labels gives none.
- ClickHouse's labels come from the column's type text through `clickhouseEnumLabels`, the parser
  that the grid's cell editor uses. `clickhouseUnescape` reads each label as the server does. An
  array of an enum gives no labels, and neither does an enum of more than 500 labels
  (`CLICKHOUSE_ENUM_LABELS_MAX`).
- The editor replaces the inside of the quotes. A string that the user has not closed ends at the
  word at the caret, so the label takes no SQL text after it.
- `valueText` doubles a label's `'`. An `E'...'` string also doubles a backslash, and a ClickHouse
  string escapes both with a backslash.
- A string with no enum column gets an empty list, and a closing quote lists nothing.
- The config schemas take a stored `enumValuesInStrings`, because a saved profile can hold it and
  the schemas are strict. Nothing reads the field.

## The hover

- `hoverAt` reads memory only. A relation that is not loaded shows nothing and asks the loader one
  time, so the next pause shows it.
- A column shows its type, its marks, the enum's first 12 labels and its comment. The marks are PK,
  the foreign key's target, NOT NULL, the default, identity and generated.
- A column is qualified, such as `o.customer_id`, or bare with one owner in the caret's block. A
  bare name counts a CTE's and a subquery's outputs among its owners.
- A bare name shows nothing while one of the block's relations is not loaded, because that relation
  may have the name too.
- A relation in FROM or JOIN, also after its schema, and an alias show the relation, its column
  count, its primary key and its comment. A CTE or a subquery shows what it is.
- In FROM and JOIN the name after a keyword or a comma is the relation, and the word after it is
  its alias. So in `FROM t x JOIN u t` the first `t` shows the table `t`.
- A function name before `(` shows each overload's signature and the first one's doc.
- A keyword-like function shows only when each relation of the block is loaded and no column has
  the name.
- A name that two relations share, a keyword, a string and a comment show nothing.
- Text from the database goes through `plainText`, which escapes each Markdown mark. So a comment
  such as `# x` or an image link shows as text.
- PostgreSQL's comments come from `obj_description` and `col_description` in
  `postgresqlDescribe.ts`. A write on the connection drops them with the columns, so a
  `COMMENT ON` shows after the next load.

## The signature help

- `signatureAt` walks back to the open bracket and counts the commas at that bracket's own depth.
  So `substr(a, (1 + |` is the second argument of `substr`.
- `namesCall` tells whether the word before a bracket names a call. A keyword's bracket, such as
  `IN (`, `VALUES (`, `THEN (` or `OVER (`, is a group, and the walk goes on to the call around it.
- A bracket that declares columns gives none: after INTO, TABLE, UPDATE, REFERENCES, ONLY, WITH or
  RECURSIVE, also with a schema. A CTE's column list gives none too. The `) AS (` after it tells it.
- ClickHouse's `in(x, set)` is a function, but `x in (1, 2)` is no call of it. A table function
  after FROM is a call.
- The second bracket of ClickHouse's `quantile(0.5)(x)` gives none. In the first bracket a
  parametric function marks no parameter, because the bracket may hold the levels or the arguments.
- `parameterIndex` maps an argument past the list to a trailing `...`. Each overload marks its own
  parameter, and the first overload that takes the argument is active.

## How to change the common things

- **Add a function.** Add a line to `sqlFunctionsPostgresql.ts` or `sqlFunctionsClickhouse.ts` in
  the form `[kind:]name(args) -> result | doc`. An overload is one more line with the same name.
  Then run `src/renderer/editor/sql/functions/__tests__/sqlFunctions.client.test.ts`.
- **Let a clause take a kind of function.** Edit `functionKindAllowed` in `sqlFunctions.ts`, or
  `NO_FUNCTION` in `sqlSuggestFunctions.ts`.
- **Add a mark to a column's hover.** Add the field to `SqlColumnFacts`, fill it in the loader, and
  add it in `columnLines` of `sqlHover.ts`. Send text from the database through `plainText`.
- **Add a word whose bracket is no call.** Add it to `NOT_A_CALL` in `sqlSignature.ts`. Add a word
  that declares columns to `BEFORE_DECLARATION`.

## Not built

- A function that the user's own database defines is in no list. It has no entry, no hover and no
  signature help.
- A SQLite draft has no column loader, so it gets no values and no column hover. The editor reads
  it in the PostgreSQL dialect, so its functions are PostgreSQL's.

## Related

- [postgresql-runs-completion](postgresql-runs-completion.md): the source, the loader and the list
- [postgresql-runs](postgresql-runs.md): the map of the pages on a SQL draft
- [postgresql-runs-editor](postgresql-runs-editor.md): the date helper, Format and query parameters
- [clickhouse-edits](clickhouse-edits.md): the grid's cell editor, which reads the same enum labels
