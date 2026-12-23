---
title: The SQL run, editor and result pages, a map (PostgreSQL first, shared by each SQL engine)
type: module
covers:
  - src/sidecar/query/providerTabs/providerTabs.ts @4bbf81165bdf
  - src/sidecar/query/providerTabs/providerTabsRun.ts @b18f1092a27e
  - src/renderer/features/sqlQuery/providerQuery.controller.ts @f4db2869ff7b
edges:
  - {type: related, target: providers.md}
  - {type: related, target: query-run-coordinator.md}
  - {type: uses, target: postgresql-runs-route.md}
  - {type: uses, target: postgresql-runs-editor.md}
  - {type: uses, target: postgresql-runs-completion.md}
  - {type: uses, target: postgresql-runs-hover.md}
  - {type: uses, target: postgresql-runs-results.md}
  - {type: uses, target: postgresql-runs-result-actions.md}
  - {type: uses, target: postgresql-runs-result-views.md}
last_verified: 2026-12-22
confidence: high
---

# The SQL run, editor and result

A SQL draft is the tab where the user writes SQL, runs it and reads the result. These pages carry
PostgreSQL's name, but ClickHouse and SQLite use the same tab, the same editor tools and the same
result views through their adapters. This page is the map.

The trap: the draft's code is shared, and its file names say `providerQuery` and `postgresql`. A
change for one engine in these files changes the draft of each SQL engine. Put an engine's
difference in its adapter (`sqlClientAdapters.ts` in the window, the SQL provider table in the
sidecar).

## Which page to open

| To change or understand | Open |
|---|---|
| How a Run travels: `providerTabs.execute`, the plan, the executor, an assistant's run, the tab's mark, the typed password, Run, Stop and Explain in the window, target moves | [postgresql-runs-route](postgresql-runs-route.md) |
| The date helper, Format, query parameters | [postgresql-runs-editor](postgresql-runs-editor.md) |
| SQL completion: the names, the column loader, the scope at the caret, the order of the list | [postgresql-runs-completion](postgresql-runs-completion.md) |
| Function entries, INSERT and UPDATE helpers, column values, the hover, the signature help | [postgresql-runs-hover](postgresql-runs-hover.md) |
| The result shell, the grid, sort and search, the windows of a read, Count rows | [postgresql-runs-results](postgresql-runs-results.md) |
| The result menus and copies, click to filter, export of a result or a table, Open Table | [postgresql-runs-result-actions](postgresql-runs-result-actions.md) |
| JSON cells as a tree, the plan view of an Explain, the chart | [postgresql-runs-result-views](postgresql-runs-result-views.md) |

## The pages beside these

| Subject | Page |
|---|---|
| The life of a run that each engine shares, operation IDs, kept outcomes | [query-run-coordinator](query-run-coordinator.md) |
| The session of a draft, transactions, manual commit | [postgresql-sessions](postgresql-sessions.md) |
| Permits for user queries | [postgresql-leases](postgresql-leases.md) |
| The read path and the result envelope | [postgresql-reads](postgresql-reads.md), [postgresql-result](postgresql-result.md) |
| Writes, their review and receipts | [postgresql-writes](postgresql-writes.md) |
| Scripts of several statements | [postgresql-scripts](postgresql-scripts.md) |
| Grid edits | [postgresql-edits](postgresql-edits.md) |
| The parser and the driver | [postgresql-parser](postgresql-parser.md), [postgresql-driver](postgresql-driver.md) |

From a source file, `bun run wiki:for <path>` names the page.

## Related

- [providers](providers.md): the provider layer that each engine shares
- [clickhouse](clickhouse.md) and [sqlite](sqlite.md): the other SQL engines
- [editor](editor.md): the Monaco editors
