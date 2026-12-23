---
title: PostgreSQL plan text does not name the table for sure (no Schema, a varchar cast)
type: pitfall
covers:
  - src/shared/providers/plan/planStatement.ts @b60ba23e7297
  - src/shared/providers/plan/planFilterColumns.postgresql.ts @5e096a638dc1
  - src/shared/providers/plan/planFindings.postgresql.ts @ffc5c75f1a95
edges:
  - {type: related, target: ../modules/sql-plan-model.md}
  - {type: related, target: sqlite-plan-lines-name-the-alias-only.md}
  - {type: tested-by, target: ../../src/shared/providers/plan/__tests__/planFindings.postgresql.client.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/plan/__tests__/planFilterColumns.postgresql.client.test.ts}
last_verified: 2026-12-22
confidence: high
---

# PostgreSQL plan text does not name the table for sure

The Explain view of a PostgreSQL query can suggest a `CREATE INDEX` statement to copy. A statement
built from the plan's JSON alone can name the wrong table or fit the wrong column type. Read this
page before you change how such a statement is made.

## 1. Without VERBOSE a plan has no Schema

- The `Schema` key of a node comes with VERBOSE only. A plan without it names a relation by its
  bare name.
- A statement built from that name runs against the first table of that name on the search path.
  Another schema can hold a table of that name, so the statement can target the wrong table.
- `postgresqlRelationSchema` gives a schema in this order: the plan's, then the schema the
  statement gives the relation, then none when the statement names it bare too. With no
  confirmation the finding gives no statement.
- Checked in: `planStatement.ts` and `sqlRelation` in `planFindings.postgresql.ts`.

## 2. A varchar column prints as a cast

- PostgreSQL prints a condition on a varchar column as `((status)::text = 'open'::text)`.
- A real cast of an integer column prints the same text: `((id)::text = '42'::text)`. The plan
  does not say the column type.
- A B-tree index on the column serves the first and not the second. So the term is marked in
  `FilterColumns.cast`. The index statement then has a note, from `castNote`, on the column type it
  holds for.
- Checked in: `planFilterColumns.postgresql.ts`.

## Related

- [sql-plan-model](../modules/sql-plan-model.md): the rules and the statements to copy
