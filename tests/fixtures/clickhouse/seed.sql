-- The ClickHouse fixture's seed. Test-only. The image's entrypoint runs it once with
-- clickhouse-client as monghoul_admin, on an empty tmpfs data directory.
--
-- Databases: monghoul_ch_test (every object kind and value type) and monghoul_ch_other (a second
-- database for the catalog's listings). Users: monghoul_reader (SELECT), monghoul_writer (SELECT and
-- the writes of the stage's allowlist), monghoul_readonly (readonly = 1 in its settings, so it can
-- send no setting). Every password is monghoul-fixture-<role>.

CREATE DATABASE monghoul_ch_test;
CREATE DATABASE monghoul_ch_other COMMENT 'The second fixture database';

CREATE TABLE monghoul_ch_test.fixture_info (key String, value String)
ENGINE = MergeTree ORDER BY key;
INSERT INTO monghoul_ch_test.fixture_info VALUES ('seed', 'sf01');

-- Every value type the app reads. Row 1 holds ordinary values, row 2 the edges (the widest
-- integers, nan and inf, a String whose bytes are not UTF-8), row 3 the NULLs and the empty
-- containers.
SET allow_experimental_bfloat16_type = 1;
CREATE TABLE monghoul_ch_test.value_types
(
  id UInt32,
  i8 Int8, i16 Int16, i32 Int32, i64 Int64, i128 Int128, i256 Int256,
  u8 UInt8, u16 UInt16, u32 UInt32, u64 UInt64, u128 UInt128, u256 UInt256,
  f32 Float32, f64 Float64, bf16 BFloat16,
  d9 Decimal(9, 2), d38 Decimal(38, 10), d76 Decimal(76, 20),
  flag Bool,
  s String,
  fs FixedString(4),
  day Date, day32 Date32,
  at DateTime('UTC'), at64 DateTime64(3, 'Asia/Tokyo'),
  uid UUID, ip4 IPv4, ip6 IPv6,
  e8 Enum8('red' = 1, 'green' = 2), e16 Enum16('small' = 1, 'large' = 1000),
  lc LowCardinality(String),
  n Nullable(Int32),
  arr Array(Int64),
  tup Tuple(a Int32, b String),
  m Map(String, UInt64),
  nested Nested(k String, v Int32),
  doc JSON,
  dyn Dynamic,
  var Variant(String, UInt64),
  agg AggregateFunction(uniq, UInt64),
  sagg SimpleAggregateFunction(sum, UInt64)
)
ENGINE = MergeTree ORDER BY id
COMMENT 'Every value type';

INSERT INTO monghoul_ch_test.value_types
SELECT
  1, -8, -16, -32, -64, -128, -256, 8, 16, 32, 64, 128, 256,
  1.5, 2.25, 3.5, toDecimal32('12.30', 2), toDecimal128('1.1', 10),
  toDecimal256('3.14159265358979323846', 20),
  true, 'plain text', 'abcd', '2026-10-23', '1900-01-01', '2026-10-23 12:00:00',
  '2026-10-23 12:00:00.123', '00000000-0000-0000-0000-000000000001', '192.0.2.1', '2001:db8::1',
  'red', 'large', 'low', 7, [1, 2, 3], (1, 'one'), map('a', 1, 'b', 2), ['x'], [1],
  '{"a": 1, "b": {"c": [1, 2]}}', 42::Int64, 'text variant', uniqState(toUInt64(1)), 10
UNION ALL SELECT
  2, -128, -32768, -2147483648, -9223372036854775808,
  toInt128('-170141183460469231731687303715884105728'),
  toInt256('-57896044618658097711785492504343953926634992332820282019728792003956564819968'),
  255, 65535, 4294967295, 18446744073709551615,
  toUInt128('340282366920938463463374607431768211455'),
  toUInt256('115792089237316195423570985008687907853269984665640564039457584007913129639935'),
  nan, inf, -inf, toDecimal32('-9999999.99', 2),
  toDecimal128('1234567890123456789012345678.0123456789', 10),
  toDecimal256('-12345678901234567890123456789012345678901234567890123456.12345678901234567890', 20),
  false, unhex('FF00C328'), unhex('00FF0102'), '2149-06-06', '2299-12-31', '2106-02-07 06:28:15',
  '1970-01-01 09:00:00.000', 'ffffffff-ffff-ffff-ffff-ffffffffffff', '255.255.255.255', '::',
  'green', 'small', '', -1, [-9223372036854775808, 9223372036854775807], (-1, ''), map(),
  ['k1', 'k2'], [1, 2], '{"big": 18446744073709551615, "s": "\\u00e9"}', 'dyn text', 18446744073709551615,
  uniqState(toUInt64(2)), 0
UNION ALL SELECT
  3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0,
  false, '', '\0\0\0\0', '1970-01-01', '1970-01-01', '1970-01-01 00:00:00', '1970-01-01 09:00:00.000',
  '00000000-0000-0000-0000-000000000000', '0.0.0.0', '::', 'red', 'small', 'low', NULL, [], (0, ''),
  map(), [], [], '{}', NULL, NULL, uniqState(toUInt64(3)), 0;

-- The engines and object kinds of the catalog.
CREATE TABLE monghoul_ch_test.events
(
  event_time DateTime('UTC') CODEC(Delta, ZSTD),
  user_id UInt64,
  kind LowCardinality(String) COMMENT 'The event kind',
  amount Decimal(18, 2) DEFAULT 0,
  day Date MATERIALIZED toDate(event_time),
  label String ALIAS concat(kind, ':', toString(user_id)),
  INDEX kind_idx kind TYPE set(16) GRANULARITY 4,
  PROJECTION by_user (SELECT user_id, count() GROUP BY user_id)
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(event_time)
PRIMARY KEY (kind, user_id)
ORDER BY (kind, user_id, event_time)
TTL event_time + INTERVAL 100 YEAR
SETTINGS index_granularity = 1024
COMMENT 'Events with a key, a skip index and a projection';

INSERT INTO monghoul_ch_test.events (event_time, user_id, kind, amount)
SELECT toDateTime('2026-01-01 00:00:00', 'UTC') + number, number % 1000,
  ['view', 'click', 'buy'][number % 3 + 1], (number % 100) / 4
FROM numbers(100000);

CREATE TABLE monghoul_ch_test.users
(
  id UInt64,
  name String,
  version UInt32
)
ENGINE = ReplacingMergeTree(version)
ORDER BY id
COMMENT 'Users, deduplicated by version';
INSERT INTO monghoul_ch_test.users SELECT number, concat('user ', toString(number)), 1 FROM numbers(1000);

CREATE TABLE monghoul_ch_test.unsorted (id UInt64, note String) ENGINE = MergeTree ORDER BY tuple();
INSERT INTO monghoul_ch_test.unsorted VALUES (1, 'one'), (2, 'two');

CREATE TABLE monghoul_ch_test.log_rows (line String) ENGINE = Log;
INSERT INTO monghoul_ch_test.log_rows VALUES ('first'), ('second');

CREATE TABLE monghoul_ch_test.memory_rows (k UInt8) ENGINE = Memory;

-- The table the write cases change and put back.
CREATE TABLE monghoul_ch_test.write_target
(
  id UInt64,
  note String,
  qty Int32
)
ENGINE = MergeTree ORDER BY id
SETTINGS non_replicated_deduplication_window = 100;

CREATE VIEW monghoul_ch_test.big_buyers AS
SELECT user_id, sum(amount) AS total FROM monghoul_ch_test.events WHERE kind = 'buy' GROUP BY user_id;

CREATE TABLE monghoul_ch_test.daily_counts (day Date, kind String, n UInt64)
ENGINE = SummingMergeTree ORDER BY (day, kind);
CREATE MATERIALIZED VIEW monghoul_ch_test.daily_counts_mv TO monghoul_ch_test.daily_counts AS
SELECT toDate(event_time) AS day, kind, count() AS n FROM monghoul_ch_test.events GROUP BY day, kind;

CREATE DICTIONARY monghoul_ch_test.user_names
(
  id UInt64,
  name String
)
PRIMARY KEY id
SOURCE(CLICKHOUSE(DB 'monghoul_ch_test' TABLE 'users' USER 'monghoul_admin' PASSWORD 'monghoul-fixture-admin'))
LIFETIME(MIN 0 MAX 0)
LAYOUT(HASHED())
COMMENT 'User names by id';

-- A quoted name with a dot, a space and a Unicode letter, for the locator and Browse cases.
CREATE TABLE monghoul_ch_test.`odd.name é` (`key col` UInt8) ENGINE = MergeTree ORDER BY `key col`;

CREATE TABLE monghoul_ch_other.notes (id UInt32, body String) ENGINE = MergeTree ORDER BY id;
INSERT INTO monghoul_ch_other.notes VALUES (1, 'a note');

-- Users. The reader and the read-only user read both databases; the writer also writes the
-- stage's allowlist (INSERT, ALTER UPDATE and DELETE, lightweight DELETE, the DDL) in
-- monghoul_ch_test only. The reader and the writer may stop their own queries (KILL QUERY needs
-- SELECT on system.processes); the read-only user may not, for Stop's "Stop requested" case.
CREATE USER monghoul_reader IDENTIFIED WITH sha256_password BY 'monghoul-fixture-reader';
GRANT SELECT, SHOW, dictGet ON monghoul_ch_test.* TO monghoul_reader;
GRANT SELECT, SHOW ON monghoul_ch_other.* TO monghoul_reader;
GRANT SELECT ON system.processes TO monghoul_reader;
GRANT KILL QUERY ON *.* TO monghoul_reader;

CREATE USER monghoul_writer IDENTIFIED WITH sha256_password BY 'monghoul-fixture-writer';
GRANT SELECT, SHOW, dictGet, INSERT, ALTER UPDATE, ALTER DELETE, ALTER ADD COLUMN, ALTER DROP COLUMN,
  ALTER MODIFY COLUMN, ALTER RENAME COLUMN, ALTER COMMENT COLUMN, CREATE TABLE, CREATE VIEW, DROP TABLE,
  DROP VIEW, TRUNCATE, OPTIMIZE ON monghoul_ch_test.* TO monghoul_writer;
-- The seed marker stays as the seed wrote it: the writer reads it and changes neither its rows nor
-- its columns.
REVOKE ALL ON monghoul_ch_test.fixture_info FROM monghoul_writer;
GRANT SELECT, SHOW ON monghoul_ch_test.fixture_info TO monghoul_writer;
GRANT SELECT, SHOW ON monghoul_ch_other.* TO monghoul_writer;
GRANT SELECT ON system.processes TO monghoul_writer;
GRANT KILL QUERY ON *.* TO monghoul_writer;

CREATE USER monghoul_readonly IDENTIFIED WITH sha256_password BY 'monghoul-fixture-readonly'
  SETTINGS readonly = 1;
GRANT SELECT, SHOW, dictGet ON monghoul_ch_test.* TO monghoul_readonly;
GRANT SELECT, SHOW ON monghoul_ch_other.* TO monghoul_readonly;
