---
title: Telemetry & Event Tracking
type: guide
covers:
  - src/sidecar/telemetry/
  - src/sidecar/providers/redis/redisTrack.ts @3df665f27acf
edges:
  - {type: uses, target: ../modules/telemetry.md}
  - {type: related, target: ../decisions/provider-agnostic-telemetry.md}
last_verified: 2026-12-22
confidence: high
---
# Telemetry & Event Tracking

Monghoul's official builds send anonymous usage events, so we can see which features people use and
which ones fail. This page lists every event, what it carries and what it may never carry. Read it
before you add or change an event. The trap: an event must hold no name, no query text and no value
from a database, and a free-text property lets one in. No personally identifiable information (PII)
is collected.

## Privacy Principles

- **Anonymous, hashed device ID** — the identity is the hardware fingerprint from `getDeviceFingerprint()` in `deviceFingerprint.ts`. The Rust shell passes it in `DEVICE_FINGERPRINT`, and leaves it unset when `machine_uid::get()` fails or reads only white space (`fingerprint_from_lookup` in `src-tauri/src/lib.rs`). A missing variable gives an empty fingerprint, also for a sidecar started without the shell, and the random UUID in `ui_state.device_id` is then the identity. In events from builds before 3.0.0, every machine with a failed lookup shares one identity, because those builds hashed the literal `unknown`. `MixpanelProvider` hashes the value with SHA-256 (first 32 hex chars) before it leaves the machine. Not tied to any account, email, or identity.
- **No PII** — no connection strings, database names, collection names, query content, usernames, passwords, or file paths are tracked.
- **Bucketed values** — durations, document counts, and sample sizes are bucketed into ranges (e.g., `<100ms`, `1k-10k`) to avoid exact numbers.
- **No SQL text, no names, no values** — a SQL event carries no SQL text and no cell value. It names no database, schema, table or column. A Redis event carries counts of commands and no command text. A row count goes as `doc_count_bucket`. An error goes as the `error_category` of its code, because a database error's text can quote a value.
- **Opt-in** — a new install stores telemetry as off, and the user turns it on or off at any time via `uiState.setTelemetryEnabled`. It takes effect immediately. An install from before 3.0.0 keeps its stored value, which was on by default. So the events describe only people who agreed or upgraded, not every install.
- **Official builds only** — the release workflow bakes `MIXPANEL_TOKEN` into the official builds. A build with no token uses `NoopProvider`, and every tracking call does nothing. See "Configuration" below.

## Provider Architecture

Each analytics provider sits behind one interface, so no tracking call names it:

```
TelemetryProvider (interface)
├── MixpanelProvider   ← default (server-side SDK)
└── NoopProvider       ← when disabled or no token
```

To add a new provider (PostHog, Amplitude, etc.):
1. Create `src/sidecar/telemetry/providers/<name>Provider.ts` implementing `TelemetryProvider` (camelCase file name, see [naming](naming.md))
2. Add a case in `TelemetryService` constructor's switch statement
3. Change `provider: 'mixpanel'` to `provider: 'yours'` in `app.ts`

## Default Properties

Every event automatically includes:

| Property | Example | Source |
|---|---|---|
| `app_version` | `1.0.1` | `APP_VERSION` constant |
| `os` | `darwin`, `win32`, `linux` | `os.platform()` |
| `distribution_channel` | `direct`, `msstore`, `macappstore`, `flatpak`, `snap`, `appimage`, `deb`, `linux-other`, `dev` | `distributionChannel()` in `platform/installKind.ts`, computed once at start and injected as `getDistributionChannel`. The people profile carries it too |
| `session_id` | `a1b2c3d4-...` | Generated once per app launch |
| `days_since_install` | `0`, `14` | `ui_state.installed_at`, stamped on the first boot |
| `launch_number` | `1`, `37` | `ui_state.launch_count`, bumped every boot |
| `distinct_id` | `e5f6g7h8-...` | SHA-256 hash of the device fingerprint (or `ui_state.device_id` fallback); set by the provider |
| `theme` | `monghoul-dark`, `arctic-light` | the active theme's id, pushed by the renderer |
| `theme_mode` | `light`, `dark` | the relative luminance of the resolved background |

The `session_id` groups all events from a single app launch into one session (e.g., "user opened the app, ran 5 queries, exported once, closed"). A new UUID is generated each time the sidecar starts.

### The renderer pushes the two theme properties

The sidecar reads each other property in that table at the moment an event fires. It cannot read the
theme. `track()` is synchronous and the active theme id is a database row. The light/dark half is
worse: it is decided by the relative luminance of the resolved background, which only the renderer
knows.
`theme/resolver.ts` already computes exactly that to set the page's `color-scheme`, so the renderer
reports what it APPLIED rather than the sidecar deriving the same rule a second time.

`telemetry.setThemeContext` carries it, and it is a second procedure rather than a row in
`rendererEvents.ts` because it is context and not an event. It is closed at the sidecar end like
the event channel is. `theme` is a capped string and `mode` is an enum of two, so neither can
become a free-text channel.

**Both are absent until the first theme resolves**, a few hundred ms after boot. Events before that
carry no theme rather than a guess, which is the honest answer and the one a report can filter on.

### `provider`, the database engine

Connection, query, write, import, export and Generate Data events carry `provider`, the database
engine of the work: `mongodb`, `postgresql`, `clickhouse`, `sqlite` or `redis`. So does
`database_map:scanned`. Here the
word means the database engine, as `providerId` does in the code. The analytics provider in
"Provider Architecture" above is a different thing, and no event names it.

The property has one name on every event. A MongoDB event from a 1.x build has no `provider`.

Events that only MongoDB sends, such as `schema:analyzed`, `collection:dropped` or
`index:created`, carry no `provider`. Only MongoDB code sends them. A SQL tree action (Drop, Clear
All Rows, Rename) runs through the run coordinator, so it is a `query:executed` with its
`provider`.

## Events Reference

### App Lifecycle

#### `app:started`
Fired once when the sidecar process starts and all models are initialized.

| Property | Type | Description |
|---|---|---|
| `os` | string | Operating system platform |

**Tracked in:** `src/sidecar/app.ts` → `startApplication`

---

#### `app:shutdown`
Fired on the NEXT boot, for the session before it.

| Property | Type | Description |
|---|---|---|
| `clean` | boolean | Whether that session reached `gracefulShutdown` |
| `session_version` | string | The version that session RAN, not the one reporting it |
| `uptime_bucket` | string | Present only when `clean` is true |

**Tracked in:** `src/sidecar/app.ts` → `startApplication`, from the session record in `ui_state`

**It is not sent at exit.** A send from a process that is ending
races the exit: the request goes out and nothing awaits it, so the event that describes a whole
session would rarely arrive. `gracefulShutdown` writes `session_ended_at` instead, and the next
boot reports it.

**A session record left open is a CRASH.** `markSessionEnded` is the only writer, and it runs on the
graceful path. So a kill, a crash and a power cut all leave the row open, and all arrive as
`clean: false`. `uptime_bucket` is absent for those, because
subtracting from `now` would report the time the app was closed as time it was open.

---

#### `app:first_run`, `app:updated`
Fired at boot, after the launch is recorded in `ui_state`. `app:first_run` is the first boot on
this device. `app:updated` is a boot whose version differs from the version of the boot before.
A reinstall of the same version sends neither.

| Event | Property | Values |
|---|---|---|
| `app:first_run` | `os` | Operating system platform |
| `app:updated` | `from_version`, `to_version` | The version of the boot before, and this version |

**Tracked in:** `src/sidecar/app.ts` → `startApplication`

---

### Connections

#### `connection:created`
Fired when a new connection is saved successfully.

| Property | Type | Values |
|---|---|---|
| `provider` | string | `mongodb`, `postgresql`, `clickhouse`, `sqlite`, `redis` |
| `auth_method` | string | MongoDB only: `none`, `username-password`, `scram-sha-1`, `scram-sha-256`, `x509`, `ldap`, `kerberos`, `aws-iam`, `oidc` |
| `connection_type` | string | MongoDB only: `direct`, `replica-set` |
| `is_srv` | boolean | MongoDB only: the URI scheme is `mongodb+srv://` |
| `has_ssh` | boolean | Whether SSH tunnel is enabled |
| `has_ssl` | boolean | Whether TLS is enabled. A SQL profile: its TLS mode is not `disable` |
| `is_first_ever` | boolean | The first profile on this device |

**Tracked in:** `src/sidecar/providers/profile/providerProfiles.ts` → `create` (after `profileService.create` or `createSql` returns)

---

#### `connection:tested`
Fired when a connection test completes (success or failure).

| Property | Type | Description |
|---|---|---|
| `provider` | string | `mongodb`, `postgresql`, `clickhouse`, `sqlite`, `redis` |
| `success` | boolean | Whether the test passed |
| `auth_method` | string | MongoDB only: the auth method used |
| `has_ssh` | boolean | Whether SSH tunnel is enabled. MongoDB sends it on success only |
| `has_ssl` | boolean | Whether TLS is enabled. MongoDB sends it on success only |
| `server_kind` | string | Redis only, on success: `redis` or `valkey` |
| `server_major` | number | Redis only, on success: the server's major version, such as `8` |
| `error_category` | string | On failure: see `errorCategory()` |

**Tracked in:** `src/sidecar/providers/profile/providerProfilesTest.ts` → `test`; the Redis fields come from
`redisTestFields` in `src/sidecar/providers/redis/redisTrack.ts`.

---

#### `connection:opened`
Fired when a saved MongoDB connection opens a new pooled client: once per real connect, not per
reuse. A SQL engine has no such step. A PostgreSQL run takes a client of its context, and ClickHouse
answers over HTTP, so this event is MongoDB's only.

| Property | Type | Description |
|---|---|---|
| `provider` | string | `mongodb` |
| `success` | boolean | Whether the connect worked. A cancelled connect sends nothing |
| `auth_method` | string | Auth method used |
| `has_ssh` | boolean | Whether SSH tunnel is enabled |
| `duration_bucket` | string | How long the connect took |
| `error_category` | string | On failure: see `errorCategory()` |

**Tracked in:** `src/sidecar/providers/mongodb/client/connectionPool.ts` → `startAttempt`

---

#### `connection:deleted`
Fired when a connection is deleted.

| Property | Type | Values |
|---|---|---|
| `provider` | string | `mongodb`, `postgresql`, `clickhouse`, `sqlite`, `redis` |

**Tracked in:** `src/sidecar/providers/profile/providerProfiles.ts` → `delete`

---

#### `write_protection:configured`
Fired when a save turns write protection on or off. A MongoDB save that changes what the protection
covers sends it too. A save that keeps it is not counted.

| Property | Type | Values |
|---|---|---|
| `provider` | string | `mongodb`, `postgresql`, `clickhouse`, `sqlite`, `redis` |
| `enabled` | boolean | The new state |

**Tracked in:** `src/sidecar/providers/profile/providerProfiles.ts` → `update`

---

#### `atlas:linked`
Fired when Atlas credentials are saved on a connection.

| Property | Type | Values |
|---|---|---|
| `success` | boolean | `true` |
| `auth_type` | string | The Atlas auth type of the credentials |
| `has_secret_expiry` | boolean | Whether the app could read the expiry of the secret |

No project id, cluster name or key goes with it.

**Tracked in:** `src/sidecar/providers/mongodb/atlas/atlas.ts` → `saveCredentials`

---

### Queries

#### `query:executed`
Fired when a query execution completes successfully.

| Property | Type | Values |
|---|---|---|
| `provider` | string | `mongodb`, `postgresql`, `clickhouse`, `sqlite`, `redis`. `query:failed` and `query:cancelled` carry it too |
| `success` | boolean | `true` |
| `duration_bucket` | string | `<100ms`, `100ms-1s`, `1s-5s`, `5s-30s`, `>30s` |
| `doc_count_bucket` | string | `<100`, `100-1k`, `1k-10k`, `10k-100k`, `>100k`. A SQL run: the rows of its result |
| `operation` | string | MongoDB only: the first collection method the query CALLED, or `none` |
| `operation_count` | number | MongoDB only: how many distinct methods it called |
| `origin` | string | The run's sandbox: `user`, `mcp`, or `autoRun` (a tab's run on open). A SQL or Redis run: `user` or `mcp`. `query:failed` and `query:cancelled` carry it too |
| `read_commands` | number | Redis only: the read commands of the run's text, each inner command of a `MULTI` block once. `query:failed` and `query:cancelled` carry it too |
| `write_commands` | number | Redis only: the write commands, counted the same way |
| `in_block` | boolean | Redis only: the text is a `MULTI` ... `EXEC` block |

**Tracked in:** `src/sidecar/providers/mongodb/script/mongoQueryExecutor.ts` → `track`, and for the SQL engines
`sqlTrack` in `src/sidecar/providers/sql/run/sqlExecutorParts.ts`. Redis: `redisExecutor.ts` → `track`
with `redisRunBase` (`redisTrack.ts`); the counts come from the command table, and the text never
leaves. The run coordinator calls the
executor's `track` once per run. Each statement of a SQL script is a run of its own and tracks
itself; the script sends no event of its own.

**`operation` is observed, not parsed.** A substring test over the user's source counts a
commented-out call and a match inside a string literal, and it misses a call reached through a
variable, which loses data. `dbProxy` records the resolved call for the write guard already, so
bracket notation, an alias and a runtime method name all arrive as the same name. `queryShape()`
in `events.ts` maps the observation to the two properties.

`operation` is the FIRST method, because a query tab usually holds one statement. `operation_count`
is what says when that is an approximation, so an analysis can exclude the scripts where one name
does not describe the run. Method names are MongoDB's vocabulary; no collection, database or field
name travels with them.

---

#### `query:failed`
Fired when a query execution fails (error returned or exception thrown). Cancelled queries are excluded.

| Property | Type | Values |
|---|---|---|
| `provider` | string | `mongodb`, `postgresql`, `clickhouse`, `sqlite`, `redis` |
| `error_category` | string | `auth`, `timeout`, `network`, `syntax`, `permission`, `cancelled`, `other` |
| `duration_bucket` | string | `<100ms`, `100ms-1s`, `1s-5s`, `5s-30s`, `>30s` |
| `origin` | string | The run's sandbox, as on `query:executed` |
| `operation` | string | MongoDB only: the first collection method called before the failure, or `none` |
| `operation_count` | number | MongoDB only: how many distinct methods ran before it failed |

**Tracked in:** `mongoQueryExecutor.ts`, `sqlTrack` and `redisExecutor.ts`, the failure branch. A MongoDB category comes from the error message. A SQL or Redis category comes from the error code, not from the server's text.

A stopped run sends `query:cancelled` instead, with `provider`, `duration_bucket` and `origin`
(MongoDB adds `operation` and `operation_count`, and Redis adds its command counts).

A failure reports its operation too, and `none` is a real answer here: a query that threw while
connecting never reached a collection. The kernel returns its observations in every outcome, so a
throw during execution still reports what ran.

The categories of an error message are in the table under
[`errorCategory(message)`](#errorcategorymessage) below.

**Use case:** Surfaces common failure modes. If `timeout` spikes, connection defaults may need adjustment. If `syntax` is high, editor validation can be improved.

---

### Writes

A write that the user types in a query editor is a run, so it is a `query:executed` or a
`query:failed`. The events below count the writes of a result grid.

#### `mutation:applied`
Fired once per SQL grid batch that the user applies from the review, on every outcome. The name
is the activity record's `mutation` `apply`.

| Property | Type | Values |
|---|---|---|
| `provider` | string | `postgresql`, `clickhouse`, `sqlite` |
| `success` | boolean | Whether the batch committed |
| `duration_bucket` | string | `<100ms`, `100ms-1s`, `1s-5s`, `5s-30s`, `>30s` |
| `doc_count_bucket` | string | On success: the affected rows, `<100` to `>100k` |
| `error_category` | string | On failure: the category of the error code, or `cancelled` for a Stop |

**Tracked in:** `sqlMutationTrack` in `src/sidecar/providers/sql/run/sqlExecutorParts.ts`, from `track` of
`postgresqlMutationExecutor.ts`, `clickhouseMutationExecutor.ts` and `sqliteMutationExecutor.ts`. A batch of an Import into
Table or a Generate Data sends nothing: the import or the generation sends one event for the whole
run.

#### `document:edited`, `document:deleted`
Renderer-sent, from MongoDB's result viewer only. The schema in `rendererEvents.ts` takes
`mongodb` as the one value of `provider`.

| Event | Property | Values |
|---|---|---|
| `document:edited` | `provider`, `mode` | `mongodb`; `inline_saved` (saved in place) or `tab_started` (a tab of generated code opened) |
| `document:deleted` | `provider`, `count_bucket` | `mongodb`; `1`, `2-5`, `6-20`, `21-100`, `>100` |

**Tracked in:** `resultViewer.inlineEdit.ts` and `resultViewer.documentActions.ts`; the schemas are
in `src/sidecar/telemetry/rendererEvents.ts`.

---

### Export & Import

#### `export:completed`
Fired when an export of a collection, a table, a query or a loaded result finishes successfully.

| Property | Type | Values |
|---|---|---|
| `provider` | string | `mongodb`, `postgresql`, `clickhouse`, `sqlite`, `redis` |
| `format` | string | `csv`, `json`, `xlsx`; a SQL loaded result also `tsv`; Redis Export keys `jsonl` |
| `doc_count_bucket` | string | The documents or rows written: `<100`, `100-1k`, `1k-10k`, `10k-100k`, `>100k`. Export keys: the keys written |
| `duration_bucket` | string | `<100ms`, `100ms-1s`, `1s-5s`, `5s-30s`, `>30s` |
| `skipped_bucket` | string | Redis Export keys only: the keys left out, in the same buckets |

**Tracked in:**
- MongoDB: `src/sidecar/dataTransfer/export/exports.ts` → `startCollectionExport` and
  `startQueryStreamExport`; `resultExportSource.ts` → `exportLoadedRows`.
- SQL: `sqlTableExport.ts` → `startTableExport`, `sqlQueryExport.ts` → `startSqlQueryExport`,
  `sqlResultExport.ts` → `exportSqlResult`.
- Redis: `redisResultExport.ts` → `exportRedisResult`; `redisKeysExport.ts` →
  `startRedisKeysExport` with `redisKeysExportPayload` (`redisTrack.ts`).

Known limit: an Export Database sends no event.

---

#### `import:completed`
Fired when an import into a collection or a table finishes successfully.

| Property | Type | Values |
|---|---|---|
| `provider` | string | `mongodb`, `postgresql`, `clickhouse`, `sqlite`, `redis` |
| `format` | string | `json`, `csv`, `excel`; Redis Import keys `jsonl` |
| `doc_count_bucket` | string | The documents, rows or keys saved: `<100`, `100-1k`, `1k-10k`, `10k-100k`, `>100k` |
| `duration_bucket` | string | `<100ms`, `100ms-1s`, `1s-5s`, `5s-30s`, `>30s` |
| `skipped_bucket` | string | Redis Import keys only: the keys not written, in the same buckets |

**Tracked in:** `src/sidecar/dataTransfer/import/imports.ts` → `startCollectionImport`, and
`sqlTableImport.ts` → `startTableImport`. Redis: `redisKeysImport.ts` with `redisKeysImportPayload` (`redisTrack.ts`)

---

#### `import:failed`
Fired when an import does not finish, and not for a Stop. `import:completed` alone cannot show a
format that fails.

| Property | Type | Values |
|---|---|---|
| `provider` | string | `mongodb`, `postgresql`, `clickhouse`, `sqlite`, `redis` |
| `format` | string | `json`, `csv`, `excel`; Redis Import keys `jsonl` |
| `error_category` | string | See `errorCategory()`. A SQL import: the category of the stop's code. A Redis import: the error name, or `OPERATION_FAILED` |

**Tracked in:** the same functions as `import:completed`

---

#### `collection:copied`
Fired when a MongoDB collection copy finishes successfully.

| Property | Type | Values |
|---|---|---|
| `cross_connection` | boolean | The target is on another connection |
| `doc_count_bucket` | string | The documents copied: `<100` to `>100k` |
| `had_skipped` | boolean | Some documents were skipped |

**Tracked in:** `src/sidecar/dataTransfer/transferFeature.ts` → `copyCollection`

---

### Schema & Data

#### `schema:analyzed`
Fired when schema analysis completes successfully.

| Property | Type | Values |
|---|---|---|
| `sample_size_bucket` | string | `<100`, `100-500`, `500-1k`, `1k-5k`, `>5k` |

**Tracked in:** `src/sidecar/providers/mongodb/schema/schemaService.ts` → `analyzeSchema`

---

#### `database_map:scanned`
Fired when a Database Map scan starts. A second start while one runs is not counted.

| Property | Type | Values |
|---|---|---|
| `provider` | string | `mongodb`, `postgresql`, `clickhouse`, `sqlite` |
| `kind` | string | `full`, `resume`, `collection` |

No database, collection, table or field name goes with it.

**Tracked in:** `src/sidecar/databaseMap/databaseMapRouter.ts` → `startScan`

---

#### `data:generated`
Fired when test data generation completes successfully.

| Property | Type | Values |
|---|---|---|
| `provider` | string | `mongodb`, `postgresql`, `clickhouse`, `sqlite` |
| `doc_count_bucket` | string | The count asked for: `<100`, `100-1k`, `1k-10k`, `10k-100k`, `>100k` |

**Tracked in:** `src/sidecar/dataTransfer/generate/generate.ts` → `startGeneration`, and
`sqlTableGenerate.ts` → `startTableGenerate`

---

#### `index:created`, `index:dropped`
MongoDB only. Fired when an index is created or dropped.

| Event | Property | Values |
|---|---|---|
| `index:created` | `key_count` | The number of keys in the index |
| `index:created` | `direction_kinds` | The distinct key directions, sorted and joined with `,` |
| `index:created` | `is_unique`, `is_partial`, `is_sparse` | The index options |
| `index:created` | `is_named` | Whether the user typed a name. The name does not go |
| `index:dropped` | `write_protected` | Whether the drop bypassed write protection |

**Tracked in:** `src/sidecar/connections/indexProcedures.ts` → `createIndex`, `dropIndex`

---

#### `validation:configured`
MongoDB only. Fired when the validation of a collection is updated.

| Property | Type | Values |
|---|---|---|
| `level` | string | The `validationLevel` |
| `action` | string | The `validationAction` |
| `has_validator` | boolean | A rule came with the update. `false` means only the level or action changed |

**Tracked in:** `src/sidecar/connections/validationProcedures.ts` → `updateCollectionValidation`

---

### Database and collection administration

MongoDB only. These events carry no database or collection name.

| Event | Properties | Tracked in `src/sidecar/providers/mongodb/catalog/collectionAdmin.ts` → |
|---|---|---|
| `database:created` | none | `createDatabase` |
| `database:dropped` | `write_protected` | `dropDatabase` |
| `collection:created` | none | `createCollection` |
| `collection:dropped` | `write_protected` | `deleteCollection` |
| `collection:cleared` | `doc_count_bucket`, `write_protected` | `clearCollection` |

`write_protected` is `true` when the user confirmed a bypass of write protection.

---

### Settings

#### `telemetry:disabled`
Fired once when the user opts out of telemetry, before tracking is turned off. Used to count the people who stop sending events. No additional properties.

**Tracked in:** `src/sidecar/workspace/workspace.ts` → `setTelemetryEnabled`

---

#### `preference:changed`
Fired when the user changes a preference. A report reads it to find a default that most people
change.

| Property | Type | Values |
|---|---|---|
| `preference` | string | `auto_update_enabled`, `tips_enabled`, `default_result_view`, `auto_schema_analysis`, `schema_sample_size`, `date_display_format`, `remember_passwords` |
| `value` | boolean, number or string | The new value. `none` for `null` |

Each value is a boolean, a bounded number or one of the app's own enums, so it holds no text the
user typed. `preferenceChange()` in `events.ts` builds the payload.

**Tracked in:** `src/sidecar/workspace/workspace.ts`, the `ui_state` router. `remember_passwords` is
in `src/sidecar/system/system.ts`

---

### UI & Features

#### `mcp:toggled`
Fired when the MCP server is enabled or disabled.

| Property | Type | Description |
|---|---|---|
| `enabled` | boolean | New state of the MCP server |

**Tracked in:** `src/sidecar/mcp/mcp.ts` → `updateSettings`

---

#### `mcp:session_started`
Fired when an AI client connects and initializes an MCP session. No additional properties.

**Tracked in:** `src/sidecar/mcp/transport/transport.ts` → `handleMCPRequest()`

**Use case:** Measures AI tool adoption: how many users connect AI clients to Monghoul.

---

#### `mcp:tool_called`
Fired when an AI client calls an MCP tool (query, browse, etc).

| Property | Type | Description |
|---|---|---|
| `tool` | string | Tool name (e.g., `query_execute`, `sidebar_reveal`, `toast_show`) |
| `success` | boolean | Whether the TOOL succeeded — its own `isError`, not the HTTP status |

**Tracked in:** `src/sidecar/mcp/mcpToolCall.ts` → the tool wrapper (`invokeTool` → `track`)

**Use case:** Identifies which MCP tools are most used by AI clients, and failure rates per tool.

The event fires from the tool wrapper and not from the transport, because an MCP tool answers
HTTP 200 with `isError: true`. The status would report every failure as a success. Known limit:
a failure at the JSON-RPC layer (a malformed frame, a tool this session has disabled) reaches no
handler and fires nothing.

---

#### `mcp:approval_requested`
Fired when a gated tool call puts a decision in front of the user, at the moment the card is raised.
A repeat of a waiting call with no operation ID joins the same approval and sends the event again with
`coalesced`.

| Property | Type | Description |
|---|---|---|
| `tool` | string | Tool name |
| `risk` | string | `write` or `destructive` (a `read` is never gated) |
| `kind` | string | `tool` (a card in the AI Activity drawer) or `query` (a reviewable tab) |
| `coalesced` | boolean | `true` on a repeat, and absent on the first request |

**Tracked in:** `src/sidecar/mcp/approval/approvalBroker.ts` → `request()`

---

#### `mcp:approval_resolved`
Fired when an approval reaches a decision: approved or rejected, by the user or by the system.
An expiry fires `mcp:approval_expired` instead.

| Property | Type | Description |
|---|---|---|
| `tool` | string | Tool name |
| `risk` | string | `write` or `destructive` |
| `decision` | string | `approved` or `rejected` |
| `inline` | boolean | Was the AI client still holding the call (a decision inside the hold window) |
| `time_to_decision` | string | Bucketed latency from request to decision (`durationBucket`) |

**Tracked in:** `src/sidecar/mcp/approval/approvalBroker.ts` → `resolveInternal()`, and `src/sidecar/mcp/approval/approvalExecution.ts` → `claimQuery()` for the approval of a query review (`decision: 'approved'`)

**Use case:** Whether the hold window is long enough. A low `inline` rate means most decisions
arrive after the AI has given up waiting, and the poll path carries the product.

---

#### `mcp:approval_expired`
Fired when the TTL passed with no answer and the approval auto-rejected.

| Property | Type | Description |
|---|---|---|
| `tool` | string | Tool name |
| `risk` | string | `write` or `destructive` |

**Tracked in:** `src/sidecar/mcp/approval/approvalBroker.ts` → `resolveInternal()`

**Use case:** Approval fatigue. A class that expires often asks too often.

---

#### `theme:changed`
Fired when the active theme is changed.

| Property | Type | Description |
|---|---|---|
| `is_custom` | boolean | `false` when the choice is cleared. A theme the user picks sends `true`, a built-in one too. Only the theme library's Undo tells a built-in theme apart |

**Tracked in:** `src/sidecar/themes/themes.ts` → `setActive`

`theme:created` fires when the user creates a custom theme. It has no additional properties.

---

#### `tab:created`
Fired when a new tab is created.

| Property | Type | Values |
|---|---|---|
| `tab_type` | string | `query`, `markdown`, `cluster-monitor`, `user-management`, `database-map` |

**Tracked in:** `src/sidecar/query/mongodbTabsOpen.ts` → `addQuery`, `addMarkdown`, `addClusterMonitor`, `addUserManagement` and `openDatabaseMap`

A SQL tab, a Redis tab and a JSON viewer send no `tab:created`. `tab:closed` fires when any tab is
removed, with the type of that tab in `tab_type` (`mongodbTabs.ts` → `remove`).

---

#### `chart:created`, `agg_builder:opened`
`chart:created` fires when a chart config is saved, not when the user picks a chart type. It
carries `chart_type`. `agg_builder:opened` fires when a query tab switches into the aggregation
builder. It has no additional properties.

**Tracked in:** `src/sidecar/query/mongodbTabsView.ts` → `saveChartConfig` and `setEditorMode`, and
`src/sidecar/query/providerTabs/providerTabs.ts` → `updateView` for the chart of a SQL tab

---

#### `favorite:saved`
Fired when a query or markdown is saved as a favorite.

| Property | Type | Values |
|---|---|---|
| `type` | string | `query`, `markdown` |

**Tracked in:** `src/sidecar/sidebar/favoriteQueries.ts` → `add`

---

### Renderer events

The renderer sends these through `telemetry.track`. `telemetryRouter` accepts only the names in
`rendererEvents.ts` and parses each payload with the schema of that event, so an unknown property
is dropped. `document:edited` and `document:deleted` are under "Writes" above.

| Event | Properties | Sent from |
|---|---|---|
| `result:view_changed` | `view`: `tree`, `table`, `raw`, `visual`, `advanced_explain`, `chart` | `resultViewer.viewSelection.ts` |
| `explain:opened` | `success` | `queryToolbar.explain.ts` |
| `agg_builder:stage_added` | `stage`: a MongoDB stage name such as `$match` | `aggregationBuilder.stageActions.ts` |
| `cluster_monitor:opened` | none | `data/writes/tabs.ts` |
| `users:opened` | none | `data/writes/tabs.ts` |
| `panel:split` | `direction`: `horizontal`, `vertical` | `data/writes/tabs.ts` |
| `window:detached` | none | `data/writes/tabs.ts` |
| `shortcut:used` | `action`, `count_bucket`, `window_minutes` | `utils/telemetryRollup.ts` |
| `autocomplete:accepted` | `kind`, `count_bucket`, `window_minutes` | `utils/telemetryRollup.ts` |
| `palette:used` | `action`, `count_bucket`, `window_minutes` | `utils/telemetryRollup.ts` |

The last three are a rollup: one event for each distinct action in a window, not one for each
use. `action` is a command id from the app's own keybinding registry. `count_bucket` is
`countBucket()` in `utils/telemetry.ts`: `1`, `2-5`, `6-20`, `21-100`, `>100`.

---

## Bucketing Functions

Located in `src/sidecar/telemetry/events.ts`:

### `durationBucket(ms)`
| Input | Output |
|---|---|
| 0–99 | `<100ms` |
| 100–999 | `100ms-1s` |
| 1,000–4,999 | `1s-5s` |
| 5,000–29,999 | `5s-30s` |
| 30,000+ | `>30s` |

### `docCountBucket(count)`
| Input | Output |
|---|---|
| 0–99 | `<100` |
| 100–999 | `100-1k` |
| 1,000–9,999 | `1k-10k` |
| 10,000–99,999 | `10k-100k` |
| 100,000+ | `>100k` |

### `sampleSizeBucket(size)`
| Input | Output |
|---|---|
| 0–99 | `<100` |
| 100–499 | `100-500` |
| 500–999 | `500-1k` |
| 1,000–4,999 | `1k-5k` |
| 5,000+ | `>5k` |

### `errorCategory(message)`
Classifies error messages into categories by pattern matching (checked in order, and the first match wins):

| Category | Matched patterns |
|---|---|
| `permission` | "permission", "not authorized" |
| `auth` | "authentication", "auth", "unauthorized" |
| `timeout` | "timeout", "timed out" |
| `network` | "ECONNREFUSED", "ENOTFOUND", "network" |
| `syntax` | "syntax", "unexpected token", "parse" |
| `cancelled` | "cancelled", "canceled" |
| `other` | Everything else |

## Adding New Events

1. Add the event name to `TelemetryEvents` in `src/sidecar/telemetry/events.ts`. The value is
   `area:action` in lower case, with digits and `_` allowed. The key is the value in upper case with
   `_` for the colon: `QUERY_EXECUTED: 'query:executed'`. Two keys must not share a value.
   `src/sidecar/telemetry/__tests__/eventCatalogue.unit.test.ts` fails when one of these is wrong.
2. Import and call at the tracking point:
   ```typescript
   import { getTelemetry, TelemetryEvents } from '../telemetry';

   getTelemetry().track(TelemetryEvents.YOUR_EVENT, {
     some_property: 'value'
   });
   ```
3. For an event the renderer sends, add its schema to `RENDERER_EVENT_SCHEMAS` in
   `src/sidecar/telemetry/rendererEvents.ts`. `telemetryRouter.ts` rejects a name with no schema.
4. Document the event in this file

An event for work on a database that more than one engine can do names the engine as
`provider`. Do not add a second name for it, such as `engine` or `provider_id`.

## Configuration

| Env Var | Description |
|---|---|
| `MIXPANEL_TOKEN` | Mixpanel project token. Empty = telemetry disabled. |

`scripts/release/build-server.ts` bakes `MIXPANEL_TOKEN` into the sidecar at compile time. It is the only
key in `envKeys`. The release workflow sets it from a repository secret, so only the official
builds send events. A build from source with no token sends nothing. When nothing was baked, the
sidecar reads `MIXPANEL_TOKEN` from the environment at start (`app.ts`).

## File Map

| File | Purpose |
|---|---|
| `src/sidecar/telemetry/types.ts` | `TelemetryProvider` interface |
| `src/sidecar/telemetry/events.ts` | Event names + bucketing helpers |
| `src/sidecar/telemetry/rendererEvents.ts` | The events the renderer may send, each with its schema |
| `src/sidecar/telemetry/telemetryRouter.ts` | The tRPC procedures the renderer calls: `track` and `setThemeContext` |
| `src/sidecar/telemetry/telemetryService.ts` | Central service, opt-in/out, `getTelemetry()` singleton |
| `src/sidecar/telemetry/deviceFingerprint.ts` | `getDeviceFingerprint()`: the device identity |
| `src/sidecar/telemetry/providers/mixpanelProvider.ts` | Mixpanel server-side provider |
| `src/sidecar/telemetry/providers/noopProvider.ts` | Silent no-op provider |
| `src/sidecar/telemetry/index.ts` | Public exports |
