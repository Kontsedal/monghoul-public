-- The PostgreSQL demo server's seed. The image's entrypoint runs this file one time, at the first
-- start of the container, in the database `shop` as the admin `monghoul_demo`. The data directory
-- is a tmpfs, and `bun run demo:up` recreates the container, so each `demo:up` starts from this
-- seed.
--
-- It holds two databases, schemas with every kind of object, function overloads, quoted and
-- Unicode names, equal names in two schemas, a schema with more tables than one listing page, and
-- a role with partial grants. The schema `showcase` shows what a read shows: every value
-- category, a cut value, a result over the size limit, more rows than the 10,000 cap, and a
-- function that sleeps, for Stop. PostgreSQL refuses a view with two columns of one name, so
-- `.wiki/guides/demo-queries-postgresql.md` has that as a query. `sales.reviews` gives the Database Map a
-- foreign key between two types and a column named for a table with no foreign key, beside the
-- seed's key with no index (`order_items.product_id`) and table with no primary key
-- (`archive.events`). The schema `scratch` holds rows to change: the role `demo_writer` may write
-- there only. It has a deferred foreign key, which PostgreSQL checks at COMMIT, a trigger that
-- changes the values RETURNING shows, and a table with row-level security. `scratch` also holds
-- tables to edit in the result grid: a natural key, a composite key of quoted names, an enum,
-- identity, generated and default columns, and an empty table. Every value comes from the row
-- number, so two starts give the same rows.
--
-- The credentials are for this demo only:
--   monghoul_demo / monghoul-demo                the admin, every database
--   demo_reader   / monghoul-demo-reader         partial grants in `shop`, no CONNECT on `analytics`
--   demo_writer   / monghoul-demo-writer         writes in `shop.scratch` only

CREATE ROLE demo_reader LOGIN PASSWORD 'monghoul-demo-reader';
CREATE ROLE demo_writer LOGIN PASSWORD 'monghoul-demo-writer';

-- `bun run demo:check` reads this row.
CREATE TABLE public.demo_info (key text PRIMARY KEY, value text NOT NULL);
INSERT INTO public.demo_info VALUES ('seed_version', '8');

-- `sales`: the shop's data.

CREATE SCHEMA sales;
COMMENT ON SCHEMA sales IS 'Customers, products, orders and their lines';

CREATE TYPE sales.order_status AS ENUM ('pending', 'paid', 'shipped', 'delivered', 'cancelled');
CREATE TYPE sales.address AS (street text, city text, country text);
CREATE DOMAIN sales.email AS text CHECK (VALUE ~ '^[^@ ]+@[^@ ]+$');

CREATE TABLE sales.customers (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  email sales.email NOT NULL UNIQUE,
  country text NOT NULL,
  address sales.address,
  vip boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL
);
COMMENT ON TABLE sales.customers IS 'One row per customer';

INSERT INTO sales.customers (name, email, country, address, vip, created_at)
SELECT
  (ARRAY['Ada', 'Grace', 'Linus', 'Margaret', 'Dennis', 'Barbara', 'Ken', 'Frances', 'Edsger',
         'Radia', 'Niklaus', 'Sophie'])[1 + (i * 7) % 12]
    || ' '
    || (ARRAY['Lovelace', 'Hopper', 'Torvalds', 'Hamilton', 'Ritchie', 'Liskov', 'Thompson',
              'Allen', 'Dijkstra', 'Perlman'])[1 + (i * 11) % 10],
  'customer' || i || '@example.com',
  (ARRAY['DE', 'FR', 'UA', 'US', 'JP', 'BR', 'PL', 'NL'])[1 + i % 8],
  ROW(i || ' Main Street',
      (ARRAY['Berlin', 'Lyon', 'Kyiv', 'Austin', 'Osaka', 'Recife', 'Gdańsk', 'Utrecht'])[1 + i % 8],
      (ARRAY['DE', 'FR', 'UA', 'US', 'JP', 'BR', 'PL', 'NL'])[1 + i % 8])::sales.address,
  i % 17 = 0,
  timestamptz '2026-09-30 12:00:00+00' - make_interval(days => i * 3)
FROM generate_series(1, 200) AS i;

CREATE TABLE sales.products (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sku text NOT NULL UNIQUE,
  name text NOT NULL,
  price numeric(10, 2) NOT NULL CHECK (price > 0),
  tags text[] NOT NULL DEFAULT '{}',
  attributes jsonb NOT NULL DEFAULT '{}',
  in_stock boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX products_lower_name ON sales.products (lower(name));

INSERT INTO sales.products (sku, name, price, tags, attributes, in_stock)
SELECT
  'SKU-' || lpad(i::text, 4, '0'),
  (ARRAY['Desk Lamp', 'Notebook', 'Kettle', 'Backpack', 'Headphones', 'Mug', 'Chair', 'Monitor',
         'Keyboard', 'Plant Pot'])[1 + (i - 1) % 10] || ' ' || chr(65 + (i - 1) / 10),
  round((4.5 + (i * 37) % 290 + ((i * 13) % 100) / 100.0)::numeric, 2),
  ARRAY[(ARRAY['home', 'office', 'kitchen', 'travel'])[1 + i % 4]]
    || CASE WHEN i % 3 = 0 THEN ARRAY['bestseller'] ELSE ARRAY[]::text[] END,
  -- Nested JSON for the grid's expansion: an object in an object, an array of objects,
  -- and a warranty that is JSON null on every fourth product.
  jsonb_build_object(
    'color', (ARRAY['black', 'white', 'green', 'red'])[1 + i % 4],
    'weightGrams', 100 + (i * 53) % 4000,
    'dimensions', jsonb_build_object('widthCm', 10 + i % 30, 'heightCm', 5 + (i * 7) % 40,
                                     'depthCm', 2 + (i * 3) % 20),
    'variants', (SELECT jsonb_agg(jsonb_build_object(
                          'sku', 'SKU-' || lpad(i::text, 4, '0') || '-' || (ARRAY['S', 'M', 'L'])[v],
                          'stock', (i * v * 7) % 50,
                          'onSale', (i + v) % 5 = 0))
                 FROM generate_series(1, 1 + i % 3) AS v),
    'warranty', CASE WHEN i % 4 = 0 THEN NULL
                     ELSE jsonb_build_object('years', 1 + i % 3,
                                             'regions', jsonb_build_array('EU', 'US')) END),
  i % 9 <> 0
FROM generate_series(1, 40) AS i;

CREATE TABLE sales.orders (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES sales.customers (id),
  status sales.order_status NOT NULL,
  ordered_at timestamptz NOT NULL,
  total numeric(12, 2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  shipping sales.address
);
CREATE INDEX orders_customer ON sales.orders (customer_id);
CREATE INDEX orders_ordered_at ON sales.orders (ordered_at DESC);
CREATE INDEX orders_pending ON sales.orders (ordered_at) WHERE status = 'pending';

INSERT INTO sales.orders (customer_id, status, ordered_at, shipping)
SELECT
  1 + (i * 37) % 200,
  (ARRAY['delivered', 'delivered', 'delivered', 'shipped', 'shipped', 'paid', 'paid', 'pending',
         'delivered', 'cancelled'])[1 + i % 10]::sales.order_status,
  timestamptz '2026-10-01 09:00:00+00' - make_interval(mins => i * 197),
  c.address
FROM generate_series(1, 1500) AS i
JOIN sales.customers AS c ON c.id = 1 + (i * 37) % 200;

CREATE TABLE sales.order_items (
  order_id integer NOT NULL REFERENCES sales.orders (id) ON DELETE CASCADE,
  line_no smallint NOT NULL,
  product_id integer NOT NULL REFERENCES sales.products (id),
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(10, 2) NOT NULL,
  PRIMARY KEY (order_id, line_no)
);

INSERT INTO sales.order_items (order_id, line_no, product_id, quantity, unit_price)
SELECT o.id, n, p.id, 1 + (o.id + n) % 3, p.price
FROM sales.orders AS o
CROSS JOIN LATERAL generate_series(1, 1 + o.id % 4) AS n
JOIN sales.products AS p ON p.id = 1 + (o.id * 13 + n * 7) % 40;

UPDATE sales.orders AS o
SET total = t.sum
FROM (
  SELECT order_id, sum(quantity * unit_price) AS sum FROM sales.order_items GROUP BY order_id
) AS t
WHERE t.order_id = o.id;

CREATE VIEW sales.customer_totals AS
SELECT c.id, c.name, c.country, count(o.id) AS orders, coalesce(sum(o.total), 0) AS spent
FROM sales.customers AS c
LEFT JOIN sales.orders AS o ON o.customer_id = c.id AND o.status <> 'cancelled'
GROUP BY c.id, c.name, c.country;

CREATE MATERIALIZED VIEW sales.monthly_revenue AS
SELECT date_trunc('month', ordered_at) AS month, count(*) AS orders, sum(total) AS revenue
FROM sales.orders
WHERE status <> 'cancelled'
GROUP BY 1
ORDER BY 1;

CREATE SEQUENCE sales.invoice_number START 1000 INCREMENT 1;

-- Two overloads of one name.
CREATE FUNCTION sales.order_total(order_id integer) RETURNS numeric
  LANGUAGE sql STABLE
  AS 'SELECT coalesce(sum(quantity * unit_price), 0) FROM sales.order_items WHERE order_id = $1';
CREATE FUNCTION sales.order_total(order_id integer, tax_rate numeric) RETURNS numeric
  LANGUAGE sql STABLE
  AS 'SELECT round(sales.order_total($1) * (1 + $2), 2)';
CREATE FUNCTION sales.customer_label(customer sales.customers) RETURNS text
  LANGUAGE sql IMMUTABLE
  AS 'SELECT $1.name || '' <'' || $1.email || ''>''';

CREATE PROCEDURE sales.cancel_order(order_id integer)
  LANGUAGE plpgsql
  AS $$
BEGIN
  UPDATE sales.orders SET status = 'cancelled' WHERE id = order_id AND status = 'pending';
END
$$;

-- The Database Map's lines and findings.

-- `product_id` is a bigint key into an integer one: the map's type finding. `customer_id` has no
-- foreign key: its name makes a Likely line to `sales.customers`, and a Scan finds every value.
CREATE TABLE sales.reviews (
  id integer PRIMARY KEY,
  product_id bigint NOT NULL REFERENCES sales.products (id),
  customer_id integer NOT NULL,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body text
);
CREATE INDEX reviews_product ON sales.reviews (product_id);
INSERT INTO sales.reviews
SELECT i, 1 + (i * 7) % 40, 1 + (i * 13) % 200, 1 + i % 5,
       (ARRAY['Great value', 'As described', 'Arrived late', 'Would buy again', 'Too small'])[1 + i % 5]
FROM generate_series(1, 300) AS i;

-- `archive`: the same table names as sales.

CREATE SCHEMA archive;

CREATE TABLE archive.orders (
  id integer PRIMARY KEY,
  customer_id integer NOT NULL,
  status text NOT NULL,
  ordered_at timestamptz NOT NULL,
  total numeric(12, 2) NOT NULL
);
INSERT INTO archive.orders
SELECT i, 1 + (i * 37) % 200, 'delivered',
       timestamptz '2024-12-31 18:00:00+00' - make_interval(hours => i * 9),
       round((10 + (i * 71) % 400)::numeric, 2)
FROM generate_series(1, 300) AS i;

-- A partitioned table with two partitions.
CREATE TABLE archive.events (
  id bigint NOT NULL,
  at timestamptz NOT NULL,
  kind text NOT NULL,
  payload jsonb
) PARTITION BY RANGE (at);
CREATE TABLE archive.events_2025 PARTITION OF archive.events
  FOR VALUES FROM ('2025-01-01') TO ('2026-01-01');
CREATE TABLE archive.events_2026 PARTITION OF archive.events
  FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
INSERT INTO archive.events
SELECT i, timestamptz '2025-01-01 00:00:00+00' + make_interval(hours => i * 7),
       (ARRAY['login', 'checkout', 'refund', 'search'])[1 + i % 4],
       -- A payload of each kind's own shape, with the ids of the customer, order and products.
       CASE i % 4
         WHEN 0 THEN jsonb_build_object(
           'customerId', 1 + (i * 37) % 200,
           'success', i % 11 <> 0,
           'client', jsonb_build_object('os', (ARRAY['windows', 'macos', 'linux'])[1 + i % 3],
                                        'version', '2.' || i % 5))
         WHEN 1 THEN jsonb_build_object(
           'orderId', 1 + i % 1500,
           'customerId', 1 + (i * 37) % 200,
           'items', jsonb_build_array(
             jsonb_build_object('productId', 1 + i % 40, 'quantity', 1 + i % 3),
             jsonb_build_object('productId', 1 + (i * 7) % 40, 'quantity', 1)),
           'coupon', CASE WHEN i % 5 = 0 THEN to_jsonb('AUTUMN10'::text) ELSE 'null'::jsonb END)
         WHEN 2 THEN jsonb_build_object(
           'orderId', 1 + i % 1500,
           'reason', (ARRAY['damaged', 'late', 'wrong size'])[1 + i % 3],
           'amount', round((5 + (i * 13) % 200)::numeric, 2))
         ELSE jsonb_build_object(
           'query', (ARRAY['lamp', 'desk chair', 'kettle', 'mug'])[1 + i % 4],
           'filters', jsonb_build_object('inStock', true, 'priceMax', 50 + i % 200,
                                         'tags', jsonb_build_array('home', 'office')),
           'results', i % 60)
       END
FROM generate_series(1, 2000) AS i;

-- "Reporting": quoted, mixed-case and Unicode names.

CREATE SCHEMA "Reporting";
CREATE TABLE "Reporting"."Monthly Sales" (
  "Month" date PRIMARY KEY,
  "Région" text NOT NULL,
  "Revenue €" numeric(12, 2) NOT NULL
);
INSERT INTO "Reporting"."Monthly Sales"
SELECT date '2026-01-01' + make_interval(months => i - 1),
       (ARRAY['Europe', 'Asia', 'Americas'])[1 + i % 3],
       round((1000 + i * 137.5)::numeric, 2)
FROM generate_series(1, 9) AS i;
-- Two tables whose names differ only in case.
CREATE TABLE "Reporting".orders (id integer PRIMARY KEY, note text);
CREATE TABLE "Reporting"."Orders" (id integer PRIMARY KEY, note text);
INSERT INTO "Reporting".orders VALUES (1, 'lower case'), (2, 'lower case');
INSERT INTO "Reporting"."Orders" VALUES (1, 'Mixed Case');
CREATE TABLE "Reporting"."Ünïcode ✓ таблиця" (id integer PRIMARY KEY, "назва" text);
INSERT INTO "Reporting"."Ünïcode ✓ таблиця" VALUES (1, 'перший'), (2, 'другий');
CREATE VIEW "Reporting"."Top Customers" AS
SELECT name, spent FROM sales.customer_totals ORDER BY spent DESC LIMIT 10;

-- `showcase`: what a read shows.

CREATE SCHEMA showcase;
COMMENT ON SCHEMA showcase IS 'Values, caps and slow functions for the result grid';

-- One column of each value category the grid draws apart, and NULL, empty text and the text
-- 'NULL' in the text column. Big integers and decimals keep every digit.
CREATE TABLE showcase.value_types (
  id integer PRIMARY KEY,
  flag boolean,
  small smallint,
  whole bigint,
  exact numeric,
  approx double precision,
  day date,
  clock time,
  stamp timestamp,
  stamp_tz timestamptz,
  span interval,
  doc jsonb,
  tags text[],
  raw bytea,
  uid uuid,
  label text
);
INSERT INTO showcase.value_types VALUES
  (1, true, 32767, 9007199254740993, 12345678901234567890.123456789, 0.1,
   '2026-10-22', '13:45:30', '2026-10-22 13:45:30.123456', '2026-10-22 13:45:30+02',
   '1 year 2 mons 3 days 04:05:06', '{"a": 1, "b": [true, null], "c": {"d": "e"}}',
   ARRAY['red', 'green', NULL], '\x00ff10', '7f6c8a0e-3d0c-4d36-9c55-5a8b1f0d2e41', 'plain text'),
  (2, false, -32768, -9223372036854775808, -0.000000000000000000001, 'NaN',
   '0001-01-01', '00:00:00', '1970-01-01 00:00:00', '1970-01-01 00:00:00+00',
   '-90 minutes', '[]', ARRAY[]::text[], '\x', '00000000-0000-0000-0000-000000000000', ''),
  (3, NULL, NULL, NULL, NULL, 'Infinity', 'infinity', '24:00:00', '-infinity', 'infinity',
   '0', 'null', ARRAY['a,b', 'quote "q"'], NULL, NULL, 'NULL'),
  (4, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);

-- JSON values that expand in the grid as a MongoDB nested object or array does. `doc` is jsonb;
-- `raw` is json, which keeps the exact text: its key order, its spaces and a repeated key.
CREATE TABLE showcase.documents (
  id integer PRIMARY KEY,
  label text NOT NULL,
  doc jsonb,
  raw json
);
INSERT INTO showcase.documents VALUES
  (1, 'objects in objects',
   '{"customer": {"id": 12, "name": "Ada", "address": {"city": "Lviv", "geo": {"lat": 49.84, "lng": 24.03}}}}',
   '{"z": 1, "a": {"y": 2, "b": 3}}'),
  (2, 'array of objects',
   '{"orderId": 7, "items": [{"productId": 3, "quantity": 2, "price": 19.90}, {"productId": 11, "quantity": 1, "price": 249.00}]}',
   '[{"productId": 3}, {"productId": 11}]'),
  (3, 'mixed types',
   '{"text": "plain", "whole": 42, "big": 9007199254740993, "decimal": 0.10, "flag": true, "none": null, "list": [1, "two", false, null, {"three": 3}, [4]], "emptyObject": {}, "emptyArray": []}',
   '{"key": "first", "key": "second"}'),
  (5, 'top-level array', '[1, [2, [3, [4]]]]', '[]'),
  (6, 'a scalar', '"only a string"', '42'),
  (7, 'NULL', NULL, NULL);
INSERT INTO showcase.documents
SELECT 4, 'long array',
       jsonb_build_object('sensor', 'sensor-07', 'readings', jsonb_agg(
         jsonb_build_object('at', 1760000000 + i * 60, 'value', round((i % 97) / 10.0, 1)))),
       NULL
FROM generate_series(1, 250) AS i;
-- A JSON value over the 1 MiB value limit comes back cut, and a cut value does not expand.
INSERT INTO showcase.documents
SELECT 8, 'over 1 MiB', jsonb_build_object('items', jsonb_agg(jsonb_build_object('n', i, 'label', 'item ' || i))), NULL
FROM generate_series(1, 40000) AS i;

-- A value over the 1 MiB value limit comes back cut, with its first characters.
CREATE TABLE showcase.long_values (id integer PRIMARY KEY, body text NOT NULL);
INSERT INTO showcase.long_values
SELECT i, 'row ' || i || ': ' || repeat('lorem ipsum ', CASE WHEN i = 1 THEN 100000 ELSE 10 END)
FROM generate_series(1, 3) AS i;

-- Twelve values of 900 KB: a SELECT of all of them is over the 8 MiB result limit.
CREATE TABLE showcase.heavy_rows (id integer PRIMARY KEY, body text NOT NULL);
INSERT INTO showcase.heavy_rows
SELECT i, repeat(chr(64 + i), 900000) FROM generate_series(1, 12) AS i;

-- More rows than the 10,000 cap, so a read shows the cap and Load more.
CREATE TABLE showcase.readings (
  id integer PRIMARY KEY,
  sensor text NOT NULL,
  measured_at timestamptz NOT NULL,
  value numeric(8, 3) NOT NULL
);
INSERT INTO showcase.readings
SELECT i,
       'sensor-' || lpad(((i * 7) % 25 + 1)::text, 2, '0'),
       timestamptz '2026-10-01 00:00:00+00' + make_interval(mins => i),
       round((((i * 37) % 2000) - 1000) / 10.0, 3)
FROM generate_series(1, 12000) AS i;

-- Sleeps for the seconds given, then answers them: a read to Stop.
CREATE FUNCTION showcase.slow(seconds integer) RETURNS integer
  LANGUAGE sql AS 'SELECT $1 FROM pg_sleep($1)';

-- `many_tables`: more tables than one listing page (500).

CREATE SCHEMA many_tables;
DO $$
BEGIN
  FOR i IN 0..519 LOOP
    EXECUTE format('CREATE TABLE many_tables.%I (id integer PRIMARY KEY)', 't_' || lpad(i::text, 3, '0'));
  END LOOP;
END
$$;

-- `analytics`: the second database.

CREATE DATABASE analytics;
-- The reader may not connect to it, so its tree row says why.
REVOKE CONNECT ON DATABASE analytics FROM PUBLIC;

-- A foreign table in `shop` that reads `analytics` through postgres_fdw. The extension's
-- functions go to their own schema, so `public` holds only the demo's table.
CREATE SCHEMA extensions;
CREATE EXTENSION postgres_fdw SCHEMA extensions;
CREATE SERVER analytics_server FOREIGN DATA WRAPPER postgres_fdw OPTIONS (dbname 'analytics');
CREATE USER MAPPING FOR monghoul_demo SERVER analytics_server OPTIONS (user 'monghoul_demo');
CREATE FOREIGN TABLE sales.page_views_remote (
  id bigint,
  path text,
  visited_at timestamptz
) SERVER analytics_server OPTIONS (schema_name 'public', table_name 'page_views');

-- `scratch`: rows to change.

CREATE SCHEMA scratch;
COMMENT ON SCHEMA scratch IS 'Rows to change: demo_writer may write here';

CREATE TABLE scratch.accounts (
  id integer PRIMARY KEY,
  owner text NOT NULL,
  balance numeric(12, 2) NOT NULL CHECK (balance >= 0),
  updated_at timestamptz NOT NULL DEFAULT timestamptz '2026-10-01 00:00:00+00'
);
INSERT INTO scratch.accounts (id, owner, balance)
SELECT i, 'owner ' || i, (i * 37 % 1000)::numeric + 0.50
FROM generate_series(1, 40) AS i;

-- The trigger comes after the seed rows, so they keep their fixed time. It trims the owner and
-- stamps the time, so RETURNING shows other values than the statement sent.
CREATE FUNCTION scratch.touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.owner := btrim(NEW.owner);
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER accounts_touch BEFORE INSERT OR UPDATE ON scratch.accounts
  FOR EACH ROW EXECUTE FUNCTION scratch.touch();

-- A deferred foreign key: an INSERT of a transfer to an account that is not there fails at
-- COMMIT, so the write rolls back after its statement ran.
CREATE TABLE scratch.transfers (
  id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  account_id integer NOT NULL REFERENCES scratch.accounts (id) DEFERRABLE INITIALLY DEFERRED,
  amount numeric(12, 2) NOT NULL,
  note text
);
INSERT INTO scratch.transfers (account_id, amount, note)
SELECT 1 + i % 40, (i * 13 % 200)::numeric, 'transfer ' || i
FROM generate_series(1, 60) AS i;

-- Row-level security: demo_writer sees and changes the team `writers` only, 10 of the 20 rows.
-- The admin owns the table, so it sees every row.
CREATE TABLE scratch.notes (
  id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  team text NOT NULL,
  body text NOT NULL
);
INSERT INTO scratch.notes (team, body)
SELECT (ARRAY['writers', 'readers'])[1 + i % 2], 'note ' || i
FROM generate_series(1, 20) AS i;
ALTER TABLE scratch.notes ENABLE ROW LEVEL SECURITY;
CREATE POLICY writers_only ON scratch.notes TO demo_writer
  USING (team = 'writers') WITH CHECK (team = 'writers');

-- `scratch`: tables to edit in the result grid.
-- `SELECT * FROM scratch.tickets` is editable as demo_writer: a natural key, an enum with a
-- default, an identity and a generated column the grid keeps read only, a date, a timestamptz,
-- jsonb, bytea and NULLs. "Shift Plan" has a composite key of quoted names; scratch.inbox is
-- empty, so Insert Row is the only change it offers. `.wiki/guides/demo-queries-postgresql-writes.md` says how to
-- force a conflict.

CREATE TYPE scratch.ticket_state AS ENUM ('open', 'in_progress', 'blocked', 'done');

CREATE TABLE scratch.tickets (
  code text PRIMARY KEY,
  title text NOT NULL,
  state scratch.ticket_state NOT NULL DEFAULT 'open',
  priority integer NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),
  seq integer GENERATED ALWAYS AS IDENTITY,
  title_length integer GENERATED ALWAYS AS (length(title)) STORED,
  due date,
  opened_at timestamptz NOT NULL DEFAULT timestamptz '2026-10-01 09:00:00+00',
  labels jsonb,
  attachment bytea,
  note text
);
INSERT INTO scratch.tickets (code, title, state, priority, due, opened_at, labels, attachment, note)
SELECT 'T-' || (1000 + i),
       (ARRAY['Update the winter price list',
              'Refund for order 18422 is missing',
              'Checkout times out on the payment step',
              'Supplier invoice has the wrong VAT',
              'Stock count for the Leipzig warehouse',
              'Shipping label prints off the page',
              'Customer cannot reset the password',
              'Translate the returns page to German',
              'Discount code BACKTOWORK10 expired early',
              'Duplicate order emails on Mondays',
              'Add DHL Express to the delivery options',
              'Slow search on the product list',
              'Export the October sales for finance',
              'Wrong currency on UK invoices',
              'Gift wrap option is not saved',
              'Low-stock alert fires twice',
              'Move the newsletter signup to the footer',
              'Courier missed the Friday pickup',
              'Review the reseller contract terms',
              'Broken image on the keyboard page',
              'Tax report rounds to the cent',
              'Plan the Black Friday stock',
              'Answer the supplier about pallets',
              'Archive the 2024 support tickets'])[i],
       (ARRAY['open', 'in_progress', 'blocked', 'done'])[1 + i % 4]::scratch.ticket_state,
       1 + i % 5,
       CASE WHEN i % 3 = 0 THEN NULL ELSE date '2026-11-01' + i END,
       timestamptz '2026-10-01 09:00:00+00' + make_interval(hours => i * 5),
       CASE WHEN i % 4 = 0 THEN NULL
            ELSE jsonb_build_object('team', (ARRAY['web', 'ops', 'shop'])[1 + i % 3], 'votes', i % 7)
       END,
       CASE WHEN i % 5 = 0 THEN decode(lpad(to_hex(i * 4099), 8, '0'), 'hex') END,
       CASE WHEN i % 2 = 0 THEN (ARRAY['Customer called twice',
              'Waiting for the courier',
              'Needs a refund approval',
              'Seen on mobile only',
              'Finance asked for it by Friday',
              'Blocked by the payment provider'])[1 + (i / 2) % 6] END
FROM generate_series(1, 24) AS i;

-- JSON values to edit by node: a key's value opens in the edit bar. `doc` is jsonb with
-- nested objects, an array of objects, a number of 22 digits, a key with a dot and a key that is an
-- integer; `raw` is json, which keeps its own spaces and key order. Seed version 7.
CREATE TABLE scratch.profiles (
  id integer PRIMARY KEY,
  doc jsonb,
  raw json
);
INSERT INTO scratch.profiles VALUES
  (1, '{"name": "Ada", "address": {"city": "Lviv", "zip": "79000"}, "orders": [{"sku": "A-1", "qty": 2}, {"sku": "B-7", "qty": 1}], "balance": 12345678901234567890.50, "a.b": true, "2": "two"}',
   '{ "z": 1,  "a": [1, 2.50, null] }'),
  (2, '{"name": "Linus", "tags": ["admin", "ops"], "limits": {"daily": 100, "monthly": null}}',
   '{"note": "keep   my spaces"}'),
  (3, NULL, '[]');

CREATE TABLE scratch."Shift Plan" (
  "Region" text,
  "Day" date,
  "Lead" text NOT NULL,
  "Head Count" integer NOT NULL DEFAULT 1,
  PRIMARY KEY ("Region", "Day")
);
INSERT INTO scratch."Shift Plan" ("Region", "Day", "Lead", "Head Count")
SELECT (ARRAY['eu-West', 'eu-East', 'ÜS'])[1 + i % 3], date '2026-11-02' + i / 3,
       'lead ' || i, 1 + i % 4
FROM generate_series(0, 11) AS i;

CREATE TABLE scratch.inbox (
  id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  subject text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  read boolean NOT NULL DEFAULT false
);

-- `demo_writer`'s grants: it writes in scratch and reads the products.
-- It does not own the scratch tables, so its DROP TABLE of one fails on the server; it may make
-- and drop its own tables there.

GRANT USAGE, CREATE ON SCHEMA scratch TO demo_writer;
GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA scratch TO demo_writer;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA scratch TO demo_writer;
GRANT USAGE ON SCHEMA sales TO demo_writer;
GRANT SELECT ON sales.products TO demo_writer;

-- `demo_reader`'s partial grants in shop.

GRANT USAGE ON SCHEMA sales, "Reporting", many_tables, showcase TO demo_reader;
GRANT SELECT ON sales.products, sales.orders, sales.customer_totals, sales.reviews TO demo_reader;
-- Three columns of customers only: not the email or the address.
GRANT SELECT (id, name, country) ON sales.customers TO demo_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA "Reporting", many_tables, showcase TO demo_reader;
GRANT USAGE ON SEQUENCE sales.invoice_number TO demo_reader;
REVOKE EXECUTE ON FUNCTION sales.order_total(integer, numeric) FROM PUBLIC;
-- No grant on archive, sales.order_items, sales.monthly_revenue or sales.page_views_remote.

ANALYZE;

\connect analytics

CREATE TABLE public.page_views (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  path text NOT NULL,
  visited_at timestamptz NOT NULL,
  country text NOT NULL,
  duration_ms integer NOT NULL
);
CREATE INDEX page_views_visited_at ON public.page_views (visited_at);
INSERT INTO public.page_views (path, visited_at, country, duration_ms)
SELECT (ARRAY['/', '/products', '/cart', '/checkout', '/blog', '/about'])[1 + (i * 7) % 6],
       timestamptz '2026-10-01 00:00:00+00' - make_interval(mins => i * 11),
       (ARRAY['DE', 'FR', 'UA', 'US', 'JP', 'BR', 'PL', 'NL'])[1 + (i * 3) % 8],
       200 + (i * 97) % 9000
FROM generate_series(1, 5000) AS i;

CREATE VIEW public.daily_visits AS
SELECT date_trunc('day', visited_at)::date AS day, count(*) AS visits
FROM public.page_views
GROUP BY 1;

ANALYZE;
