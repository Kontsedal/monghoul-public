---
title: Demo queries for ClickHouse
type: guide
covers:
  - docker/docker-compose.demo.yml @20588b7afd2d
  - scripts/lib/demoSeeds/clickhouseDemo.ts @f1fc6a3ec1f1
  - scripts/dev/demo-commit-drop.ts @13b4dbc0995a
edges:
  - {type: part-of, target: demo-queries.md}
last_verified: 2026-12-22
confidence: high
---

# Demo queries for ClickHouse

The repository has a demo ClickHouse server with seeded data, for checking the app by hand and for
demo videos. Read this page to connect to it, and to see what it holds and what each query should show.
`bun run demo:up` starts it with the other demo servers. It is a ClickHouse 26.8 server,
`clickhouse-demo`, on `127.0.0.1:58099` over HTTP. The container runs the files of
`docker/clickhouse-demo/initdb/` at its first start, in name order, and its data is a tmpfs.
`demo:up` recreates the container each time, so each `demo:up` starts from the seed. The seed
inserts 4.4 million rows in about 20 seconds, and the first start also pulls the image (about 400
MB). The server then uses about 200 MB of memory and 43 MB of data. `bun run demo:check` checks it
with the other demo servers. Add it in Monghoul with Database type ClickHouse:

| Field | Admin | Reader | Writer |
|---|---|---|---|
| Host | `127.0.0.1` | `127.0.0.1` | `127.0.0.1` |
| Port | `58099` | `58099` | `58099` |
| Database | `demo` | `demo` | `demo` |
| Username | `monghoul_demo` | `demo_reader` | `demo_writer` |
| Password | `monghoul-demo` | `monghoul-demo-reader` | `monghoul-demo-writer` |
| TLS (Security tab) | Disable | Disable | Disable |

The reader has `readonly = 1` in its settings. It may send no setting. So a Stop ends its read in
the app, but the server runs the read to its own end, and its map Scan reads no values. The writer
reads both seed databases and changes `demo.scratch`, `demo_scratch` and `demo_drop_me` only. See
"ClickHouse writes" below.

What the seed holds:

- `demo.users`: 50,000, ReplacingMergeTree. `demo.products`: 500. `demo.orders`: 1,000,000,
  with an Enum8 `status`. `demo.sessions`: 200,000, and a tenth have a NULL `user_id`.
- `demo.events` (3,000,000; partitioned by month, sorted by time and user; a `Map` column).
- `demo.daily_counts` (976) and the materialized view `daily_counts_mv`, which writes it. The view
  `big_buyers`. The dictionary `user_names`, users by id.
- `demo.value_types`: every value type the app shows, in three rows (ordinary values, the edges,
  the NULLs and empty containers).
- `demo.unsorted_log` has no sorting key, and `demo.indexed_events` has a skip index on its key
  column: the Database Map's findings.
- `demo.log_rows` uses Log and `demo.memory_rows` uses Memory. Also `demo.scratch`, the writer's
  table, `demo.demo_info`, the seed version, and `demo_archive.notes`.
- The writer's `demo_scratch` and the empty `demo_drop_me` (seed version 2, below).

## Reads

```sql
SELECT kind, count() FROM demo.events GROUP BY kind ORDER BY kind
```

Four rows of 750000 each (buy, click, signup, view).

```sql
SELECT u.country, count() AS orders, sum(o.total) AS revenue
FROM demo.orders AS o JOIN demo.users AS u ON o.user_id = u.id
GROUP BY u.country ORDER BY orders DESC
```

Seven rows: six countries with 142860 orders each and `UA` with 142840. The header shows what
the server read.

```sql
SELECT * FROM demo.events LIMIT 200000
```

More rows than the connection's result cap: the result says it stopped at the cap.

```sql
SELECT count() FROM numbers(100000000000)
```

A long read: press Stop. As the admin, the server ends it; as `demo_reader`, the app ends the run
and the server reads on until its own end.

```sql
SELECT dictGet('demo.user_names', 'name', toUInt64(7))
```

`User 7`.

```sql
SELECT * FROM demo.daily_counts ORDER BY day, kind LIMIT 10
```

The materialized view's target: `2026-01-01` has 3085 or 3086 events of each kind.

```sql
SELECT * FROM demo.value_types
```

Three rows, one column of each type, with the widest integers, NaN and the infinities, a String
whose bytes are not UTF-8, JSON, Dynamic and Variant values.

## The Database Map and lookups

Open the map from the `demo` database's menu. ClickHouse has no foreign keys, so every line comes
from a column's name, and none is Verified: confirm a line to make it a link. The map shows five
Likely lines: `events.user_id`, `orders.user_id`, `sessions.user_id` and `indexed_events.user_id`
to `users.id`, and `orders.product_id` to `products.id`. Scan checks their values. The findings are
`unsorted_log`, with no sorting key, and `indexed_events`, with a skip index `idx_user` on the key
column.
After a confirm, `SELECT * FROM demo.orders LIMIT 100` links each `user_id` cell to its user.

## The reader's refusals

As `demo_reader`, the app refuses `INSERT INTO demo.scratch VALUES (3, 'x', 3)` before any
request. The message is "The server user of this connection is read-only (its readonly setting), so
it cannot write." The app also refuses `SELECT 1 SETTINGS max_threads = 1`, because Monghoul runs no
SETTINGS clause.

## ClickHouse writes

Connect as `demo_writer` (the Writer column of the table above). The writer changes `demo.scratch` and the two
databases of `45-writes.sql` (seed version 2):

- `demo_scratch.orders` (20 rows): a key `id` and a partition by month of `placed_at`.
- `demo_scratch.visits` (6 rows): users 1 and 2 have two rows each, with the same key.
- `demo_scratch.profiles` (3 rows): a ReplacingMergeTree with the version column `version`.
- `demo_scratch.sales` (12 rows): a projection `by_region`.
- `demo_scratch.import_target`: empty, for Import into Table.
- `demo_scratch.big_log` (120,000 rows, about 5 MB): above the writer's `max_table_size_to_drop`
  of 1 MB, which its login sets.
- `demo_scratch.open_orders`: a view over `orders`.
- `demo_drop_me`: an empty database. The writer may drop it, make it again, and rename it to
  `demo_renamed` and back.

ClickHouse has no transactions. A write that fails after it starts can have saved part of its
rows, so its result says "Write outcome unknown" and never "rolled back". A write that the server
refuses before it starts is rolled back with the server's text.

```sql
-- An INSERT shows the rows it wrote, and sends the operation's deduplication token.
INSERT INTO demo_scratch.orders (id, customer, status, amount, placed_at)
VALUES (101, 'Customer 8', 'new', 12.50, '2026-05-01 10:00:00');
```

```sql
-- A mutation opens the confirm first. It waits for its end, so the change is there at once.
ALTER TABLE demo_scratch.orders UPDATE status = 'shipped' WHERE id = 3;
```

```sql
-- A lightweight DELETE commits and says "1 statement run": the server does not count the rows.
DELETE FROM demo_scratch.orders WHERE id = 101;
```

```sql
-- The server refuses a lightweight DELETE on a table with a projection, with its text (code 344).
-- Nothing ran, so the result says the change was rolled back.
DELETE FROM demo_scratch.sales WHERE id = 1;
```

```sql
-- The server refuses an UPDATE of a partition column (code 420).
ALTER TABLE demo_scratch.orders UPDATE placed_at = now() WHERE id = 2;
```

```sql
-- The DDL the classifier allows runs, and the tree shows the change with no refresh.
ALTER TABLE demo_scratch.visits ADD COLUMN referrer String DEFAULT '';
```

The tree's menu runs the same writes, each through MongoDB's confirm:

- **Drop** of `demo_scratch.open_orders` or of a table, and **Clear All Rows** of
  `demo_scratch.orders`, run once the confirm is accepted.
- **Drop** and **Clear All Rows** of `demo_scratch.big_log` fail with the server's reason: "Size
  (5.31 MB) is greater than max_[table/partition]_size_to_drop (1.00 MB)". The table keeps its
  rows. Monghoul offers no way past the limit.
- **Drop** of the database `demo_scratch` is refused before any request: "Only an empty database
  can be dropped. demo_scratch holds 7 tables, views or dictionaries."
- **Drop** of `demo_drop_me` drops it. The tree has no Create Database for ClickHouse: run
  `CREATE DATABASE demo_drop_me` in a query tab to make it again.
- **Rename** of `demo_drop_me` to `demo_renamed`, and back. Rename of `demo` is refused, because it
  is the connection's own database.
- **Rename** of a table or of `open_orders` keeps it in `demo_scratch`.
- **Create Table** on `demo_scratch` opens the Create Table dialog. A view has no such row: write
  its `CREATE VIEW` in a query tab. For a materialized view, make its `TO` table first.
- **Import into Table** on `demo_scratch.import_target` reads a CSV or a JSON file. Insert adds
  the rows, and "Clear table, then insert" empties the table first. Upsert is off: "ClickHouse has
  no upsert. Import into a ReplacingMergeTree table with Insert to replace rows by key."

`bun run demo:commit-drop -- --clickhouse` shows an unknown outcome. It starts a proxy on
`127.0.0.1:58098` in front of the ClickHouse demo and runs until Ctrl+C. Add a ClickHouse profile on
port `58098`, as `demo_writer`, and run the INSERT above with another `id`. The server writes the
row. The proxy closes the connection before the answer, and the result says "Write outcome
unknown" with the text "ClickHouse has no transactions, so part of this write may be saved. Check
the data before you run it again." A read through the proxy works as usual. A grid apply, a tree
action and an import through it end the same way.

## ClickHouse grid edits

As `demo_writer`, run a read of one MergeTree table with its sorting key. The grid is then
editable as for PostgreSQL: edit a cell, Set NULL, Delete Row and Insert Row, then Review changes
and Apply.

```sql
-- Every column but the key `id` and the partition column `placed_at` is editable. The key says
-- "A primary key value cannot be changed here.", and the partition column says "A partition key
-- value cannot be changed here."
SELECT * FROM demo_scratch.orders ORDER BY id;
```

```sql
-- The four rows of users 1 and 2 are read only: "Another row has the same key, so this row
-- cannot be found again." The rows of users 3 and 4 are editable.
SELECT * FROM demo_scratch.visits ORDER BY user_id;
```

```sql
-- `version` is the engine's column: "The table engine reads this column (a version, a sign or a
-- sum), so it cannot be changed here." Edit `city` instead.
SELECT * FROM demo_scratch.profiles ORDER BY id;
```

```sql
-- Delete Row on this table fails at Apply with the server's projection text.
SELECT * FROM demo_scratch.sales ORDER BY id;
```

ClickHouse cannot lock rows, and a batch is not atomic: each change runs as its own statement,
and a read after the batch gives each change its status. When some changes did not apply, the
result says "Some changes may not be applied. ClickHouse has no transactions, so each stage
commits on its own. See the status of each change."

To see a conflict, stage a change on `orders` row 5, then change that row from outside the app
before you apply:

```bash
docker exec monghoul-clickhouse-demo clickhouse-client --user monghoul_demo --password monghoul-demo -q "ALTER TABLE demo_scratch.orders UPDATE note = 'changed elsewhere' WHERE id = 5 SETTINGS mutations_sync = 2"
```

Apply then stops with a row conflict and writes nothing, and the draft stays. `bun run demo:down
&& bun run demo:up` brings back the seed's rows.
