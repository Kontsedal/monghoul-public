-- The ClickHouse demo server's seed. The image's entrypoint runs the files of this folder in
-- name order, once, as monghoul_demo, on an empty tmpfs data directory. Every value derives from
-- `number`, so each start holds the same rows. The marker (90-marker.sql) runs last, so the
-- healthcheck passes only after every file ran.
--
-- Databases: demo (a shop: users, products, orders, sessions, events) and demo_archive, then the
-- writer's demo_scratch and the empty demo_drop_me (45-writes.sql).
-- Logins: monghoul_demo / monghoul-demo (admin), demo_reader / monghoul-demo-reader (readonly = 1),
-- demo_writer / monghoul-demo-writer (writes in demo.scratch, demo_scratch and demo_drop_me only).
-- See 50-users.sql and .wiki/guides/demo-queries-clickhouse.md.

CREATE DATABASE demo COMMENT 'The Monghoul ClickHouse demo: a small shop and its events';
CREATE DATABASE demo_archive COMMENT 'A second database for the tree and the catalog';

CREATE TABLE demo.users
(
  id UInt64,
  name String,
  email String,
  country LowCardinality(String),
  created_at DateTime('UTC'),
  version UInt32
)
ENGINE = ReplacingMergeTree(version)
ORDER BY id
COMMENT 'Users, deduplicated by version';

INSERT INTO demo.users
SELECT
  number + 1,
  concat('User ', toString(number + 1)),
  concat('user', toString(number + 1), '@example.com'),
  ['DE', 'US', 'FR', 'JP', 'BR', 'IN', 'UA'][number % 7 + 1],
  toDateTime('2025-01-01 00:00:00', 'UTC') + number * 600,
  1
FROM numbers(50000);

CREATE TABLE demo.products
(
  id UInt32,
  sku String,
  name String,
  price Decimal(10, 2),
  category LowCardinality(String)
)
ENGINE = MergeTree
ORDER BY id
COMMENT 'The catalog of products';

INSERT INTO demo.products
SELECT
  number + 1,
  concat('SKU-', leftPad(toString(number + 1), 5, '0')),
  concat('Product ', toString(number + 1)),
  toDecimal64(number % 200 + 0.99, 2),
  ['books', 'games', 'tools', 'garden', 'music'][number % 5 + 1]
FROM numbers(500);

CREATE TABLE demo.orders
(
  id UInt64,
  user_id UInt64,
  product_id UInt32,
  qty UInt16,
  total Decimal(12, 2),
  status Enum8('new' = 1, 'paid' = 2, 'shipped' = 3, 'cancelled' = 4),
  created_at DateTime('UTC')
)
ENGINE = MergeTree
ORDER BY (created_at, id)
COMMENT 'One million orders';

INSERT INTO demo.orders
SELECT
  number + 1,
  number % 50000 + 1,
  number % 500 + 1,
  number % 5 + 1,
  toDecimal64((number % 1000) / 10 + 1, 2),
  ['new', 'paid', 'shipped', 'cancelled'][number % 4 + 1],
  toDateTime('2026-01-01 00:00:00', 'UTC') + number * 30
FROM numbers(1000000);

CREATE TABLE demo.sessions
(
  id UUID,
  user_id Nullable(UInt64),
  started_at DateTime('UTC'),
  pages UInt16
)
ENGINE = MergeTree
ORDER BY started_at
COMMENT 'Sessions; a tenth have no user';

INSERT INTO demo.sessions
SELECT
  toUUID(concat('00000000-0000-4000-8000-', leftPad(lower(hex(number)), 12, '0'))),
  if(number % 10 = 0, NULL, number % 50000 + 1),
  toDateTime('2026-01-01 00:00:00', 'UTC') + number * 90,
  number % 20 + 1
FROM numbers(200000);
