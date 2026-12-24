-- The seed's marker. It runs last, so the healthcheck, which reads it, passes only after
-- every file ran. `scripts/lib/demoSeeds/clickhouseDemo.ts` holds the same SEED_VERSION:
-- change both when the seed changes.

CREATE TABLE demo.demo_info (key String, value String)
ENGINE = MergeTree ORDER BY key
COMMENT 'The seed version';
INSERT INTO demo.demo_info VALUES ('seed_version', '2');
