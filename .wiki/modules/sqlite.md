---
title: SQLite support, the map of its pages and the rules they share
type: module
covers:
  - src/sidecar/providers/sqlite/
  - src/shared/providers/sqlite/
edges:
  - {type: related, target: providers.md}
  - {type: related, target: clickhouse.md}
  - {type: uses, target: sqlite-host.md}
  - {type: uses, target: sqlite-queries.md}
  - {type: uses, target: sqlite-catalog.md}
  - {type: uses, target: sqlite-writes.md}
  - {type: uses, target: sqlite-data-tools.md}
last_verified: 2026-12-22
confidence: high
---

# SQLite support

A SQLite profile is one file on the user's disk, and the app reads and writes it through a host
process that the sidecar starts. This page is the map of the SQLite pages and holds the rules that
all of them share.

The trap: `bun:sqlite` has no interrupt. The only way to stop a statement is to kill its host
process, so no code may run SQLite in the sidecar's own process or in a worker.

## Which page to open

| To change or understand | Open |
|---|---|
| The host process, its protocol, value cells, the profile and its file, the pool, the form | [sqlite-host](sqlite-host.md) |
| The statement split and classes, refusals, the run plan, a read, Explain, scripts, the query tab | [sqlite-queries](sqlite-queries.md) |
| The locator, the catalog reads and routes, pins, the tree and its menus, the details window | [sqlite-catalog](sqlite-catalog.md) |
| A write and its outcomes, Drop, Clear All Rows, Rename, grid edits | [sqlite-writes](sqlite-writes.md) |
| Export, import, Generate Data, Schema Analysis, the Database Map, MCP access, the demo file | [sqlite-data-tools](sqlite-data-tools.md) |

From a source file, `bun run wiki:for <path>` names the page.

## Where the code is

| Directory | What it holds |
|---|---|
| `src/sidecar/providers/sqlite/` | The host process, the pool, the catalog, the plan, reads, writes and edits. |
| `src/shared/providers/sqlite/` | What both sides share: the locator, the request, the profile schema, quoting. |
| `src/renderer/features/sidebar/` | The tree's SQLite member, rows and menus (`sidebar.sqlite*.ts`). |
| `src/renderer/features/sqlQuery/` | The query tab that every SQL engine shares. |

## The rules every SQLite page shares

- **A process, and not a worker.** A Stop or a time limit kills the host process. A worker cannot
  be stopped in the middle of a statement, and a process can.
- **A killed write has the outcome `unknown`.** The file holds the write only if its commit ended
  before the kill. No code sends the write a second time.
- **Two classifiers must agree.** The plan has no connection, so it classes a statement by its
  keywords. The host reads SQLite's bytecode. A statement form that one of them reads wrong can
  pass a write as a read.
- **A value of any class in any column.** SQLite's columns have an affinity and no strict type. A
  tool binds a value as text and lets the affinity convert it, except where a page says otherwise.
- **One listing holds the whole file.** The catalog has no pages and no parent, so SQLite has its
  own catalog procedures and does not use the paged ones of the other engines.
- **One UI for every engine.** The query tab, the grid, the result views and the table dialogs are
  the shared SQL ones, reached through the adapter in `sqlClientAdapters.ts`.

## Related

- [providers](providers.md): the engine registry and the provider runtime
- [sql-table-dialogs](sql-table-dialogs.md): Create Table and the other table dialogs
- [postgresql-runs](postgresql-runs.md): the SQL run, editor and result pages that SQLite shares
- `FEATURES.md` at the root of the repository: the user-facing description
