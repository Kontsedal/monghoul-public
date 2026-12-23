---
title: How a PostgreSQL Run travels (the route, the executor, the tab mark, Run in the window)
type: module
covers:
  - src/sidecar/query/providerTabs/providerTabsRun.ts @b18f1092a27e
  - src/sidecar/query/providerTabs/providerTabsRunPlan.ts @1ed894d06d5c
  - src/sidecar/query/providerTabs/providerTabs.ts @4bbf81165bdf
  - src/shared/providers/postgresql/postgresqlExplainOptions.ts @bca56c619a34
  - src/renderer/workspace/providers/sql/sqlExplainMenu.ts @0bcf7efef2ac
  - src/renderer/data/serverPush/serverPush.uiState.ts @e7f7ad78feb3
  - src/sidecar/providers/postgresql/contract/postgresqlRunPlan.ts @f5b5344e35ee
  - src/sidecar/providers/postgresql/run/postgresqlExecutor.ts @9537c155c4fc
  - src/sidecar/mcp/tools/query/sqlQueryExecute.ts @5cb268426a46
  - src/sidecar/workspace/tabs/providerTabRuns.ts @dfa07aa8fbb7
  - src/sidecar/workspace/tabs/providerSessionResults.ts @e98f6716559e
  - src/sidecar/workspace/startupSweeps.ts @54a33e44f54e
  - src/sidecar/workspace/tabs/providerTabData.ts @274529361dee
  - src/sidecar/workspace/tabs/providerTabWrites.ts @b45a33f4cd73
  - src/sidecar/providers/postgresql/contract/postgresqlSessionSecrets.ts @8c28d077c9cb
  - src/renderer/workspace/providers/runSubmissions.ts @9e00876082f8
  - src/renderer/workspace/providers/sql/sqlRunPrepare.ts @efa9050dada9
  - src/renderer/features/sqlQuery/providerQuery.controller.ts @f4db2869ff7b
  - src/renderer/features/sqlQuery/providerQuery.phase.ts @9ea5f5c5e5ac
  - src/renderer/features/sqlQuery/providerQuery.runInputs.ts @7294cf2d6748
  - src/renderer/features/sqlQuery/providerQuery.runCommands.ts @ecc04a8120ae
  - src/renderer/features/sqlQuery/providerQuery.retarget.ts @f99f79ea4713
  - src/renderer/features/sqlQuery/providerQuery.runTarget.ts @a982d2fcbf8f
  - src/renderer/editor/sql/sqlStatementMarks.ts @ca059d19c5da
  - src/shared/providers/sql/statementPick.ts @02379dda444a
  - src/renderer/features/sqlQuery/useAutoRunOnOpen.ts @61de2b0b2c3e
  - src/renderer/workspace/tabs/editorFit.ts @e2d3936ee7a9
edges:
  - {type: uses, target: query-run-coordinator.md}
  - {type: uses, target: postgresql-reads.md}
  - {type: uses, target: postgresql-parser.md}
  - {type: related, target: postgresql-runs.md}
  - {type: related, target: ../flows/run-action.md}
  - {type: tested-by, target: ../../tests/integration/providers/postgresql/run/postgresqlRunsRoute.integration.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/contract/__tests__/postgresqlRunPlan.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/postgresql/run/__tests__/postgresqlExecutor.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/workspace/tabs/__tests__/providerTabRuns.unit.test.ts}
  - {type: tested-by, target: ../../src/renderer/workspace/providers/__tests__/runSubmissions.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# How a PostgreSQL Run travels

This page covers one Run of a SQL draft on a PostgreSQL profile: the route, the plan, the
executor, and the tab's mark and result. It also covers an assistant's run, the typed password,
Run in the window and a target move. The read is on [postgresql-reads](postgresql-reads.md). The
lifecycle around the run is on [query-run-coordinator](query-run-coordinator.md). Read it before you
change what happens between the click on Run and the stored result.

The trap: the route runs the saved text and not the text on screen. The window must save the text
first, and each offset it sends must place the saved text.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/query/providerTabs/providerTabsRun.ts` | `execute` and `prepareWriteReview`. |
| `src/sidecar/query/providerTabs/providerTabsRunPlan.ts` | `checkedTab` and `plannedTabRun`: the checks and the plan that both routes share. |
| `src/sidecar/providers/postgresql/contract/postgresqlRunPlan.ts` | `planPostgresqlRun`, the parameter rules, `runPolicyOf`. |
| `src/sidecar/providers/postgresql/run/postgresqlExecutor.ts` | `createPostgresqlExecutor`, `versionGateOf`, `readEditRefusal`. |
| `src/sidecar/mcp/tools/query/sqlQueryExecute.ts` | `executeSqlQuery`: an assistant's run. |
| `src/sidecar/workspace/tabs/providerTabRuns.ts` | `ProviderTabRuns`: the mark, the result, the startup sweep. |
| `workspace/providers/runSubmissions.ts` | The window's Run action. |
| `workspace/providers/sql/sqlRunPrepare.ts` | `prepareSql`: what a draft's Run sends. |
| `features/sqlQuery/providerQuery.controller.ts` | The draft: `previous`, `errorLink`, and its parts. |
| `features/sqlQuery/providerQuery.phase.ts` | The run's `phase`. |
| `features/sqlQuery/providerQuery.runInputs.ts` | The selection, the parameters, and the guard before a run. |
| `features/sqlQuery/providerQuery.runCommands.ts` | Run, Explain, Stop, Retry, Reload rows. |
| `features/sqlQuery/providerQuery.retarget.ts` | The move to another connection, database or schema. |
| `editor/sql/sqlStatementMarks.ts` | The band and the margin buttons. |

The renderer paths in the table are under `src/renderer/`.

## The route

`providerTabs.execute` takes the tab, `expectedRequestRevision`, the selection and the caret as
UTF-16 offsets, and the operation ID. Its optional fields are `resultLimit`, `rowOffset`,
`explain`, `explainRequest`, `writeReviewToken`, `autoRun` and `manualCommit`. It runs the tab's saved
text and takes no text from the caller. It checks in this order, before anything registers:

| Check | Answer |
|---|---|
| The tab is an open provider tab that this build can read (`writableTab`) | `NOT_FOUND`, or `TabUnavailableError` |
| No review of an assistant's request waits on the tab | `FORBIDDEN` with `UNDER_REVIEW_TEXT` |
| The revision is the tab's | `CONFLICT` with `StaleRequestRevisionError` |
| The offsets are inside the saved text | `BAD_REQUEST` |
| An assistant's draft does not ask for a manual commit | `FORBIDDEN` |
| The selection or the caret gives one statement | `BAD_REQUEST` with a `SqlSelectionError` |
| Explain is asked for a read or a data change that is not an EXPLAIN | `explain-not-available` |
| The Explain request names only options of the engine's list | `explain-option` |
| The class is allowed, and a write is allowed here | The refusal's reason, or `write-not-available` |
| Each `$n` has a saved value | `parameters-not-here`, `-zero`, `-too-many`, `-gap`, `-missing` |
| The profile has a password to use | `UNAUTHORIZED`, `PASSWORD_REQUIRED` |
| The profile did not change while the route read it | `CONFLICT` with `StaleProfileRevisionError` |
| The engine's server runs the Explain (`SqlRun.explainRefusal`, ClickHouse's Analyze) | `explain-option` |
| A later window (`rowOffset`) is of a read that can page: no write, no Explain | `BAD_REQUEST` |
| A destructive write, or a write on a protected profile, brings its review token | `BAD_REQUEST` |
| No transaction opened in the tab while the route checked | `CONFLICT` |

- `checkedTab` holds the first four checks. A script's routes and the reviews use it too.
- A statement refusal is `BAD_REQUEST` with a `StatementNotSupportedError` as its cause. The
  formatter in `src/sidecar/trpc.ts` sends its reason as `data.reason`, so the editor can word it.
- A parser that did not load answers `PRECONDITION_FAILED`. A refusal that the tab does not show
  reaches the user as `FORBIDDEN`, so a Run is not silent.
- The route answers when the run settles, with the operation ID, the status, the result and
  `statement`. A position `p` in the executed text is `sourceStartUtf16 + p - prefixUtf16`.
- A last statement runs to the end of the text, so its trailing spaces and comment belong to it.
- The cap is the call's `resultLimit`, else the profile's result cap. An Explain has the most
  rows, `SQL_RESULT_CAP.max` (`runResultLimit`), because ClickHouse's Analyze and Pipeline answer a
  row for each line. The timeout is the
  profile's query timeout, or `SQL_MAINTENANCE_MS` if longer for a command outside a transaction.
- The user's Run of an assistant's draft is the user's. The tab's origin labels the log row, and
  such a draft opens no transaction.

## The plan, the parameters and Explain

- `planPostgresqlRun` is the one validator of the draft route and MCP's `query_execute`. It
  reads the parser only. `paramNumbersOf` reads each `$n` from the parser's tree, and
  `postgresqlBindOf` finds each value by its name, or by its place in a list with no names.
- The run's request holds the bound values only (`SqlRunPlan.bind`). A saved value that the
  statement does not use is not sent, and the text keeps its `$n`. The log holds no value. The
  read and the write bind the values in order, as text that the server casts.
- `takesParameters` allows a `$n` only in SELECT, INSERT, UPDATE, DELETE, MERGE and an EXPLAIN of
  one of them. A `$n` in another place, such as a DDL default, is `parameters-not-here`. The
  server takes no value there and would answer a bound one with 08P01.
- `$0` is `parameters-zero`. A missing number below the highest is `parameters-gap`. A number
  over `SQL_PARAMETERS_MAX` is `parameters-too-many`. The plan refuses each before a request.
- Explain puts a prefix before the statement's text and parses that text again. Therefore the class,
  the mode and the version gate are those of the executed text.
- The window sends the Explain request it wants, `{ mode, options }`.
  `postgresqlExplainRequestFor` (`src/shared/providers/postgresql/postgresqlExplainOptions.ts`)
  checks it against `POSTGRESQL_EXPLAIN_OPTIONS`: BUFFERS, VERBOSE, SETTINGS, WAL, TIMING OFF,
  SERIALIZE and MEMORY. A word not on the list, and an option that measures a run in an estimate,
  are `explain-option`. The prefix holds the list's own words in the list's order, then FORMAT
  JSON, never a text the window sent.
- With no request, a read takes `ANALYZE, BUFFERS` and a data change the estimate. A data change
  that asks for Analyze gets the estimate too, because ANALYZE would run the write: WAL, TIMING
  OFF, SERIALIZE and BUFFERS go, and the other options stay. The plan, the policy, the result and
  the answer carry the request that the statement sent.
- `versionRefusal` reads the options of the parsed EXPLAIN against `server_version_num`
  (`postgresqlExplainVersionRefusal`): SETTINGS needs 12, WAL 13, BUFFERS without ANALYZE 13,
  SERIALIZE and MEMORY 17. The run's version gate refuses one the server lacks before the statement
  runs, a typed EXPLAIN too. GENERIC_PLAN is not on the list: the extended protocol refuses a `$1`
  with no value.
- The Explain button's menu sets the connection's choice, which the sidecar keeps in the
  connection's provider UI state (`uiState.setProviderExplain`, the `providerExplain:` key).
  Explain, the toolbar's main part and `query.explain`, sends that choice (`RunEnv.explainChoice`).
  `providerTabs.explainSupport` answers the server's version for the menu
  (`PostgresqlServerVersions`, kept per profile and revision).
- A window that saves the choice pushes `uiState:providerState` with the connection's ID. Every
  window then reads the connection's state again (`serverPush.uiState.ts`), so its menu and its next
  Explain take the choice.
- `EXPLAIN_RUNS_TITLE` says that a read runs, when the choice is Analyze. A rerun of a result
  sends the request the result names (`explainRequestOf`), so an estimated plan stays an
  estimate.
- `explainClass` accepts a typed EXPLAIN ANALYZE, with any `analyze` option and value, only when it
  wraps a read SelectStmt. It is then a read. A wrapped write is refused `explain-analyze`. The
  read's REPEATABLE READ READ ONLY transaction is the second guard: a write there fails with the
  error 25006. ANALYZE runs the read to its end, so only the time limit shortens it.

## The executor and the log row

- `createPostgresqlExecutor` checks the class again, because each execution validates again. It
  refuses a write before registration when the executor has no write path
  (`WRITES_UNAVAILABLE_TEXT`), on a read-only profile, and when a needed review did not come. An assistant's write runs by the same rules.
  An allowed write registers its receipt and runs through `PostgresqlWrites`.
- The read gets the profile's target, the database, the schema, the mode, the cap, the
  coordinator's deadline and signal, and a version gate. The mode is `show` for SHOW. The gate
  (`versionGateOf`) answers `STATEMENT_NOT_SUPPORTED` for a form newer than the server.
- The digest is `postgresqlExecutionDigest`: the connection and its revision, the executed text, the
  parameter pairs, the cap and the window's first row. It also has the result byte budget, the
  origin and the policy mode `['postgresql-v1', accessMode, statementClass]`.
- `src/sidecar/providers/sql/run/sqlExecutorParts.ts` holds the parts that the SQL engines share: the
  error envelope of a run that did not reach the server, the end of the log row and telemetry.
- A statement of a script brings its script's `HeldLease` in `policy.held`, and the executor
  passes it on. Run all is on [postgresql-scripts](postgresql-scripts.md).
- `readEditRefusal` decides before a read whether the read captures an edit snapshot. It answers
  `read-only` for a read-only profile and `shape`
  for a statement that `editableSelect` refuses. See [postgresql-edits](postgresql-edits.md).
- The log row is one query of the editor. A success captures its rows as a table through
  `prepareQueryResponse`, under the profile's result storage. An error keeps its code and
  SQLSTATE, and its message is `The query failed (<code>).` when the profile keeps result data
  off disk. A stop is `QUERY_CANCELLED`, with the reason `superseded` after a newer run.

## An assistant's run

- `query_execute` with a PostgreSQL request goes to `executeSqlQuery` when the profile's provider
  equals `request.providerId`. Another provider answers `PROVIDER_MISMATCH`.
- Before anything registers it checks the row cap, the operation ID, the plan over the whole
  text, the review policy and the password. A bad cap is `INVALID_REQUEST`, and a profile that
  saves no password is `PASSWORD_REQUIRED`. The plan needs one supported statement and a value
  for each `$n`. The scope and the profile's access mode are checked too. An `ask` policy, a
  destructive write and a write on a protected profile open a review. See
  [mcp-approval](../flows/mcp-approval.md).
- `query_explain` takes the same function with `call.explain`, an Explain request, and the same
  checks. The run is the engine's own Explain, `plan.explain` is set, and the result is never cut
  at the row cap (`SQL_RESULT_CAP.max`). An estimate asks no review, and an analyze asks as a read
  asks, under the tool name `query_explain`. The review holds the text that runs, prefix
  included. The tool's page is [mcp-tools](mcp-tools.md).
- A run with no review keeps the `sqlReviewDigest` of its call for its ID in `submittedRuns`,
  for 1,000 IDs at most. A retry of the ID with another text is `REQUEST_CONFLICT`, also when
  the other text selects the same statement. A refused statement's answer names its `reason`.
- The run has an MCP owner, an MCP authorization for the request's database and the `mcp`
  origin. The mode `tab` opens a draft with `origin: 'mcp'`, whose result is current, and
  `headless` opens none. A retry of the ID opens no second draft and answers the same run.

## The tab's mark, its result and the startup sweep

- The executor's `tabResults` is `WorkspaceModel.providerTabRuns`. Each write is one link of the
  tab's chain. The executing mark is the key `execution` in `tabs.data`, with `operationId`,
  `startedAt` and the run's request revision. A clone does not take the mark.
- The mark is a `data` key because MongoDB's startup sweep matches `$.executing` in
  `tab_results` with result version 1, which is also `SQL_RESULT_VERSION`.
- `setResult` writes the envelope to `tab_results.result` and clears only the mark of its own
  run. A closed tab loses the mark too, so a restore brings back no ended run. It takes no result.
- The disk copy is `storedSqlResult`. An error's `detail`, `hint` and `constraint` do not go to
  disk. With `storeResultDocs` off, the copy keeps the columns and the completeness with no rows
  and no notices, gives an error the generic message, and carries `rowsWithheld: true`.
  `tab:execute-complete` and the route's answer carry the whole result.
- When the disk copy differs from the result, `setResult` holds the whole result for the tab in
  `providerSessionResults.ts`. `WorkspaceModel.readTab` puts it back over the stored copy of the
  same operation, so `tab.get` and the two run events agree. A run whose copy is the result
  itself drops the entry, and so does a close. A restart empties the map.
- A result records `requestRevision`. A source save sends `providerResults:stale` with the tab
  and the new revision. The result is a `Previous result` while its revision is below the tab's.
  A result with no revision is the current one.
- `providerTabs.updateView` saves what the window shows: `view` (`table`, `raw` or `chart`), the
  table's columns, the chart, the editor's caret and split, the fullscreen, the preview drawer and
  `resultLimit`. A view save changes no revision.
- At startup `WorkspaceModel.clearStaleExecutingFlags` runs `ProviderTabRuns.sweep`, the Redis
  sweep and then MongoDB's. `sweep` does not throw. It first settles the write receipts that did
  not finish, and a write's tab gets the result that its receipt holds.
- Each provider tab with a mark loses it, a closed tab too. An open tab whose stored result is
  not that run's gets `QUERY_INTERRUPTED` with `INTERRUPTED_TEXT`, the run's start and the
  mark's request revision. A script that writes gets `SCRIPT_WRITE_UNKNOWN` in its place. Nothing
  runs again.
- A row or a result of a version that this build cannot read stays as it is. MongoDB's sweep
  and `findTabIdByResultOperation` match one tab type, because both result versions are 1.

## A password to type

- `databasePasswordState` is the one rule for the profile summary and the profile view. A
  summary is `credentials-required` when the profile has no usable password and either Save
  password is off or the stored one is unreadable. A value held for this run at the profile's
  revision is a usable password.
- A held session password sends `providerProfiles:invalidate`, so a listing reads the new value.
  The MCP connection list keeps such a profile. Only `unsupported` drops out.

## Run, Stop and Explain in the window

- A draft runs through the window's Run action, so a run outlives the tab's controller. The
  action asks for the password first when the profile summary is `credentials-required`.
- It flushes the tab's lanes until the request lane holds nothing, then reads the text, the
  editor's offsets and the saved revision in one turn. A `PASSWORD_REQUIRED` refusal asks one
  time and sends one more time with a new operation ID. The statement place goes to `placed`.
- `SqlEditor` reports its selection and caret as UTF-16 offsets through `sqlEditorState.ts`. The
  store keeps a tab's offsets and markers while its editor is not mounted.
- The controller's `phase` is `idle`, `waiting`, `running`, `committing` or `stopping`. A run
  whose operation carries `waitingForSlot` is `waiting`: the view says "Waiting for a slot", and
  Stop stays on. `previous` is true for a result of an older request, for an edit that is not
  saved yet, and while a run of another operation is on.
- `errorLink` is the error's place in the source while the draft is unchanged. After a change it
  is the executed text with the place marked. Only the window that sent the run has a link.
- The analysis runs 300 ms after the last text change (`ANALYSIS_DEBOUNCE_MS`). The controller
  drops an answer for older text. Parse errors and statements that do not run are editor markers.
- A write result with the status `unknown` is the outcome `unknown`, live or stored: the panel
  "Write outcome unknown" with no Retry. One polite `role="status"` region says the phase and
  the outcome. `runs.stop` adopts a run that the tab knows only by its stored mark.
- Explain starts no run while one is on. Retry runs the failed statement again through
  `RunRequest.statement`, as Explain when it was one.
  `query.stop` and `query.explain` are commands with default chords (`keybindings/commands.ts`).

## The run on open

- A new Browse draft and a favorite with a connection mark the tab fresh
  (`markTabAsFreshlyCreated`). `useAutoRunOnOpen` calls `autoRun` one time, when the tab first
  shows with text. The mark can come after the view mounts, so `freshTabs.ts` counts its marks
  and the hook reads them again through `useSyncExternalStore`.
- History, AI, map and generated drafts do not run on open, and no tab restored at start does.
- The Run sends `autoRun: true`. The route plans it with writes off and reads the profile's
  `autoRunOnOpen`, where absent is on. A write, a plan refusal or a profile with it off is the
  `AUTO_RUN_SKIPPED_TEXT` refusal (`PRECONDITION_FAILED`): nothing runs, and the window shows
  nothing. A profile that needs its password asks nothing on open. Another refusal shows.
- The editor fits its code when the draft opens. `SqlEditor` reports its content height after
  the first layout with a width of at least 120 px (`FIT_MIN_WIDTH_PX`). The panel takes the
  code's height, at least four lines and at most half of the tab (`editorFit.ts`). An editor
  with no width yet wraps each character to its own line, so the fit waits for the width.

## Which statement Run takes

- The analysis's statements go to the editor store (`setSqlStatements`). The sidecar parses the
  text again at the Run and picks by the same rule (`statementUnderCaret`), so a mark is advice.
- **The band.** `.sql-run-band` is the theme's primary colour at 9 percent over the statement
  under the caret, with two statements or more. It does not show with a selection, above 2,000
  statements (`STATEMENT_MARK_LIMIT`), or after an edit until the next analysis.
- **The words.** `runLabelOf` gives `Run selection` with a selection, `Run statement` with two
  statements or more, else `Run`. The words keep the last analysis's list while the user types.
- **The margin buttons.** A play glyph (`.sql-run-glyph`) stands on the first line of each
  statement that can run, with two statements or more. A click runs that statement's text only
  (`runRange`), and does nothing while a run is on. The Run refuses with `QUERY_CHANGED` when
  the saved text no longer holds that text. No button shows in an editor narrower than
  `GLYPH_MIN_WIDTH`, 240 px, or above `GLYPH_LIMIT`, 500 statements.
- **The tip.** The first Run from the caret in a draft with two statements or more shows the
  one-time `run-statement` tip. A selection, a margin button and Explain show none.
- Monaco keeps one line end in a model. At the mount, `reportNormalizedLineEnds` in
  `sqlEditor.tsx` sends the model's text to the controller when it differs from the saved text
  in its line ends only. Without it, each offset of the analysis is off until the first edit.

## Target moves

- A change of the draft's connection, database or schema is a target change.
  `providerTabs.updateRequest` takes an optional `connectionId` of a profile of the draft's
  engine, else `BAD_REQUEST`. `planRequestSave` writes `data.connectionId` on a move and
  `data.targetRevision` on a target change.
- `saveProviderRequest` deletes the `tab_results` row in the same transaction (`clearResult`),
  forgets the session copy and sends `tab:invalidate`. It answers the run of the old target, and
  the route stops that run through `stopRun`.
- `setResult` stores no result of a revision before `targetRevision` (`beforeTargetChange`). The
  startup sweep writes no interrupted read for such a run.
- The route refuses a target change while a write runs on the tab (`CONFLICT`). It refuses a change
  of the connection or the database while the tab's transaction is active.
- In the window, a move goes through the request lane at once. The toolbar's connection list
  holds the summaries of the draft's engine that are not `unsupported`. A move keeps the
  database where the new connection lists it, else it takes that connection's first database
  and the search path.
- A draft whose connection was deleted keeps its text and its toolbar. It takes its own saves
  (`profileGone: 'allow'`) and does not run until a move.

## How to change the common things

- **Add a check before a Run.** Put it in `checkedTab` when the reviews and the scripts need it
  too, else in `plannedTabRun`. Add a case to `postgresqlRunsRoute.integration.test.ts`.
- **Add a statement refusal.** Throw `StatementNotSupportedError` with a reason code from
  `planPostgresqlRun`. The route and MCP then both refuse, and the editor gets `data.reason`.
- **Change what the disk copy keeps.** Edit `storedSqlResult`, and keep `hasSessionOnlyFields`
  in `providerTabRuns.ts` in step, or `tab.get` loses the field after the run's event.
- **Add an Explain option.** Add it to `POSTGRESQL_EXPLAIN_OPTIONS` with its version and its
  mode. The menu, the prefix and the version gate read the list. Add a row to
  `postgresqlExplainOptions.unit.test.ts`.

## Related

- [postgresql-runs](postgresql-runs.md): the map of the pages of a PostgreSQL run
- [postgresql-runs-editor](postgresql-runs-editor.md): the date helper, Format and query parameters
- [postgresql-runs-results](postgresql-runs-results.md): the result shell, the grid and the windows
  of a read
- [postgresql-sessions](postgresql-sessions.md), [postgresql-writes](postgresql-writes.md)
- [run-action](../flows/run-action.md): the window's Run from the click to the result
