---
title: ClickHouse EXPLAIN ANALYZE and the index counts of EXPLAIN PLAN, as 26.3 and 26.8 answer
type: pitfall
covers:
  - src/shared/providers/clickhouse/clickhouseExplain.ts @8f7f38070357
  - src/shared/providers/clickhouse/clickhouseAnalyze.ts @02aacec7e5c8
  - src/sidecar/providers/clickhouse/run/clickhouseRunInsights.ts @23b2c5b0700b
edges:
  - {type: related, target: ../modules/clickhouse-reads.md}
  - {type: related, target: ../modules/sql-plan-model.md}
  - {type: tested-by, target: ../../src/shared/providers/clickhouse/__tests__/clickhouseAnalyze.unit.test.ts}
  - {type: tested-by, target: ../../src/shared/providers/clickhouse/__tests__/clickhouseExplainKinds.unit.test.ts}
last_verified: 2026-12-22
confidence: high
---

# ClickHouse EXPLAIN ANALYZE and the index counts

Read this page before you change ClickHouse Explain, or before you say that a plan shows what a
query read. The trap: the granule counts of `EXPLAIN PLAN indexes = 1` are the planner's selection
before the read, not a measured read. These facts hold on ClickHouse 26.3 and 26.8, and
are not checked on other versions.

## EXPLAIN ANALYZE

- It exists from some 26.x. 26.8 has it and 26.3 does not: 26.3 answers code 62, SYNTAX_ERROR, for
  every form. So the app asks the server and does not read the version number. The probe is
  `EXPLAIN ANALYZE SELECT 1`, once for each profile and revision
  (`ClickhouseRunInsights.explainAnalyzeSupport`). An answer of `unknown` is not kept, so the next
  ask probes again. The Explain menu lists Analyze after the
  probe answered `supported`, or when it is the connection's saved choice. Without that answer, the route refuses it before anything registers.
- It answers text only, one line a row, in a column named `explain`. It refuses `json = 1` and
  `time = 1` with code 115. A JSON reader cannot read it. `parseClickhouseAnalyze` reads the text.
- It runs only a SELECT. An INSERT gives code 48. It works under `readonly = 1` and
  `readonly = 2`, so it needs no write right, but it does run the query: it is a read of the data.
- The server rounds each number to three digits, so a measured step is `approximate`.

## The counts of `indexes = 1`

- The ClickHouse documentation names settings that change what a read selects in 25.9 and later,
  such as `use_query_condition_cache` and `use_skip_indexes_on_data_read`.
- On 26.3 and 26.8 the counts of `EXPLAIN PLAN indexes = 1` did not change with those settings.
  The query log shows the condition cache at work (`QueryConditionCacheHits`, fewer `SelectedMarks`),
  and EXPLAIN does not show it.
- So a plan's granule counts are the planner's selection before the read. They are not what a run
  read. Only the profile of a run from `system.query_log` says what it read. For this reason the
  rules state the plan's selection and do not state a measured read. For the same reason Explain
  sends neither setting.
- On 26.3 a skip index also runs at data read, so the log can show many more selected marks than
  EXPLAIN says.

## Related

- [clickhouse-reads](../modules/clickhouse-reads.md): Explain, the kinds and the profile
