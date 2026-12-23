-- The views and the dictionary. A materialized view fires only on later inserts, so the
-- seed fills its target from the events that are there already.

CREATE TABLE demo.daily_counts
(
  day Date,
  kind LowCardinality(String),
  n UInt64
)
ENGINE = SummingMergeTree
ORDER BY (day, kind)
COMMENT 'Events a day and kind, kept by daily_counts_mv';

CREATE MATERIALIZED VIEW demo.daily_counts_mv TO demo.daily_counts AS
SELECT toDate(event_time) AS day, kind, count() AS n FROM demo.events GROUP BY day, kind;

INSERT INTO demo.daily_counts
SELECT toDate(event_time) AS day, kind, count() AS n FROM demo.events GROUP BY day, kind;

CREATE VIEW demo.big_buyers AS
SELECT user_id, sum(amount) AS total, count() AS buys
FROM demo.events
WHERE kind = 'buy'
GROUP BY user_id
HAVING total > 1000;

-- A demo-only login in the source: the definition shows it, as the fixture's does.
CREATE DICTIONARY demo.user_names
(
  id UInt64,
  name String
)
PRIMARY KEY id
SOURCE(CLICKHOUSE(DB 'demo' TABLE 'users' USER 'monghoul_demo' PASSWORD 'monghoul-demo'))
LIFETIME(MIN 0 MAX 0)
LAYOUT(HASHED())
COMMENT 'User names by id';
