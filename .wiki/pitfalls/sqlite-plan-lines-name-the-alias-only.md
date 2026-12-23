---
title: SQLite 3.53 prints only the alias in a plan line
type: pitfall
covers:
  - src/sidecar/providers/sqlite/run/sqliteTableStats.ts @e5431c833986
  - src/shared/providers/plan/planFindings.sqlite.ts @a4a0c84e8afa
  - src/renderer/results/views/explainView/planModel/explainView.sqlite.ts @24d28e0cd571
edges:
  - {type: related, target: ../modules/sqlite-queries.md}
  - {type: related, target: ../modules/sql-plan-model.md}
  - {type: tested-by, target: ../../tests/integration/providers/sqlite/sqliteExplainStats.integration.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/plan/__tests__/planFindings.sqlite.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# SQLite 3.53 prints only the alias in a plan line

The Explain view of a SQLite query can suggest a `CREATE INDEX` statement to copy, and it needs the
table's name for that. When a query gives a table an alias, the `EXPLAIN QUERY PLAN` line of SQLite
3.53 names the alias alone: `SCAN o` for `FROM orders o`. It does not print `SCAN orders AS o`. The
line gives no way to tell a table from an alias.

`sqliteNamedOf` in `planFindings.sqlite.ts` handles the line of 3.53 and the line of an older
version with `AS`, and the comment of `sqliteTableStats.ts` states both.

The trap: a rule that reads a name from the line as a table can write a statement for a table
that is not the one the query reads. `CREATE INDEX ON o (...)` fails, or worse, it names a real
table that has the same name as the alias.

## What the code does

- The sidecar asks the file which names of the plan are tables of `main`, and reads their
  `sqlite_stat1` rows. An alias that is no table gets no facts.
- The window knows the statement, so `sqliteNamesOf` maps each word of the statement to its table. A word that
  the statement uses both as an alias and as a table's name maps to `null`: no statement names it.
- A statement to copy (`CREATE INDEX`) is written only for a table that the line names with `AS`
  or that the statement names. The file's table list alone confirms nothing, because it cannot
  tell a table from an alias of the same word. It is not written for an alias.
- A step whose name is a co-routine or a materialized subquery is no table.

## Without the statement

With no statement text and no `AS`, a finding names the plan's word and gives no statement
(`sqliteNamedOf` and `planStatement.ts`).

## Related

- [sqlite-queries](../modules/sqlite-queries.md): the Explain section
- [sql-plan-model](../modules/sql-plan-model.md): the rules
