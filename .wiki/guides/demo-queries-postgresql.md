---
title: Demo queries for PostgreSQL: the server, the seed, reads and the map
type: guide
covers:
  - docker/docker-compose.demo.yml @20588b7afd2d
  - docker/postgresql-demo/seed.sql @aff82d0f7251
  - scripts/lib/demoSeeds/postgresqlDemo.ts @13aac60bb53d
edges:
  - {type: part-of, target: demo-queries.md}
  - {type: related, target: demo-queries-postgresql-writes.md}
last_verified: 2026-12-22
confidence: high
---

# Demo queries for PostgreSQL: the server, the seed, reads and the map

The repository has a demo PostgreSQL server with seeded data, for checking the app by hand and for
demo videos. Read this page to connect to it, and to see what it holds and what each read should show.

## PostgreSQL demo server

`bun run demo:up` also starts a PostgreSQL 18.6 server, `postgres-demo`, on `127.0.0.1:54099`. The
container runs `docker/postgresql-demo/seed.sql` at its first start, and its data is a tmpfs.
`demo:up` recreates the container each time, so each `demo:up` starts from the seed; a second
`docker compose up` alone keeps the old rows. `bun run demo:check` checks it with the MongoDB demo.
Add it in Monghoul with Database type PostgreSQL:

| Field | Admin | Reader | Writer |
|---|---|---|---|
| Host | `127.0.0.1` | `127.0.0.1` | `127.0.0.1` |
| Port | `54099` | `54099` | `54099` |
| Database | `shop` | `shop` | `shop` |
| Username | `monghoul_demo` | `demo_reader` | `demo_writer` |
| Password | `monghoul-demo` | `monghoul-demo-reader` | `monghoul-demo-writer` |
| TLS mode (Security tab) | Disable | Disable | Disable |

Or paste a URL: `postgresql://monghoul_demo:monghoul-demo@127.0.0.1:54099/shop`.

The tree shows a schema's tables and views as one list. To see the sequences, functions, procedures
and types under `Other objects`, turn on `Show all object types` in the connection's "What the Tree
Shows". What the seed holds:

- `shop.sales`: 200 `customers`, 40 `products`, 1500 `orders`, 3750 `order_items`, the view
  `customer_totals`, the materialized view `monthly_revenue`, the foreign table `page_views_remote`,
  which reads `analytics`. It also holds the sequence `invoice_number`, two overloads of
  `order_total`, `customer_label`, the procedure `cancel_order`, an enum, a composite type and a
  domain.
- `shop.archive`: an `orders` table with the name of the one in `sales`, and the partitioned
  table `events` with two partitions.
- `shop."Reporting"`: quoted, mixed-case and Unicode names (`"Monthly Sales"`, `orders` and
  `"Orders"`, `"Ünïcode ✓ таблиця"`).
- `shop.many_tables`: 520 tables, more than one listing page, so the schema's list shows Load more.
- `shop.showcase` holds these:
  - `value_types`: one column of each value category, with NULL, empty text and the text `NULL`.
  - `long_values`: one value over the 1 MiB value limit.
  - `heavy_rows`: twelve values of 900 KB, over the 8 MiB result limit together.
  - `readings`: 12,000 rows, over the largest window of 10,000.
  - `documents`: JSON that expands in the grid. It has objects in objects, an array of objects,
    mixed types, 250 readings, a `json` value with a repeated key and one over 1 MiB.
  - The function `slow(seconds)`, which sleeps.

  `sales.products.attributes` and `archive.events.payload` hold nested JSON too, with the ids of
  customers, orders and products.
- `analytics.public`: `page_views` (5000) and the view `daily_visits`. `analytics` has one schema
  the tree shows, so its database row shows these two directly, with no schema row.
- `shop.sales.reviews`: 300 reviews. Its `product_id` is a `bigint` foreign key
  into the `integer` `products.id`, and its `customer_id` has no foreign key.
- `shop.scratch`: rows to change. `accounts` (40) has a trigger that trims
  `owner` and stamps `updated_at`, so RETURNING shows other values than the statement sent.
  `transfers` (60) has a deferred foreign key to `accounts`, which PostgreSQL checks at COMMIT.
  `notes` (20) has row-level security: `demo_writer` sees and changes the 10 rows of the team
  `writers`. TRUNCATE is not checked row by row, so a TRUNCATE of `notes` empties all 20 rows,
  after the destructive confirm.

`demo_reader` has partial grants. It has no CONNECT on `analytics` and no USAGE on `archive`. It
can read every table of `showcase`. It
can read three columns of `customers`, and not `order_items` or `monthly_revenue`, and it cannot
execute `order_total(integer, numeric)`. As the reader, the sidebar leaves out what the role cannot
use: no `analytics` database, no `archive` schema, no `order_items` table. Its `customers` Browse
selects the three readable columns. A refusal shows when a saved pin or draft names such an
object.

`demo_writer` may write in `scratch` only: SELECT, INSERT, UPDATE, DELETE and TRUNCATE on its
tables, and CREATE in the schema. It can read `sales.products`. It does not own the `scratch`
tables, so its DROP TABLE of one fails on the server.

Browse opens a draft with the relation's SELECT and runs it once. Run (Ctrl+Enter) runs the statement at the caret,
or the selected text; Explain shows the plan; Stop ends a read on the server. For writes, see
[demo-queries-postgresql-writes](demo-queries-postgresql-writes.md). These drafts are ready to paste:

```sql
-- shop: revenue by country, cancelled orders left out
SELECT c.country, count(*) AS orders, sum(o.total) AS revenue
FROM sales.orders AS o
JOIN sales.customers AS c ON c.id = o.customer_id
WHERE o.status <> 'cancelled'
GROUP BY c.country
ORDER BY revenue DESC;
```

```sql
-- shop: the two overloads of one function
SELECT sales.order_total(1) AS net, sales.order_total(1, 0.2) AS gross;
```

```sql
-- shop: quoted and Unicode names
SELECT "Month", "Région", "Revenue €" FROM "Reporting"."Monthly Sales" ORDER BY "Month";
```

### What a read shows

```sql
-- shop: every value category. Big integers and decimals keep every digit; NULL, empty text and
-- the text 'NULL' look different. Right-click a cell and pick Inspect Value for its exact value.
SELECT * FROM showcase.value_types ORDER BY id;
```

```sql
-- shop: JSON expands as a MongoDB nested value does. Click a `doc` cell, or press Enter or Space
-- on it, to open it under its row; hover for a preview. `big` keeps every digit. The repeated key
-- (row 3, `raw`) and the cut value (row 8) do not expand, and their titles say why.
SELECT * FROM showcase.documents ORDER BY id;
```

```sql
-- shop: nested JSON of each kind of event, with the ids it names
SELECT kind, payload FROM archive.events ORDER BY id LIMIT 20;
```

```sql
-- shop: a value over 1 MiB comes back cut, with the `cut` badge and its first characters
SELECT * FROM showcase.long_values ORDER BY id;
```

```sql
-- shop: twelve values of 900 KB are over the 8 MiB result limit: the `size limit` badge
SELECT * FROM showcase.heavy_rows ORDER BY id;
```

```sql
-- shop: a read stops at the cap (1,000 rows by default). The window bar says `Rows 1 to 1,000, more
-- available`, with Previous rows, Next rows, Count rows and Rows per fetch (1,000, 5,000 or 10,000).
SELECT * FROM showcase.readings ORDER BY id;
```

```sql
-- shop: two columns named `id`: the headers say `id #1` and `id #2`, and both stay
SELECT o.id, c.id, c.name, o.status
FROM sales.orders AS o
JOIN sales.customers AS c ON c.id = o.customer_id
ORDER BY o.id
LIMIT 50;
```

```sql
-- shop: a read that sleeps for 30 seconds. Press Stop: the result says `Query cancelled`.
SELECT showcase.slow(30);
```

```sql
-- shop: as the Reader or the Writer, the server refuses this write
UPDATE sales.orders SET status = 'paid' WHERE id = 1;
```

In the result grid, as on a MongoDB tab, click a header to sort the loaded rows. Drag it to move the
column, double-click its right edge to fit it, and right-click it to pin it. Ctrl+F opens the find
bar. Rows that do not match are dimmed, and Enter goes to the next match, also on the next page.
Click a row number to select the row (Shift and Ctrl or Cmd add). Copy in the selection bar copies
the rows as TSV. Right-click a cell, a header or a row number for its menu, or press Shift+F10 on a
focused cell or header. A right-click on the grid's empty area opens the result's own menu, with
Refresh Results and Copy Result as JSON. The empty area is below the rows, the header's empty part
and the corner cell. The header has no `⋯` button.

### The Database Map and lookups

Right-click the `shop` database in the sidebar and pick Database Map, or press Ctrl+K on a SQL
draft and type "map". The map reads the catalog and draws the tables by schema, and each declared
foreign key as a line (`orders` to `customers`, `order_items` to `orders` and to `products`). It
draws a dashed Likely line from `reviews.customer_id` to `customers` and from
`archive.orders.customer_id` to `sales.customers`, which have no foreign key. Findings lists the
keys with no index (`order_items.product_id` and `scratch.transfers.account_id`). It also lists the
table with no primary key (`archive.events`) and the key between two types (`reviews.product_id`).
Each has the SQL that fixes it in a draft that runs nothing. Scan checks the Likely lines against their values: `reviews.customer_id`
becomes Verified.

```sql
-- shop: a foreign key column links to the row it names. Hover a row, click the arrow in a
-- customer_id cell: the peek shows the customer. Ctrl+click opens it in a draft; the peek's
-- Find references opens the orders of that customer.
SELECT id, customer_id, status, total FROM sales.orders ORDER BY id LIMIT 50;
```

```sql
-- shop: after a Scan verifies it, reviews.customer_id links too; right-click a cell for
-- Show Referenced Row, or Confirm Reference before the Scan.
SELECT * FROM sales.reviews ORDER BY id LIMIT 50;
```
