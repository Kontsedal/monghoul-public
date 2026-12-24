---
title: ClickHouse support, the map of its pages and the rules they share
type: module
covers:
  - src/sidecar/providers/clickhouse/
  - src/shared/providers/clickhouse/clickhouseLimits.ts @e7208d1fa37b
  - src/sidecar/providers/clickhouse/run/clickhouseSqlAdapter.ts @d5eb6c6a3667
  - src/sidecar/providers/providerRegistry.ts @1cb24240ea43
  - src/renderer/workspace/providers/sql/sqlClientAdapters.ts @0ba9d82e8611
edges:
  - {type: related, target: providers.md}
  - {type: related, target: postgresql-leases.md}
  - {type: related, target: redis.md}
  - {type: uses, target: clickhouse-transport.md}
  - {type: uses, target: clickhouse-statements.md}
  - {type: uses, target: clickhouse-reads.md}
  - {type: uses, target: clickhouse-writes.md}
  - {type: uses, target: clickhouse-catalog.md}
  - {type: uses, target: clickhouse-edits.md}
last_verified: 2026-12-22
confidence: high
---

# ClickHouse support

ClickHouse is a SQL engine with no session and no transaction. The app talks to its HTTP
interface with its own small client, and a ClickHouse draft runs through the same routes and
views as a PostgreSQL draft. This page is the map of the ClickHouse pages and holds the rules that
all of them share.

The trap: a ClickHouse write has no rollback, and the server does not stop a write when its HTTP
request ends. Code that aborts a sent write without a `KILL QUERY` lets the server write on.

## Which page to open

| To change or understand | Open |
|---|---|
| The HTTP request, the row reader, errors, the permits, the probe, the tunnel, Test Connection | [clickhouse-transport](clickhouse-transport.md) |
| The tokenizer, the statement split, the classifier, the refusals, SETTINGS, query parameters, the editor's analysis | [clickhouse-statements](clickhouse-statements.md) |
| A read's run, its settings, Stop and the KILL, the values, the notices, Explain, the reads of a table export | [clickhouse-reads](clickhouse-reads.md) |
| A write's run, its outcome, the mutation wait, the write card | [clickhouse-writes](clickhouse-writes.md) |
| The tree's catalog, the details, pins, the Database Map, the draft's database list | [clickhouse-catalog](clickhouse-catalog.md) |
| An edit of a result in the grid | [clickhouse-edits](clickhouse-edits.md) |
| The Cluster Monitor of a ClickHouse server | [monitoring-clickhouse](monitoring-clickhouse.md) |
| An export, an import or Generate Data of a table | [dataTransfer-sql-export](dataTransfer-sql-export.md), [dataTransfer-sql-import](dataTransfer-sql-import.md), [dataTransfer-sql-generate](dataTransfer-sql-generate.md) |

From a source file, `bun run wiki:for <path>` names the page.

## Where the code is

| Directory or file | What it holds |
|---|---|
| `src/sidecar/providers/clickhouse/` | The sidecar's ClickHouse code: transport, contexts, catalog, statements, reads, writes, edits, table transfers, monitor. |
| `src/shared/providers/clickhouse/` | What both sides share: limits, config, locators, the plan reader, the review reasons, the SETTINGS policy. |
| `src/sidecar/providers/clickhouse/run/clickhouseSqlAdapter.ts` | ClickHouse's entry in the SQL provider table: the run, the analysis, Browse, the tree actions. |
| `src/sidecar/providers/clickhouse/catalog/`, `clickhouseConfigSchema.ts`, `clickhouseProfilesRepository.ts` | The catalog cache, the pins and the locator schema, the profile config schema and repository. |
| `src/renderer/workspace/providers/sql/sqlClientAdapters.ts` | The client's parts of each SQL engine: the plan's shape, the catalog, the grid edit rules. The plan reader is in `sqlPlanReaders.ts`, which loads with the first plan. |

## The rules every ClickHouse page shares

- **Our own client.** The app has no ClickHouse driver. The official package changes the bytes
  and the numbers that the server sends, so the app reads the HTTP answer itself.
- **One statement is one request.** ClickHouse has no session. A `SET`, a `USE` and a temporary
  table do not run, because the next request does not see them.
- **Four requests a profile.** At most `CH_PROFILE_REQUESTS` (4) requests of one profile are in
  flight. A fifth waits in a queue, first in first out. The Cluster Monitor's lease is outside the
  queue.
- **The server keeps reads read-only.** Each read sends `readonly = 2` when the user may set
  settings. A user whose own `readonly` is 1 sends no setting, and the server's `readonly = 1`
  holds. The classifier is a guide, and the server is the last word on a read.
- **Values stay as the server wrote them.** A number stays its text, so a 64-bit integer or a
  decimal loses no digit. Bytes that are not UTF-8 stay bytes.
- **A Stop sends a KILL.** A Stop after the send sends `KILL QUERY WHERE query_id = {id} ASYNC` on
  its own request. Each run's operation ID is its `query_id`.
- **No write is sent a second time.** A write whose answer was lost has the outcome `unknown`,
  and the user checks the data.
- **One UI for every engine.** A ClickHouse draft uses PostgreSQL's draft through the client
  adapter, and a plan uses the plan table of the Explain view, which the three SQL engines share
  ([sql-plan-model](sql-plan-model.md)). Do not build a ClickHouse copy of a shared view.

## Limits and defaults

The values are in `src/shared/providers/clickhouse/clickhouseLimits.ts`. The result cap and the
byte bounds are those of every SQL engine (`src/shared/providers/sql/sqlLimits.ts`).

| Constant | Value |
|---|---|
| `CH_PORT` | 8123 plain, 8443 with TLS |
| `CH_CONNECT_TIMEOUT_MS` | 1 s to 120 s, default 10 s |
| `CH_QUERY_TIMEOUT_MS` | 1 s to 600 s, default 30 s, sent as `max_execution_time` |
| `CH_CLIENT_DEADLINE_EXTRA_MS` | 2 s past the query time limit |
| `CH_PROFILE_REQUESTS` | 4 |
| `CH_CATALOG_PAGE` | 200 a page, 500 at most |
| `CH_SYSTEM_DATABASES` | `system`, `INFORMATION_SCHEMA`, `information_schema` |

## Features

`CLICKHOUSE_PROVIDER` in `src/sidecar/providers/providerRegistry.ts` registers `catalog`,
`databaseMap`, `transfer`, `schema` and `monitoring`. The Database Map has Likely lines and Scan
only, because ClickHouse has no foreign keys.

## Tests and fixtures

- The ClickHouse test servers are Docker containers of two versions, 26.3 and 26.8:
  `bun run test:clickhouse:up` and `test:clickhouse:down`. `tests/helpers/servers/clickhouseFixture.ts`
  holds their ports and users.
- The fixture's `monghoul_readonly` user has `readonly = 1`. It proves the paths of a user who may
  set no setting.
- `tests/helpers/servers/clickhouseFakeServer.ts` is a fake HTTP server for the unit tests.
- The draft's scenes are `Tab Views/Clickhouse Draft*` and `Tab Views/Clickhouse Write*` in
  `src/renderer/stories/tabViews.stories.tsx`, on `.storybook/fixtures/workspacesClickhouse.ts`.

## Related

- [providers](providers.md): the engine registry and the provider runtime
- [postgresql-leases](postgresql-leases.md): PostgreSQL's contexts, which ClickHouse's follow
- [postgresql-runs](postgresql-runs.md): the SQL draft that ClickHouse shares
- [redis](redis.md): the other engine with no driver
- [monitoring](monitoring.md): the Cluster Monitor of every engine
