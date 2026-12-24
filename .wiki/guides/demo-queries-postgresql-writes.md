---
title: Demo queries for PostgreSQL: writes, grid edits and commands
type: guide
covers:
  - docker/postgresql-demo/seed.sql @aff82d0f7251
  - scripts/dev/demo-commit-drop.ts @13b4dbc0995a
edges:
  - {type: part-of, target: demo-queries.md}
  - {type: related, target: demo-queries-postgresql.md}
  - {type: related, target: ../modules/postgresql-edits.md}
last_verified: 2026-12-22
confidence: high
---

# Demo queries for PostgreSQL: writes, grid edits and commands

Read this page to check writes, click-to-filter, grid edits and commands by hand on the PostgreSQL
demo server. Each step says what the app should show. The connection fields and the seed are on
[demo-queries-postgresql](demo-queries-postgresql.md).

## Writes

Connect as `demo_writer`. A write runs in one transaction and commits
once. The result shows the command and the rows it changed, or the RETURNING rows with "rows
returned" and a badge of the rows changed. A write has no window bar, because a rerun is
another write.

```sql
-- shop: a plain write. The result is MongoDB's write card: UPDATE, Committed, Affected Rows 3.
UPDATE scratch.accounts SET balance = balance + 10 WHERE id IN (1, 2, 3);
```

```sql
-- shop: RETURNING shows the stored rows. The trigger trims the owner and stamps the time.
UPDATE scratch.accounts SET owner = '  Ada  ' WHERE id = 4 RETURNING id, owner, updated_at;
```

```sql
-- shop: row-level security. The statement names every row, but the writer changes 10 of 20.
-- A statement with no WHERE asks you to confirm it first (a destructive write).
UPDATE scratch.notes SET body = body || ' (seen)' RETURNING id, team, body;
```

```sql
-- shop: a deferred foreign key. The INSERT runs, COMMIT fails, and the result says
-- "Changes rolled back" with the server's message and "Review and run again".
INSERT INTO scratch.transfers (account_id, amount, note) VALUES (999, 5, 'no such account');
```

```sql
-- shop: TRUNCATE, DROP and a DELETE with no WHERE open MongoDB's confirm with the statement,
-- the connection, the database, the schema and the reasons. Execute Anyway runs it once.
-- As demo_writer, DROP TABLE fails on the server (must be owner), so nothing is lost.
DROP TABLE scratch.accounts;
```

While COMMIT is out, the toolbar's Stop says Committing and is off. Stop before then rolls the
write back, and the result says "Its changes were rolled back."

A read-only profile refuses every write before it runs. Edit the Writer profile, open the
Advanced tab, set Access mode to Read-only, and save. The UPDATE above now says "This connection is
read-only. Change its access mode to run a write.", and nothing reaches the server. The Write
Protection switch asks you to confirm every write on that profile instead.

`bun run demo:commit-drop` shows an unknown outcome. It starts a proxy on
`127.0.0.1:54098` in front of the demo server and runs until Ctrl+C. Add a profile on port
`54098` with TLS Disable, as `demo_writer`, and run a write. The server commits it, the reply is
lost, and the result says "Write outcome unknown" with Inspect database and Copy SQL, and no
Retry. Inspect database opens a draft with the write as comments, so you can check the rows with
a SELECT. After a restart the draft shows the same outcome from the write's receipt. `bun run
demo:up` brings back the seed's rows.

An AI assistant's write opens the review in the AI Access panel. A destructive write and any
write on a write-protected profile always ask, whatever AI Access says. The Logs modal shows a
write's command, its changed rows and its outcome under Result Metadata.

## Click to filter

Connect as `monghoul_demo`: the other two logins cannot read all of these columns. Run a read, then
right-click a cell for Filter by This Value or Exclude This Value, or a column
header for Sort Query Ascending or Descending. The condition goes into the query's own WHERE (or
ORDER BY), and the query runs again; Ctrl+Z in the editor takes it back. These show each place the
condition goes:

```sql
-- shop: a WHERE that exists becomes (old) AND new.
SELECT id, status, total FROM sales.orders WHERE total > 10 ORDER BY id LIMIT 50;
-- An aggregate column: the condition goes to HAVING.
SELECT status, count(*) AS n FROM sales.orders GROUP BY status;
-- A WITH query and a join: the main SELECT's WHERE; the CTE stays as it is.
WITH recent AS (SELECT * FROM sales.orders WHERE total > 100)
SELECT r.id, c.email FROM recent r JOIN sales.customers c ON c.id = r.customer_id;
-- A window function: the query is wrapped in SELECT * FROM (...) AS q WHERE ...
SELECT id, rank() OVER (ORDER BY total DESC) AS place FROM sales.orders;
```

## Grid edits

Connect as `demo_writer` and run a read of one table with its key. The result grid is then
editable: a double-click, F2 or Enter opens the editor over a cell, and Stage puts the change
in the draft. Nothing is written until Review changes and Apply.

```sql
-- shop: every kind of cell. `code` is the key and `seq`, `title_length` are read only (identity
-- and generated). `state` offers the enum's labels, `due` and `opened_at` open the calendar,
-- `labels` is jsonb and `attachment` is bytea as hex.
SELECT * FROM scratch.tickets ORDER BY code;
```

```sql
-- shop: JSON values to edit by node. Click a `doc` or `raw` cell to open
-- its tree, then double-click a value, or right-click a key for Edit Value, Unset Field and the
-- copies. The value opens over its node; `balance` keeps its 22 digits, and `raw` keeps its
-- spaces and key order.
SELECT * FROM scratch.profiles ORDER BY id;
```

```sql
-- shop: a composite key of quoted names; Set DEFAULT on "Head Count".
SELECT * FROM scratch."Shift Plan" ORDER BY "Region", "Day";
```

```sql
-- shop: an empty table. The result menu's Insert Row is the only change it offers.
SELECT * FROM scratch.inbox;
```

A read stays editable for 30 minutes, or until a write in the same database. A draft then turns
stale: Reload rows keeps its changes, and Copy draft and Discard are there too. A read with no draft
says it can no longer be edited and offers Run again.

Stage a few changes: edit a cell, Set NULL on `note`, Delete Row from a row's menu, and Insert Row
from the result menu. The draft strip counts them and lists each new row with Remove. Review
changes opens the review: the changes by kind, each old value struck beside its new one, and the
SQL under "SQL and parameters". Apply runs them in one transaction.

To see a conflict, stage a change on `T-1002`, then change that row from outside the app before
you apply, so the app does not see the write:

```bash
docker exec monghoul-postgres-demo psql -U monghoul_demo -d shop -c "UPDATE scratch.tickets SET note = 'changed elsewhere' WHERE code = 'T-1002'"
```

The command needs no `-it`: `-c` runs one statement and returns, also in Git Bash. Apply then
rolls the whole batch back, and the strip says "Changes rolled back. This row changed or is no longer
available. (code = "T-1002")". The draft stays, so you can copy it or discard it
and run the read again. A tab with pending changes asks "Discard Changes" or Cancel before it
closes, moves to another window, runs again or changes its database. `bun run demo:up` brings
back the seed's rows.

## Commands outside a transaction

VACUUM, the CONCURRENTLY forms and REINDEX SCHEMA cannot run in a transaction block. So Monghoul
runs each one on its own, with no BEGIN, and a time limit of 60 minutes. The result card says
"Completed", not "Committed". Connect as `demo_writer`, which may create tables in `scratch`, and
make a table of its own first:

```sql
-- shop: the writer owns this table, so every command below may change it.
CREATE TABLE scratch.vac AS SELECT g AS id, g % 7 AS grp FROM generate_series(1, 5000) g;
```

```sql
-- shop: each runs at once and says Completed.
VACUUM scratch.vac;
VACUUM ANALYZE scratch.vac;
CREATE INDEX CONCURRENTLY vac_id ON scratch.vac (id);
REINDEX INDEX CONCURRENTLY scratch.vac_id;
```

```sql
-- shop: these ask first. VACUUM FULL rewrites the table under an exclusive lock, and the DROP
-- drops the index.
VACUUM FULL scratch.vac;
DROP INDEX CONCURRENTLY scratch.vac_id;
```

```sql
-- shop: grp has duplicates, so this fails and leaves an INVALID index. The result says
-- "Write outcome unknown" and names it: "INVALID index scratch.vac_grp remains. To remove it,
-- run: DROP INDEX CONCURRENTLY IF EXISTS scratch.vac_grp;"
CREATE UNIQUE INDEX CONCURRENTLY vac_grp ON scratch.vac (grp);
```

A failed VACUUM leaves nothing behind, so its result says the change was rolled back. Stop ends a
command on the server: start `VACUUM FULL scratch.vac` while another tab holds a Manual-commit
transaction with a write to `scratch.vac`, then press Stop.

`REINDEX DATABASE shop` and `REINDEX SYSTEM shop` are refused: "REINDEX DATABASE and REINDEX
SYSTEM do not run in Monghoul. Reindex a schema, a table or an index." A `CLUSTER` with no table is
refused too: "CLUSTER with no table rewrites every clustered table of the database, so it does not
run in Monghoul. Name the table." `REINDEX SCHEMA scratch` runs outside a transaction too, but the
server refuses it to `demo_writer`, which does not own the schema.

Run all with Auto-commit runs such a command as one statement of the script. With Manual commit
and no transaction open, a script of these commands and reads runs on its own and opens no
transaction. A script that also writes, a plain ANALYZE included, opens the tab's transaction, so
it is refused before anything runs: "VACUUM cannot run inside a transaction. Run it alone, in Run
all with Auto-commit, or after you commit or roll back." An open transaction refuses the command
the same way.

An AI assistant may run a plain VACUUM or VACUUM ANALYZE only, by the AI Access rules for any
write. It runs at once when writes need no review. It asks when they do or when the profile has
Write Protection. Anything else is refused: "An AI assistant may run a plain VACUUM or VACUUM
ANALYZE only. Ask the user to run the rest."
