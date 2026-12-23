-- The SQLite demo file: the PostgreSQL demo's shop in SQLite's dialect, and
-- the objects that show what SQLite has of its own. `bun run demo:sqlite` writes it to
-- demo-data/shop.sqlite; open it with New connection, SQLite, Open file.
--
-- Values are made from the row number, so every run writes the same file.

PRAGMA foreign_keys = ON;

CREATE TABLE demo_info (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
INSERT INTO demo_info VALUES ('seed_version', '1'), ('made_for', 'Monghoul SQLite demo');

-- ── The shop ─────────────────────────────────────────────────────────────────

-- `id` is the rowid: SQLite gives a new row its number.
CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE CHECK (email LIKE '%_@_%'),
  country TEXT NOT NULL,
  address JSON,
  vip BOOLEAN NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL
);

WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200)
INSERT INTO customers (name, email, country, address, vip, created_at)
SELECT
  json_extract('["Ada","Grace","Linus","Margaret","Dennis","Barbara","Ken","Frances","Edsger","Radia","Niklaus","Sophie"]', '$[' || ((i * 7) % 12) || ']')
    || ' ' ||
  json_extract('["Lovelace","Hopper","Torvalds","Hamilton","Ritchie","Liskov","Thompson","Allen","Dijkstra","Perlman"]', '$[' || ((i * 11) % 10) || ']'),
  'customer' || i || '@example.com',
  json_extract('["DE","FR","UA","US","JP","BR","PL","NL"]', '$[' || (i % 8) || ']'),
  json_object(
    'street', i || ' Main Street',
    'city', json_extract('["Berlin","Lyon","Kyiv","Austin","Osaka","Recife","Gdańsk","Utrecht"]', '$[' || (i % 8) || ']'),
    'country', json_extract('["DE","FR","UA","US","JP","BR","PL","NL"]', '$[' || (i % 8) || ']')),
  i % 17 = 0,
  datetime('2026-09-30 12:00:00', '-' || (i * 3) || ' days')
FROM n;

-- A STRICT table: each value must be of its column's type.
CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  price REAL NOT NULL CHECK (price > 0),
  tags TEXT NOT NULL DEFAULT '[]',
  attributes TEXT NOT NULL DEFAULT '{}',
  in_stock INTEGER NOT NULL DEFAULT 1,
  thumbnail BLOB
) STRICT;
CREATE UNIQUE INDEX products_lower_name ON products (lower(name));

WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 40)
INSERT INTO products (sku, name, price, tags, attributes, in_stock, thumbnail)
SELECT
  'SKU-' || substr('0000' || i, -4),
  json_extract('["Desk Lamp","Notebook","Kettle","Backpack","Headphones","Mug","Chair","Monitor","Keyboard","Plant Pot"]', '$[' || ((i - 1) % 10) || ']')
    || ' ' || char(65 + (i - 1) / 10),
  round(4.5 + (i * 37) % 290 + ((i * 13) % 100) / 100.0, 2),
  CASE WHEN i % 3 = 0
    THEN json_array(json_extract('["home","office","kitchen","travel"]', '$[' || (i % 4) || ']'), 'bestseller')
    ELSE json_array(json_extract('["home","office","kitchen","travel"]', '$[' || (i % 4) || ']')) END,
  json_object(
    'color', json_extract('["black","white","green","red"]', '$[' || (i % 4) || ']'),
    'weightGrams', 100 + (i * 53) % 4000,
    'dimensions', json_object('widthCm', 10 + i % 30, 'heightCm', 5 + (i * 7) % 40, 'depthCm', 2 + (i * 3) % 20),
    'warranty', CASE WHEN i % 4 = 0 THEN json('null') ELSE json_object('years', 1 + i % 3, 'regions', json_array('EU', 'US')) END),
  i % 9 <> 0,
  -- A PNG signature and the product number, as bytes.
  CASE WHEN i % 5 = 0 THEN NULL ELSE unhex('89504e470d0a1a0a' || printf('%02x', i)) END
FROM n;

CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers (id),
  status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'shipped', 'delivered', 'cancelled')),
  ordered_at DATETIME NOT NULL,
  total NUMERIC NOT NULL DEFAULT 0 CHECK (total >= 0),
  shipping JSON
);
CREATE INDEX orders_ordered_at ON orders (ordered_at DESC);
CREATE INDEX orders_pending ON orders (ordered_at) WHERE status = 'pending';

WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1500)
INSERT INTO orders (customer_id, status, ordered_at, shipping)
SELECT
  1 + (i * 37) % 200,
  json_extract('["delivered","delivered","delivered","shipped","shipped","paid","paid","pending","delivered","cancelled"]', '$[' || (i % 10) || ']'),
  datetime('2026-10-01 09:00:00', '-' || (i * 197) || ' minutes'),
  (SELECT address FROM customers WHERE id = 1 + (i * 37) % 200)
FROM n;

-- A compound primary key, and a foreign key that cascades.
CREATE TABLE order_items (
  order_id INTEGER NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  product_id INTEGER NOT NULL REFERENCES products,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price REAL NOT NULL,
  PRIMARY KEY (order_id, line_no)
) WITHOUT ROWID;

WITH RECURSIVE line(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM line WHERE n < 4)
INSERT INTO order_items (order_id, line_no, product_id, quantity, unit_price)
SELECT o.id, line.n, p.id, 1 + (o.id + line.n) % 3, p.price
FROM orders AS o
JOIN line ON line.n <= 1 + o.id % 4
JOIN products AS p ON p.id = 1 + (o.id * 13 + line.n * 7) % 40;

UPDATE orders
SET total = (SELECT round(sum(quantity * unit_price), 2) FROM order_items WHERE order_id = orders.id);

-- A trigger keeps an order's total when a line changes.
CREATE TRIGGER order_items_total AFTER INSERT ON order_items
BEGIN
  UPDATE orders
  SET total = (SELECT round(sum(quantity * unit_price), 2) FROM order_items WHERE order_id = NEW.order_id)
  WHERE id = NEW.order_id;
END;

CREATE VIEW customer_totals AS
SELECT c.id, c.name, c.country, count(o.id) AS orders, coalesce(sum(o.total), 0) AS spent
FROM customers AS c
LEFT JOIN orders AS o ON o.customer_id = c.id AND o.status <> 'cancelled'
GROUP BY c.id, c.name, c.country;

CREATE VIEW monthly_revenue AS
SELECT strftime('%Y-%m', ordered_at) AS month, count(*) AS orders, round(sum(total), 2) AS revenue
FROM orders
WHERE status <> 'cancelled'
GROUP BY 1
ORDER BY 1;

-- ── The Database Map's lines and findings ────────────────────────────────────

-- `customer_id` has no foreign key: its name makes a Likely line to `customers`, and a Scan finds
-- every value. `product_id` has a key and an index; `orders.customer_id` has a key and no index,
-- which the map's finding names.
CREATE TABLE reviews (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products (id),
  customer_id INTEGER NOT NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body TEXT
);
CREATE INDEX reviews_product ON reviews (product_id);
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300)
INSERT INTO reviews
SELECT i, 1 + (i * 7) % 40, 1 + (i * 13) % 200, 1 + i % 5,
  json_extract('["Great value","As described","Arrived late","Would buy again","Too small"]', '$[' || (i % 5) || ']')
FROM n;

-- ── What SQLite stores in any column ─────────────────────────────────────────

-- A column with no type keeps each value's class: the grid shows each value as stored.
CREATE TABLE value_types (
  id INTEGER PRIMARY KEY,
  anything,
  big INTEGER,
  ratio REAL,
  flag BOOLEAN,
  day DATE,
  doc JSON,
  raw BLOB,
  note TEXT
);
INSERT INTO value_types VALUES
  (1, 42, 9223372036854775807, 0.1, 1, '2026-10-31', '{"a": [1, 2, {"b": null}]}', x'00ff10', 'plain'),
  (2, 'text in a column with no type', -9223372036854775808, 1e300, 0, '2026-01-01', '[]', x'', 'line one' || char(10) || 'line two'),
  (3, x'deadbeef', 0, -0.5, NULL, NULL, 'null', NULL, 'Ünïcode ✓ таблиця'),
  (4, 3.14159, NULL, NULL, 1, '2028-02-29', '{"nested": {"deep": {"deeper": true}}}', zeroblob(4), NULL);

-- A long value: the grid shows its start and its full length.
CREATE TABLE long_values (id INTEGER PRIMARY KEY, body TEXT NOT NULL);
INSERT INTO long_values VALUES (1, replace(hex(zeroblob(300000)), '00', 'ab'));

-- Names that need quotes.
CREATE TABLE "Monthly Sales" (month TEXT PRIMARY KEY, "net total" REAL);
INSERT INTO "Monthly Sales" SELECT month, revenue FROM monthly_revenue;

-- A full-text index, when the build has FTS5 (the demo script skips it otherwise).
-- FTS5:
CREATE VIRTUAL TABLE review_search USING fts5(body, content='reviews', content_rowid='id');
-- FTS5:
INSERT INTO review_search (rowid, body) SELECT id, body FROM reviews;

-- A table for writes: delete, edit and import here.
CREATE TABLE scratch_notes (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT,
  created_at DATETIME NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO scratch_notes (title, body, created_at) VALUES
  ('Welcome', 'Edit this row in the grid, then Apply.', '2026-10-31 09:00:00'),
  ('Import', 'Import a CSV here with Import into Table.', '2026-10-31 09:05:00');

ANALYZE;
