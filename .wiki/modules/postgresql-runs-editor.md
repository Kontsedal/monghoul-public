---
title: The SQL editor's tools (the date helper, Format and query parameters)
type: module
covers:
  - src/renderer/features/mongodbQuery/queryToolbar/dateHelper.dialects.ts @ffc2dabd8680
  - src/renderer/features/sqlQuery/toolbar/providerQuery.toolbar.ts @247bc566a6dc
  - src/shared/providers/sql/formatSql.ts @51de5f42314f
  - src/renderer/editor/sql/sqlFormatEdit.ts @51330da496da
  - src/renderer/editor/formatButton.tsx @0b4f1dabf68f
  - src/renderer/features/sqlQuery/providerQuery.format.ts @1f01803fa714
  - src/renderer/editor/sql/sqlEditor.tsx @95c0a82908d5
  - src/renderer/workspace/providers/openProviderDraft.ts @0950b0ebcffc
  - src/shared/providers/sql/sqlParameters.ts @922b21535677
  - src/renderer/features/sqlQuery/parameters/providerQuery.parameters.ts @b8bafca1d213
  - src/renderer/features/sqlQuery/parameters/parameterBar.tsx @e6d110d2e548
  - src/renderer/features/sqlQuery/parameters/parameterInputs.ts @a3e31a6adfef
  - src/shared/providers/clickhouse/clickhouseDateText.ts @3ccf2561e61a
  - src/sidecar/query/providerTabs/providerTabsDescribe.ts @e3d60f03652a
  - src/sidecar/providers/postgresql/run/postgresqlParameterTypes.ts @70e4194b00c6
  - src/shared/providers/sql/sqlReviewDigest.ts @8629ba7f0918
  - src/sidecar/providers/run/operationResults.ts @1653f0c799a8
  - src/sidecar/mcp/tools/workspace/sqlDrafts.ts @e3f08f3f81f0
  - src/renderer/workspace/providers/sql/sqlWriteConfirm.ts @cbe42f90451c
edges:
  - {type: uses, target: postgresql-runs.md}
  - {type: uses, target: postgresql-parser.md}
  - {type: uses, target: editor.md}
  - {type: related, target: clickhouse.md}
  - {type: related, target: ../flows/run-action.md}
  - {type: tested-by, target: ../../src/renderer/features/mongodbQuery/queryToolbar/__tests__/dateHelper.dialects.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/sql/__tests__/formatSql.client.test.ts}
  - {type: tested-by, target: ../../src/renderer/editor/sql/__tests__/sqlFormatEdit.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/sql/__tests__/sqlParametersParity.unit.test.ts}
  - {type: tested-by, target: ../../src/renderer/features/sqlQuery/parameters/__tests__/providerQuery.parameters.client.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/run/postgresqlParameterTypes.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# The SQL editor's tools

This page covers these tools of a SQL draft: the date helper, the Format command and the query
parameters with their strip of values. The draft's engine is PostgreSQL, ClickHouse or SQLite. The
route that binds the values is on [postgresql-runs-route](postgresql-runs-route.md).

The trap: the formatter package forgives odd input and can return other code with no error. Each
path that formats must pass the guard `sameSqlTokens`, on the whole new text and not only on the
selection.

## Where the code is

| File | What it holds |
|---|---|
| `features/mongodbQuery/queryToolbar/dateHelper.dialects.ts` | `DATE_FORMATS`, `renderDateCode` and `dateNoteOf`: the helper's output for each engine. |
| `src/shared/providers/sql/formatSql.ts` | `formatSql`, the guard `sameSqlTokens`, `formatOnOpen` and `compactSelectLists`. |
| `src/renderer/editor/sql/sqlFormatEdit.ts` | `formatSqlInEditor` and `mapCaret`: the edit in the editor. |
| `src/renderer/editor/formatButton.tsx` | `FormatButton`, shared with MongoDB's editor. |
| `src/shared/providers/sql/sqlParameters.ts` | `parametersOf` and `uniqueParameters`: the shared scan of a text. |
| `features/sqlQuery/parameters/providerQuery.parameters.ts` | `createProviderParameters`: the fields, the saves and the missing values. |
| `features/sqlQuery/parameters/parameterInputs.ts` | `parameterInputOf` and `invalidValueText`. |
| `features/sqlQuery/parameters/parameterBar.tsx` | `ParameterBar`: the strip above the editor. |
| `src/sidecar/query/providerTabs/providerTabsDescribe.ts` | The route `providerTabs.describeParameters`. |
| `src/sidecar/providers/postgresql/run/postgresqlParameterTypes.ts` | `PostgresqlParameterTypes`: the types the server gives each `$n`. |

The renderer paths in the table are under `src/renderer/`.

## The date helper

- A draft's toolbar has MongoDB's date helper: one controller and one panel for each engine.
- `literal` writes the picked instant as UTC in the engine's words:

| Engine | Formats in `DATE_FORMATS` | Output |
|---|---|---|
| PostgreSQL | Timestamp, Date, Epoch | `TIMESTAMPTZ '… +00'`, `DATE '…'`, `to_timestamp(…)` |
| ClickHouse | DateTime64, Date, Epoch | `toDateTime64('…', 3, 'UTC')`, `toDate('…')`, `toDateTime(…, 'UTC')` |
| SQLite | Text, Date, Epoch | `'YYYY-MM-DD HH:MM:SS'`, the day's text, the epoch's seconds |

- A ClickHouse epoch with milliseconds, before 1970 or after the last `DateTime` second is
  `fromUnixTimestamp64Milli(<ms>, 'UTC')`. `toDateTime` cuts the milliseconds, and the server
  moves a value outside a `DateTime`'s years to the nearest end with no error.
- A ClickHouse day outside 1970-01-01 to 2149-06-06 is `toDate32('…')`, for the same reason.
- A SQL range is a condition on a `column_name` placeholder. A range of whole days ends with `<`
  the day after its last day, so a timestamp column keeps all of the last day.
- `dateNoteOf` gives the line under the output. The helper says a server rule there and changes
  no value:
  - ClickHouse compares a `Date` with a `DateTime` column at midnight in the column's time zone.
  - The calendar starts at 1800, but a `Date32` or a `DateTime64` holds 1900 to 2299. A written
    day outside those years adds `CLICKHOUSE_YEARS_NOTE`.
  - SQLite compares a date's text as text, so the column must hold the same form.
- `createProviderToolbar` attaches the helper with `attachWhen`, which reads its props one time.
  So the helper waits for the tab record's engine, or a ClickHouse draft gets PostgreSQL's words.
- The toolbar tier `noDateHelper` and the debloater flag `editor.dateHelper` remove the helper.

## How Format starts

- A SQL draft formats with MongoDB's Format command `editor.format`, whose `tabTypes` name
  `provider-query`. These start it: Ctrl+S, the palette row, the Monaco action `monghoul.formatSql`
  on Shift+Alt+F, and the floating `FormatButton`.
- Format is no Monaco formatting provider: one for the `sql` language is global to each draft.
- `sqlEditor.tsx` passes the draft's dialect: `clickhouse`, `sqlite`, else `postgresql`. One
  format runs at a time. A read-only SQL editor has no button and does not format.
- The `sql-formatter` package loads on demand in its own chunk, `sql-formatter-vendor`.
  `scripts/checks/boot-budget.ts` forbids the package at boot.

## The Format button

- `FormatButton` floats over the code in the editor's top right corner, clear of the scrollbar.
  It shows at all times, so a new user finds it. Both editors keep 8 px above line 1, and
  MongoDB's IntelliSense badge ends at `FORMAT_BUTTON_CLEAR_RIGHT_PX`, left of the button.
- The button formats on click. `mouseDown` only prevents the default, so the editor keeps the
  focus.
- Its opacity is 70 % idle, 85 % while the editor has the focus, 100 % on hover, and 40 % with
  the wait cursor while a format runs. Its title is then "Formatting…".

## What Format may change

- `formatSql` sets each option of the package, so a new default of the package does not change
  the output. Keywords, names, functions and types keep their case (`'preserve'`). The text's
  leading and trailing white space stay.
- Each dialect keeps its own parameters: PostgreSQL's `$1`, ClickHouse's `{name:Type}`, and
  SQLite's `?`, `?NNN`, `:name`, `@name`, `$name` and `#name`.
- The guard `sameSqlTokens` compares the old and the new text with `lexSql`. The code tokens must
  be the same in order, and each comment the same up to white space. A difference is the failure
  `changed`.
- The space between two tokens must also stay where it means something (`glueAt`):
  - Operator characters that form one operator. On PostgreSQL a sign at the end of a run with
    none of `~ ! @ # % ^ & | ?` may come apart, so `a=-1` formats to `a = -1`. A sign with an
    operator character after it stays, so `<->` is one operator.
  - ClickHouse has a fixed list of operators, so only `->` and `<=>` stay joined. SQLite's list
    keeps `->`, `->>`, `<<` and `>>` joined.
  - A `.` and its neighbour: `a.b`, and ClickHouse's `t.1`, which the package writes as `t .1`.
  - A string prefix such as `N'..'` or `U&'..'`, and two strings in a row.
- The SQLite lexer reads the Tcl forms `$a::b` and `$a(x)` as one token, as SQLite's tokenizer
  does, so the guard refuses a split of one. It reads U+00A0 and U+FEFF as name characters.

## The edit, its failures and its limits

- `formatSqlInEditor` formats the selection, or the whole text with no selection, as one undo
  step. A result equal to the text makes no edit.
- The guard also checks the whole new text. A selection that starts in a comment or a string is
  read out of its place, so the check of the selection alone is not enough.
- A text typed while the package loads or runs drops the result with no word (`stale`).
- The caret goes after the same count of non-space characters (`mapCaret`). A text with CRLF
  keeps CRLF.
- A failure leaves the text and shows a warning toast, "Could not format the SQL". The detail is
  the package's first line, the guard's refusal, or a limit's text. The window does not log it,
  because it may quote a token of the user's SQL.
- `FORMAT_SQL_MAX` is 100,000 characters. A longer text is `too-long` before the package runs.
- `FORMAT_SQL_MAX_DEPTH` is a bracket depth of 100. The package's time grows with the square of
  the depth, and 1,000 nested brackets take more than a second. A deeper text is `too-deep`.
- A result over `SQL_SOURCE_BYTES` (1 MiB) is `too-long`, because such a text could be saved but
  not run.

## A new draft opens formatted

- `providerTabs.create` takes `format: true`. The sidecar then formats the request text with
  `formatOnOpen`, so the run on open runs the text that the editor shows. A text it cannot
  format goes in as it was.
- For a Browse draft, `compactSelectLists` puts the SELECT list on few lines, wrapped at 80
  characters, so a wide table does not open as a tall column list. The guard checks that text.
- These callers pass `format: true`: Browse and `openSqlDraft` in `openProviderDraft.ts`, a
  favorite, the logs window, AI Activity and the Database Map's drafts.
- These do not format: the table dialogs' Open as Draft, which opens the builder's own text, a
  copy of an assistant's review, and a draft an assistant makes.

## Query parameters: the fields

- A draft takes values for PostgreSQL's `$1`, ClickHouse's `{name:Type}` and SQLite's
  placeholders. The values save with the request in `SqlRequest.parameters`.
- `parametersOf` reads the names outside strings, quoted names and comments, with no server call.
  The sidecar does not trust it: each engine's plan reads the parameters again, and
  `src/shared/providers/sql/__tests__/sqlParametersParity.unit.test.ts` holds the scans together.
- PostgreSQL's `$0`, `$1abc` and `a$1` are no parameters. A cast gives the type, and the scan
  reads the whole type: a schema as in `pg_catalog.date`, a name of more words as in
  `timestamp with time zone` or `character varying(20)`, and `[]`.
- `createProviderParameters` gives one field a name, in the order of first use. It scans the
  first record at once and an edit after 150 ms (`PARAMETER_SCAN_DEBOUNCE_MS`).
- A field's value is its saved text, NULL, or nothing entered. A ClickHouse value takes NULL
  only in a `Nullable` type.
- A name that the request schema refuses shows the reason and takes no value: a PostgreSQL number
  over `$100`, a name over 128 characters, a SQLite number over `?999`. Such a name keeps no
  entry, because a saved list with it would fail each later save of the draft.
- A value edit saves the whole list through the draft's lane, as named entries of the names the
  text uses. An entry whose name left the text goes at that edit.
- The limits refuse an edit with a toast, "Could not keep the value", and save nothing: 100
  values, 16 KiB a value and 64 KiB in all (`src/shared/providers/sql/sqlLimits.ts`). A NUL in a
  PostgreSQL value is refused too.

## Query parameters: a run

- Run, Explain, a margin run, a script run and Retry ask for a missing value first. The check is
  a run guard (`runs.guard` in `providerQuery.runInputs.ts`), so a key, the palette and the
  toolbar all pass it.
- A missing value shows the toast "A value is missing" with "Enter a value for $2.", puts the
  focus in the first such field, and sends nothing. `missingFor` reads the text that the run
  would take. A refused name is not missing: the run goes on, and the sidecar says why.
- A run of a result's statement (Load more, Refresh, Rerun with N rows) does not ask. It names
  offsets in the text of the run's revision, and the sidecar checks the values of each run.
- A ClickHouse write asks for no value (`writesTakeNoValues`), because the sidecar refuses a
  `{name:Type}` in a write at once.
- A run on open with a value missing is skipped with no word. With its values, it runs.
- A write's confirm shows the values it binds under its statement. `sqlWriteConfirm` reads them
  from `SqlWriteReview.parameters`, labelled `$1` on PostgreSQL and by name on ClickHouse.
- A favorite saves the draft's request with its values, and a cloned tab copies them.

## The strip

- `ParameterBar` shows only while the text uses a parameter. It sits above the editor's panels,
  on the result viewer's editing surface, and scrolls past 120 px of height.
- Each field is MongoDB's `EditInputs` with Value and, where the type takes it, NULL. A field
  with a value has a clear button.
- A boolean is `true` and `false` in one segmented row, with neither chosen until it holds one.
  NULL and then Value leaves it empty, so Run asks for it and sends no empty text.
- Enter runs, except while an IME composes. Escape gives the focus back to the SQL editor.
- A field does not take the focus on mount, so typing in the editor goes on. Only a run's request
  for a missing value focuses one (`focusRequest`).
- `parameterInputOf` gives each field its type label and its input: the server's type, else the
  cast or ClickHouse's type text. SQLite names no type, so its input is text.
- The inputs are the grid editor's: true and false, the calendar for a date or a timestamp, an
  enum's labels, else the text. ClickHouse's `Date`, `Date32`, `DateTime` and `DateTime64(p)` use
  `clickhouseDateText.ts`: the wall clock as UTC parts, with a fraction of at most `p` digits.
- `invalidValueText` marks a whole number that does not read or is out of its type's range, a
  decimal that does not read, and an enum value that is no label. A ClickHouse enum also takes a
  label's number. The field keeps the value, and the server's answer is the last word.
- A type the server could not tell shows `type unknown`, with the reason in its hover.

## The types from the server

- When the focus comes into the strip from outside it, the controller saves the draft's waiting
  request (`lanes.flush`) and calls `providerTabs.describeParameters` with the editor's text.
  The route reads the target from the saved draft and names it in the answer's `target`.
- Only PostgreSQL describes, and only for a text with a `$n`. Another engine answers `engine`. A
  profile that needs its password answers `locked` and connects nothing.
- `statementsToDescribe` takes each SELECT, INSERT, UPDATE, DELETE or MERGE that uses a `$n`, at
  most ten (`DESCRIBE_STATEMENTS_MAX`). It leaves out EXPLAIN, because PREPARE does not take it.
- Nothing executes and no value is sent. Each statement is prepared on a metadata client, in a
  READ ONLY transaction that ends with ROLLBACK, and is deallocated in the same transaction.
- The describe is not a sandbox. A PREPARE takes the relation locks its statement names, such as
  an INSERT's RowExclusiveLock, and holds them until the ROLLBACK. A literal's conversion runs
  the type's input routine.
- Each PREPARE goes in the extended protocol, so the server takes one statement. It declares a
  number the statement does not use as `text`, so a statement that uses `$3` alone still prepares.
- The search path of a PREPARE is the draft's schema. The catalog read uses `pg_catalog, pg_temp`.
- One deadline of 5 s holds for the describe (`DESCRIBE_DEADLINE_MS`). It starts when the client is
  in hand, through the `onClient` option of `withMetadataClient`. The profile's connect timeout
  bounds the connect. If the deadline counted the connect, a slow network would use it up, and the
  user would never get the types. Each PREPARE gets the time that is left, capped by the profile's
  query timeout, and a 1 s lock limit.
- A lock wait or a limit stops the describe. The later statements get `DESCRIBE_STOPPED_TEXT`,
  and the answer is not kept. An abort 2 s after the deadline ends the client.
- A statement with `$0` or a number over `$100` is not prepared and gives its numbers the reason,
  because the type list is as long as the highest number. `prepareTypes` refuses such a number too.
- A statement the server cannot prepare gives its numbers the server's error as the reason.
- The types come from `pg_prepared_statements.parameter_types`, each with its base type, its
  category and its enum labels. The sidecar keeps an answer five minutes, by the connection, the
  profile's revision, the database, the schema and a hash of the text.
- The window takes an answer only when its `target` is still the draft's and the text is
  unchanged. A text edit drops the types at once, before the 150 ms scan.
- The window writes no type into the request (`typeOid` stays null), so no digest changes.

## An assistant's values

- `query_execute` takes `request.parameters`: PostgreSQL's in order or by name, ClickHouse's by
  name. They pass the same plan, class check, allowlist and review as the text.
- A PostgreSQL value cannot change which statement runs. A ClickHouse `{db:Identifier}` value can
  name a database, so `namedScopeRefusal` reads it at the submission and again at the approval.
- `sqlReviewDigest` holds the values, so a retry must send the same values. The approval binds
  the values that the review draft's strip shows. A value the user typed there is an edit.
- Approve binds the text and the values this window showed at the click. A draft another window
  changed is refused with `DRAFT_CHANGED_TEXT`, or its digest differs in the sidecar.
- The review card holds no code and no value.
- `workspace_update` that changes a draft's text clears its saved values (`sqlDrafts.ts`). So an
  assistant cannot write `SELECT $1::text` over the user's draft and read the value back.
- The trail's `full` mode keeps each parameter's name and blanks its value (`mcpArgsSummary.ts`).
- A user's Run of its draft and an approved review mark the result `boundValues`. A digest of a
  short value can be found by trial, so `assistantResult` answers such a result with an empty
  `requestDigest`. An edited review that binds values gives no `executedDigest`.

## How to change the common things

- **Add a date format.** Add the option to `DATE_FORMATS` and its text to `literal`, both in
  `dateHelper.dialects.ts`. Add a case to `dateHelper.dialects.client.test.ts`.
- **Change what Format may touch.** Edit `glueAt` or `operatorJoin` in `formatSql.ts`, and add
  the case to `src/shared/providers/sql/__tests__/formatSql.client.test.ts`. Keep both guard calls: in
  `formatSql` and in `formatSqlInEditor`.
- **Format a new kind of draft on open.** Pass `format: true` to `providerTabs.create`. Do not
  format in the window after the tab exists, or the run on open runs another text.
- **Add an input for a type.** Add the type to `postgresqlInput` or `clickhouseInput` in
  `parameterInputs.ts`, and its check to `invalidValueText`.

## Not built

- MongoDB's Format fails with no word. Only a SQL draft shows the failure toast.

## Related

- [postgresql-runs](postgresql-runs.md): the map of the pages of a PostgreSQL run.
- [postgresql-runs-route](postgresql-runs-route.md): the route that binds the values, and Run.
- [postgresql-runs-completion](postgresql-runs-completion.md): SQL completion.
- [postgresql-runs-results](postgresql-runs-results.md): the result grid and its views.
- [editor](editor.md): MongoDB's editor, which shares the Format command and the button.
- [clickhouse](clickhouse.md) and [sqlite](sqlite.md): how each engine binds its parameters.
