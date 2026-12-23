-- The writer's databases: every ClickHouse write the app makes, to try by hand.
-- demo_writer changes demo.scratch, demo_scratch and demo_drop_me (or demo_renamed) only
-- (50-users.sql). The steps are in .wiki/guides/demo-queries-clickhouse.md ("ClickHouse writes" and
-- "ClickHouse grid edits").

CREATE DATABASE demo_scratch COMMENT 'The writer''s tables: grid edits, tree actions and imports';
CREATE DATABASE demo_drop_me COMMENT 'An empty database the writer may drop';

-- A table with a key: every row is editable except the key and the partition column.
CREATE TABLE demo_scratch.orders
(
  id UInt64,
  customer String,
  status LowCardinality(String),
  amount Decimal(10, 2),
  placed_at DateTime('UTC'),
  note Nullable(String)
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(placed_at)
ORDER BY id
COMMENT 'Edit a row, delete a row, insert a row';
INSERT INTO demo_scratch.orders
SELECT
  number + 1,
  concat('Customer ', toString(number % 7 + 1)),
  ['new', 'paid', 'shipped', 'returned'][number % 4 + 1],
  toDecimal64((number * 37) % 500 + 9.99, 2),
  toDateTime('2026-01-05 09:00:00', 'UTC') + toIntervalHour(number * 50),
  if(number % 5 = 0, NULL, concat('Order note ', toString(number + 1)))
FROM numbers(20);

-- Rows that share a key: the grid cannot name one of them, so they are read only.
CREATE TABLE demo_scratch.visits (user_id UInt32, page String, seen_at DateTime('UTC'))
ENGINE = MergeTree
ORDER BY user_id
COMMENT 'Users 1 and 2 have two rows each: those rows are read only';
INSERT INTO demo_scratch.visits VALUES
  (1, '/home', '2026-03-01 10:00:00'), (1, '/cart', '2026-03-01 10:05:00'),
  (2, '/home', '2026-03-02 11:00:00'), (2, '/help', '2026-03-02 11:30:00'),
  (3, '/home', '2026-03-03 12:00:00'), (4, '/pricing', '2026-03-04 13:00:00');

-- A Replacing table: its version column is the engine's, so the grid does not edit it.
CREATE TABLE demo_scratch.profiles (id UInt32, name String, city String, version UInt32)
ENGINE = ReplacingMergeTree(version)
ORDER BY id
COMMENT 'ReplacingMergeTree(version): version is not editable';
INSERT INTO demo_scratch.profiles VALUES
  (1, 'Ada', 'London', 1), (2, 'Linus', 'Helsinki', 1), (3, 'Grace', 'New York', 1);

-- A table with a projection: the server refuses a lightweight DELETE on it, with its text.
CREATE TABLE demo_scratch.sales
(
  id UInt64,
  region LowCardinality(String),
  amount UInt32,
  PROJECTION by_region (SELECT region, sum(amount) GROUP BY region)
)
ENGINE = MergeTree
ORDER BY id
COMMENT 'A projection: Delete Row is refused by the server';
INSERT INTO demo_scratch.sales
SELECT number + 1, ['north', 'south', 'east', 'west'][number % 4 + 1], (number * 13) % 400 + 10
FROM numbers(12);

-- An empty table for Import into Table.
CREATE TABLE demo_scratch.import_target
(
  id UInt64,
  name String,
  score Float64,
  joined Date,
  city LowCardinality(String),
  comment Nullable(String)
)
ENGINE = MergeTree
ORDER BY id
COMMENT 'Empty: import a CSV or a JSON file into it';

-- A table above the writer's max_table_size_to_drop (1 MB, 50-users.sql): Drop and Clear All Rows
-- are refused with the server's reason. Random text does not compress, so it holds about 5 MB.
CREATE TABLE demo_scratch.big_log (id UInt64, line String)
ENGINE = MergeTree
ORDER BY id
COMMENT 'Above the writer''s drop limit: Drop and Clear All Rows are refused';
INSERT INTO demo_scratch.big_log SELECT number + 1, randomPrintableASCII(40) FROM numbers(120000);

-- A view to rename and drop.
CREATE VIEW demo_scratch.open_orders
COMMENT 'A view over orders: rename it or drop it'
AS SELECT id, customer, amount FROM demo_scratch.orders WHERE status IN ('new', 'paid');
