-- Three million events: the big table of the demo. Partitioned by month and
-- sorted by time and user, so a filter on event_time reads few parts.

CREATE TABLE demo.events
(
  event_time DateTime64(3, 'UTC'),
  user_id UInt64,
  kind LowCardinality(String) COMMENT 'view, click, buy or signup',
  url String,
  amount Float64,
  props Map(String, String)
)
ENGINE = MergeTree
PARTITION BY toYYYYMM(event_time)
ORDER BY (event_time, user_id)
COMMENT 'Three million events of the shop';

INSERT INTO demo.events
SELECT
  toDateTime64('2026-01-01 00:00:00', 3, 'UTC') + toIntervalSecond(number * 7),
  number % 50000 + 1,
  ['view', 'click', 'buy', 'signup'][number % 4 + 1],
  ['/', '/pricing', '/docs', '/blog', '/signup'][number % 5 + 1],
  if(number % 4 = 2, (number % 1000) / 10, 0),
  map('ref', ['ads', 'mail', 'direct'][number % 3 + 1])
FROM numbers(3000000);
