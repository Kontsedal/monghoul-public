---
title: ClickHouse reads (the run, Stop, the values, Explain and the table export)
type: module
covers:
  - src/sidecar/providers/clickhouse/run/clickhouseReads.ts @8ce61bcabfc3
  - src/sidecar/providers/clickhouse/client/clickhouseKill.ts @97c7bd456c78
  - src/sidecar/providers/clickhouse/run/clickhouseResult.ts @a686bdd9952f
  - src/sidecar/providers/clickhouse/run/clickhouseReadWindow.ts @97a8504500dc
  - src/sidecar/providers/clickhouse/run/clickhouseExecutor.ts @f893765858d9
  - src/sidecar/providers/clickhouse/transfer/clickhouseTableExport.ts @aae1a280b72b
  - src/sidecar/providers/clickhouse/run/clickhouseSqlAdapter.ts @d5eb6c6a3667
  - src/sidecar/providers/run/requestDigest.ts @444151b6ea79
  - src/sidecar/providers/sql/run/sqlResultSchema.ts @e0b1d2cbb350
  - src/sidecar/providers/sql/run/sqlExecutorParts.ts @534f54dd1087
  - src/sidecar/operations/activity/clickhouseTarget.ts @6fb8f53e23d5
  - src/shared/providers/clickhouse/clickhousePlan.ts @51a013eaf3c6
  - src/shared/providers/clickhouse/clickhouseExplain.ts @8f7f38070357
  - src/shared/providers/clickhouse/clickhouseAnalyze.ts @02aacec7e5c8
  - src/shared/providers/clickhouse/clickhouseQueryLog.ts @e81de61667cf
  - src/sidecar/providers/clickhouse/run/clickhouseEstimate.ts @719d53ba94a1
  - src/sidecar/providers/clickhouse/run/clickhouseQueryLog.ts @cb4a05def75c
  - src/sidecar/providers/clickhouse/run/clickhouseRunInsights.ts @23b2c5b0700b
  - src/sidecar/query/providerTabs/providerTabsProfile.ts @99c8c3dfb81c
  - src/renderer/results/views/explainView/planModel/explainView.clickhouse.ts @faa61b09460d
  - src/renderer/workspace/providers/sql/sqlColumnLook.ts @4ca5360efc78
  - src/renderer/workspace/providers/sql/sqlClientAdapters.ts @0ba9d82e8611
  - src/renderer/features/sqlQuery/resultArea/providerQuery.result.ts @521dbf7ee554
edges:
  - {type: uses, target: clickhouse.md}
  - {type: uses, target: clickhouse-transport.md}
  - {type: uses, target: clickhouse-statements.md}
  - {type: related, target: postgresql-reads.md}
  - {type: related, target: dataTransfer.md}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/run/__tests__/clickhouseReads.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/run/__tests__/clickhouseExecutor.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/clickhouse/__tests__/clickhousePlan.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/clickhouse/__tests__/clickhouseAnalyze.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/run/__tests__/clickhouseQueryLog.unit.test.ts}
  - {type: tested-by, target: ../../src/sidecar/providers/clickhouse/run/__tests__/clickhouseRunInsights.unit.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/run/clickhouseRunProfile.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/run/clickhouseReads.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/run/clickhouseValues.integration.test.ts}
  - {type: tested-by, target: ../../tests/integration/providers/clickhouse/transfer/clickhouseTableExport.integration.test.ts}
  - {type: tested-by, target: ../../src/renderer/results/views/explainView/planModel/__tests__/explainView.clickhouse.client.test.ts}
  - {type: tested-by, target: ../../tests/clientIntegration/clickhouseDraft.client.integration.test.ts}
last_verified: 2026-12-22
confidence: high
---

# ClickHouse reads

This page covers a ClickHouse read. It holds the run through the coordinator, the settings it
sends, the retry on a settings constraint, the errors, and Stop with its KILL. It also holds the
values and their notices, Explain, and the read of a whole table for an export.

The trap: a closed HTTP request ends a read on the server, so a KILL sent after the close finds no
query. A Stop sends the KILL first and closes the data request only when the KILL has answered.

The versions 26.3 and 26.8 on this page are the two that the test servers run.

## Where the code is

| File | What it holds |
|---|---|
| `src/sidecar/providers/clickhouse/run/clickhouseReads.ts` | `ClickhouseReads.run`, `readSettings`, `openReadAnswer`, the notices, `clickhouseProviderError`. |
| `src/sidecar/providers/clickhouse/client/clickhouseKill.ts` | `killClickhouseQuery` and `CLICKHOUSE_KILL_TIMEOUT_MS`. |
| `src/sidecar/providers/clickhouse/run/clickhouseResult.ts` | The columns, the category of a type, the cell of a token. |
| `src/sidecar/providers/clickhouse/run/clickhouseExecutor.ts` | `createClickhouseExecutor`: a read to `ClickhouseReads`, a write to `ClickhouseWrites`. |
| `src/sidecar/providers/clickhouse/transfer/clickhouseTableExport.ts` | `clickhouseTableReader`: a table's rows for an export. |
| `src/shared/providers/clickhouse/clickhousePlan.ts` | `legacyExplainText` and `readClickhousePlan`. It re-exports `CLICKHOUSE_EXPLAIN_PREFIX`, which `clickhouseExplain.ts` holds with the kinds, so the client loads the reader only with the first plan. |
| `src/sidecar/providers/clickhouse/run/clickhouseEstimate.ts` | `clickhouseEstimateOf`: the `EXPLAIN ESTIMATE` of an Explain. |
| `src/shared/providers/clickhouse/clickhouseAnalyze.ts` | `parseClickhouseAnalyze`: the text of `EXPLAIN ANALYZE` as plan nodes. |
| `src/shared/providers/clickhouse/clickhouseQueryLog.ts` | The types of a run's profile from the query log. |
| `src/sidecar/providers/clickhouse/run/clickhouseQueryLog.ts` | The profile's statements, a row as a profile, an error as a state. |
| `src/sidecar/providers/clickhouse/run/clickhouseRunInsights.ts` | `ClickhouseRunInsights`: the profile's tries and the `EXPLAIN ANALYZE` probe. |
| `src/sidecar/query/providerTabs/providerTabsProfile.ts` | The route `providerTabs.runProfile`. |
| `results/views/explainView/planModel/explainView.clickhouse.ts` | The plan's document for the view and the result header's badge. |

## How a read runs

- A draft runs through the shared routes and the coordinator, as a PostgreSQL draft does. The
  adapter's run (`clickhouseSqlRun`) plans with `planClickhouseRun` and reads the run profile.
- The coordinator's deadline is the profile's time limit plus `CH_CLIENT_DEADLINE_EXTRA_MS` (2 s).
  Therefore the server's own `max_execution_time` ends a slow read first, with its own error.
- `ClickhouseReads.run` takes a lease and sends one request: the operation ID as `query_id`, the
  draft's database, and the user's text with nothing appended.
- The digest is PostgreSQL's array with the tag `clickhouse-v1`. The log row's target names the
  profile and the database (`clickhouseTarget`). The error envelope, the log row's end and
  telemetry are the SQL engines' shared parts (`sql/run/sqlExecutorParts.ts`).
- A tab's read of one table can capture the grid's edit facts on its lease after its rows. A read
  with parameter values has no capture, because the capture's own reads would hold the
  placeholders. See [clickhouse-edits](clickhouse-edits.md).

## The settings of a read

- `readSettings` sends `default_format = JSONCompactEachRowWithNamesAndTypes` for each user.
- A user who may set settings also sends `readonly = 2`, `max_execution_time` in seconds,
  `timeout_overflow_mode = throw`, the output settings of the values, and
  `cancel_http_readonly_queries_on_client_close = 1`.
- A user with `readonly = 1` may set only the format. The fixture's `monghoul_readonly` user proves
  it.
- `openReadAnswer` checks `X-ClickHouse-Format`. Another format is an error
  (`FORMAT_MISMATCH_TEXT`), and the reader does not guess.
- A settings constraint (code 452) names the setting it refused, such as "Setting max_execution_time
  shouldn't be greater than 10". `constrainedSetting` drops that one setting, and the read runs
  again. Each try sends one setting less, so the tries end.
- The read does not drop `readonly` or `default_format` (`KEPT_SETTINGS`). A 452 that names no
  setting the read sent is the run's error.
- A run's read, the edit capture, the run insights and a table export all use `openReadAnswer`.

## Paging

- A window after the first page sends the `offset` setting, pinned, so a constraint cannot drop
  it in silence. A constraint that refuses it reads one more time with a skip on the client.
- For a `readonly = 1` user, or a statement that ignores the setting, the client skips the rows,
  up to `SQL_PAGE_SKIP_MAX_ROWS` (1,000,000). `offsetBySetting` tells which statements take it.
- Only a read pages. A write with a window is refused.

## The rows

- The reader keeps the cap plus one look-ahead row within the 8 MiB budget
  (`SQL_RESULT_PAYLOAD_BYTES`, `TabularCollector`). Then it leaves the stream, which ends the
  request, and the server stops the read.
- A row longer than the budget stops the read as `byte-limit` (`ClickhouseRowTooLongError`).
- `serverStats` holds the summary's read rows and bytes, as the header gave them when the first
  block went out.

## Errors

- A server error keeps the shared code names that PostgreSQL's errors use (`QUERY_SYNTAX`,
  `PERMISSION_DENIED`, `RESOURCE_NOT_FOUND`, `QUERY_TIMEOUT` and others), with ClickHouse's
  number in `serverCode` and its name in `serverCodeName`.
- A syntax error's 1-based UTF-8 byte position becomes a UTF-16 offset in the executed text
  (`utf16OfBytePosition`).
- Code 159, before or after the first row, is `QUERY_TIMEOUT` with the profile's limit in its
  text. Code 394 is `QUERY_TIMEOUT` after the deadline, else `QUERY_CANCELLED`.
- A refused connect (`ECONNREFUSED`, or Bun's `ConnectionRefused`) is `CONNECTION_REFUSED`: the
  request never reached the server. Any other transport error or a broken body is `CONNECTION_LOST`.

## Stop

- A Stop while the run waits for a permit sends nothing: `not-dispatched`.
- After the send, the Stop sends `KILL QUERY WHERE query_id = {id} ASYNC` on its own request,
  outside the permits, with `default_format = TabSeparated` only and its own 2 s signal.
- The data request ends only when the KILL has answered.
- A disconnect, a delete or the shutdown ends the data request at once through the lease's
  `lifecycle` signal, also while a Stop's KILL is on the way. The run then does not wait for that
  KILL.
- The run is `server-confirmed` only when a row of the KILL's answer names the query ID. A KILL
  that found no query answers 200 with no row. A refused KILL, or one with no answer within
  `CLICKHOUSE_KILL_TIMEOUT_MS`, is `client-disconnected`.
- The server refuses a KILL (code 497) from a user without `SELECT ON system.processes` and the
  KILL QUERY grant. A `readonly = 1` user may not set
  `cancel_http_readonly_queries_on_client_close`, so the server can run that user's stopped read
  on to its end. The app shows the run as cancelled, and the server's own limits end the query.
- The client deadline aborts the same way, as `QUERY_TIMEOUT`.
- The Database Map's reads use `killClickhouseQuery` too. Each map read has its own `query_id`.

## The values

`clickhouseValues.integration.test.ts` reads each column of the fixture's `value_types` table on
both test servers.

- Each value keeps the server's exact text. Integers to 256 bits, decimals with their scale, floats
  with `nan`, `inf` and `-inf`, dates, UUID, IP, enums and LowCardinality are their text.
- Numbers are not quoted. A read sends `output_format_json_quote_64bit_integers = 0` and
  `output_format_json_quote_decimals = 0`, also against a server profile that quotes them. A quoted
  number in an Array or a Map would read as a string.
- A String, FixedString or aggregate state whose bytes are not UTF-8 is a bytes cell
  `{kind: 'bytes', hex, originalBytes}`. The text `\xff` stays a string, so the two do not give the
  same cell. Only a result schema with `allowBytes` takes it (`sqlResultCodecs.ts`).
- The collector cuts the hex at the value bound (`cellOf`), and `isCutCell` marks a hex shorter than
  its bytes.
- The grid draws a bytes cell in the binary face with a `bytes` badge. The cell editor and
  click-to-filter refuse it. Copy, TSV, CSV and Excel write `\x` and the hex with a note
  (`bytesExportNote`, `bytesCellsNotice`). JSON, the stored result and an assistant's answer keep
  the typed cell.
- Array, Tuple, Map, Nested, JSON, Object, Dynamic, Variant and the geometry types are `json`, so
  MongoDB's viewer expands them. In a `json` column each cell is JSON text, and a Dynamic or Variant
  string is a JSON string.
- A DateTime column names its zone in `SqlColumn.timeZone`: the type's own, else the session's from
  `X-ClickHouse-Timezone`.

## The notices of a read

- `READONLY_VALUES_NOTICE`: a `readonly = 1` user may set no output setting, so the server sends
  NaN and infinity as null and a decimal with no trailing zeros. It shows when a column can hold a
  float or a decimal, also a `json` column whose type names Float, Decimal, Dynamic, Variant, JSON
  or Object (`holdsFloatOrDecimal`).
- `constrainedValuesNotice` names an output setting that a constraint made the read drop, and what
  the server then sent. `constrainedQuoteNotice` says that numbers inside nested values can show
  as strings.
- `NESTED_BYTES_NOTICE`: a nested value whose bytes are not UTF-8 reads with U+FFFD.
  `JSON_BYTES_NOTICE`: a Dynamic or Variant value of such bytes shows as `\x` and its hex.

## How the window shows a result

- `sqlColumnLookOf` gives each column its look by the type text. 64-bit and wider integers take
  `bigint`'s color, and UUID takes `uuid`'s.
- A DateTime draws as an instant in its zone, in the app's date format. The title, copy and export
  keep the exact text. A wall time in the repeated hour of a daylight-saving change keeps the
  server's text, because the text has no offset. The offsets are read 36 hours from the wall
  clock, so zones to UTC+14 hold.
- The error pill reads `QUERY_SYNTAX · Code: 62 SYNTAX_ERROR` (`errorBadgeOf`).
- The time's popover shows what the server read, such as `Read 1,286,144 rows, 39.3 MB`
  (`serverReadText`). It is the server's `read_rows` and `read_bytes` from storage, not the size of
  the answer, so it is not a badge in the header.

## Explain

- Explain of a SELECT sends `EXPLAIN PLAN indexes = 1, projections = 1, sorting = 1, json = 1 `
  before the statement (`CLICKHOUSE_EXPLAIN_PREFIX`).
- A server that refuses `projections` or `sorting` as an unknown setting (code 115) gets a prefix
  without them one time, padded to the same length, so error positions hold (`legacyExplainText`).
  No test server is old enough to show it; a unit test with a fake answer covers it.
- On 26.3 and 26.8, `sorting = 1` adds nothing to the JSON. The read order, the parts and granules
  after every index, the prewhere and the sort come only with `actions = 1`, which the prefix does
  not ask for. The reader keeps them when a plan has them.
- The reader keeps each step's `Node Id`, a skip index's description, the key's search, and the
  `Projections` a read analyzed for its parts. 26.8 adds a `Statistics` index, which can rule out
  parts before a projection does.
- `use_query_condition_cache = 0` and `use_skip_indexes_on_data_read = 0` change no count of
  `indexes = 1` on 26.3 or 26.8, also with a warm condition cache, so Explain does not send them.
- The read adds `EXPLAIN ESTIMATE` of the statement, with the same settings and parameter values:
  the parts, rows and marks summed over its tables, in `SqlResult.estimate`. A failed or empty
  estimate is left out and does not fail the Explain.
- The run answers the prefix's length and the Explain request. The client rebuilds the executed text
  with the request's prefix (`explainPrefixOf`), so error positions and Show executed hold.
- Explain has four kinds (`src/shared/providers/clickhouse/clickhouseExplain.ts`): Plan, the
  default, Analyze (`EXPLAIN ANALYZE `), Pipeline (`EXPLAIN PIPELINE `) and Syntax
  (`EXPLAIN SYNTAX `). A request names its kind as its one option. A request of no kind is
  `explain-option`. Only a Plan reads `EXPLAIN ESTIMATE`. Pipeline and Syntax answer text, which the
  result shows as rows, with no plan view.
- `readClickhousePlan` reads the answer's one cell into a tree, root first. 26.8's `Min-Max` reads
  as `MinMax`.
- A read's share is the first index's total and the last index's selected granules, because each
  index starts from what the one before it left (`granulesOf`).
- The plan table draws the plan model (`planModel.clickhouse.ts`): each step, its description, its
  table, one line for each index and the granules it selects. See
  [sql-plan-model](sql-plan-model.md). No step takes a colour for its kind.
- The badge's one caution is `ch.key-not-used` (`planFindings.clickhouse.ts`): a read of 64 granules
  or more whose primary key selected each granule. It applies while the key's condition is not
  `true` and does not name the key's first column. The result header's badge takes the caution tone for it
  (`filteredScan` in `clickhouseExplainStats`). The plan has no grade of its own.
- The plan's other findings: a skip index that skipped no granule, a partition key that selects
  every part for a filter, and one success under 10% of the granules. The idle skip index is a note,
  and a warning when its read holds half of the measured time or more. `clickhouseProfileFindings`
  reads a run's profile: rows read against rows returned, a spill, and the distributed note.
- The popover shows the estimate's rows and marks ("Est. granules") and no cost. With no estimate it
  shows neither, and not a 0. A Plan runs nothing, so it has no time and no returned rows.
- `EXPLAIN ANALYZE` is on 26.8 and not on 26.3 (a syntax error). It answers text, one line a row,
  and refuses `json = 1`. `parseClickhouseAnalyze` reads it into plan nodes with `runtime`: rows and
  bytes in and out, each stage's time, share and parallelism, and the query summary. The server
  rounds each number to three digits. `ClickhouseRunInsights.explainAnalyzeSupport` probes
  `EXPLAIN ANALYZE SELECT 1` once per profile and revision, and does not keep an `unknown` answer.
- Analyze runs only where the probe answered `supported`: the route asks `SqlRun.explainRefusal`
  before anything registers, and 26.3 gets `CLICKHOUSE_ANALYZE_UNSUPPORTED_TEXT`.
  `providerTabs.explainSupport` answers the probe to the Explain menu, which lists Analyze only
  after it passed. Analyze is a read: it runs with `readonly = 2`, the profile's time limit, Stop
  and the read's KILL, as a Run of the SELECT. The plan's readout shows Execution, Rows read and
  Peak memory (`clickhouseRunReadout` in `planFormat.ts`). `readClickhouseExplain` reads its lines
  into the plan, with the query summary on the root, and the plan model gives each step its own time
  as its self time.

## The profile of a run

- A run's `query_id` is its operation ID, so `providerTabs.runProfile({tabId, operationId})` finds
  the run's row in `system.query_log`. The route refuses a result that a later run replaced.
- `ClickhouseRunInsights.queryLogProfile` reads `DESCRIBE TABLE system.query_log` first and selects
  only the columns the log has. 26.3 and 26.8 have no `used_data_skipping_indices`,
  `used_join_algorithms` or `used_projections`; the used projections are in `projections`.
- It takes the row of type `QueryFinish` or `ExceptionWhileProcessing`, and the ProfileEvents of
  `CLICKHOUSE_PROFILE_EVENTS`.
- The server writes the log every 7.5 seconds by default. The read tries five times over ten seconds
  and then answers `pending`, or `unavailable` when the log's table never appeared. It never sends
  `SYSTEM FLUSH LOGS`.
- Each try is a read on a lease in the profile's queue, with `readonly = 2`, the profile's time
  limit or 5 seconds, whichever is less. It also sets `log_queries = 0`, which a settings constraint may
  drop. A `readonly = 1` user sends the format only.
- The profile read, the `DESCRIBE` and the Analyze probe each run under one deadline that covers the
  answer's body (`deadlineSignal`, `rowsWithin` in `clickhouseRunInsights.ts`). A server that sends
  its headers and stalls ends with "The server did not answer in time."
- A user with no grant on the log gets `no-access`, a server with no log `unavailable`, and any
  other failure `failed`. None of them is an error of the route. A row of a run that read other
  servers carries a note: its events count this server's work only.
- The model keeps 200 levels (`PLAN_DEPTH_MAX` in `planDepth.ts`) and ends a deeper plan with one
  "More steps" step. The reads of the model walk the tree with a stack.

## The table export

- `clickhouseTableReader` reads a table to its end with `openReadAnswer`: a run's settings, the
  export's time limit (`SQL_EXPORT_LIMIT_MS`, 4 hours) and the operation ID as `query_id`.
- The export writes each batch of 500 rows before it reads on, so the request's flow control holds
  the server back.
- A Stop sends the KILL and then ends the request, as a run's Stop does.
- A `readonly = 1` user sends no time limit, so the export's own deadline ends the request. The
  notices say that NaN, infinity and decimals are not exact.
- An error loses the statement's secret values (`withoutStatementSecrets`), because a ClickHouse
  error echoes its statement.
- A dictionary is refused, because its rows come from its source. The routes and Export Database are
  on [dataTransfer](dataTransfer.md).

## How to change the common things

- **Send a new read setting.** Add it to `readSettings`. Deny it in `clickhouseSettingsPolicy.ts`
  so that a read's SETTINGS cannot override it. Decide whether a constraint may drop it.
- **Add a notice.** Add the text in `clickhouseReads.ts`, push it in `collect`, and add its size
  to `reservedBytesOf`. Add it to the export's `noticesOf` too.
- **Change the caution of a plan.** Edit `keyNotUsedOf` in `planFindings.clickhouse.ts`. The
  badge in `explainView.clickhouse.ts` reads it.

## Related

- [clickhouse](clickhouse.md): the map of the ClickHouse pages
- [clickhouse-transport](clickhouse-transport.md): the request, the lease and the row reader
- [sql-plan-model](sql-plan-model.md): the plan model, the rules and the plan table
- [clickhouse-writes](clickhouse-writes.md): a write's run
- [clickhouse-edits](clickhouse-edits.md): the edit capture after a read
- [query-run-coordinator](query-run-coordinator.md): the coordinator around each run
