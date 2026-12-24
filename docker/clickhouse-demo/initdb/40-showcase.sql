-- The showcase tables: every value type the app renders (the fixture's own
-- table: row 1 ordinary values, row 2 the edges, row 3 the NULLs and empty containers), the two
-- findings of the Database Map, the engines the tree tells apart, and the writer's table.

SET allow_experimental_bfloat16_type = 1;
CREATE TABLE demo.value_types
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

INSERT INTO demo.value_types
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

-- The Database Map's findings: a MergeTree table with no sorting key, and a skip index on the
-- column that leads the primary key.
CREATE TABLE demo.unsorted_log (at DateTime('UTC'), line String)
ENGINE = MergeTree ORDER BY tuple()
COMMENT 'No sorting key: the map finds it';
INSERT INTO demo.unsorted_log
SELECT toDateTime('2026-01-01 00:00:00', 'UTC') + number, concat('line ', toString(number))
FROM numbers(1000);

CREATE TABLE demo.indexed_events
(
  user_id UInt64,
  kind LowCardinality(String),
  INDEX idx_user user_id TYPE minmax GRANULARITY 1
)
ENGINE = MergeTree ORDER BY user_id
COMMENT 'A skip index on the key column: the map finds it';
INSERT INTO demo.indexed_events SELECT number % 50000 + 1, ['view', 'buy'][number % 2 + 1] FROM numbers(10000);

CREATE TABLE demo.log_rows (line String) ENGINE = Log COMMENT 'A Log engine table';
INSERT INTO demo.log_rows VALUES ('first'), ('second');
CREATE TABLE demo.memory_rows (k UInt8) ENGINE = Memory COMMENT 'A Memory engine table';

CREATE TABLE demo_archive.notes (id UInt32, body String) ENGINE = MergeTree ORDER BY id
COMMENT 'Notes in the second database';
INSERT INTO demo_archive.notes VALUES (1, 'The archive keeps old notes.'), (2, 'A second note.');

-- The writer's table: the one demo_writer may change.
CREATE TABLE demo.scratch (id UInt64, note String, qty Int32) ENGINE = MergeTree ORDER BY id
COMMENT 'The writer changes this table only';
INSERT INTO demo.scratch VALUES (1, 'first', 1), (2, 'second', 2);
