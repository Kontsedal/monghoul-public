import { explainRequestOf } from '@renderer/workspace/providers/sql/sqlClientAdapters';
import { CLICKHOUSE_EXPLAIN_PLAN } from '@shared/providers/clickhouse/clickhouseExplain';
import { CLICKHOUSE_EXPLAIN_PREFIX } from '@shared/providers/clickhouse/clickhousePlan';
import {
  EXPLAIN_ANALYZE,
  EXPLAIN_ANALYZE_PREFIX,
  EXPLAIN_ESTIMATE,
  EXPLAIN_PREFIX
} from '@shared/providers/postgresql/postgresqlPlan';
import { describe, expect, it } from 'vitest';

/**
 * A rerun of a result sends the Explain the result ran: none, or Explain with the run's own
 * request, never a guess from the prefix's length.
 */
describe('explainRequestOf', () => {
  it('no prefix is a plain run', () => {
    expect(explainRequestOf({ prefixUtf16: 0 })).toEqual({});
  });

  it('a run that named its request repeats it', () => {
    for (const explain of [
      EXPLAIN_ANALYZE,
      EXPLAIN_ESTIMATE,
      { mode: 'analyze' as const, options: ['ANALYZE', 'WAL', 'TIMING OFF'] },
      CLICKHOUSE_EXPLAIN_PLAN
    ]) {
      expect(explainRequestOf({ prefixUtf16: EXPLAIN_ANALYZE_PREFIX.length, explain })).toEqual({
        explain: true,
        explainRequest: explain
      });
    }
  });

  it('a run that named none (an older result) sends Explain alone: the choice applies', () => {
    expect(explainRequestOf({ prefixUtf16: CLICKHOUSE_EXPLAIN_PREFIX.length })).toEqual({
      explain: true
    });
    expect(explainRequestOf({ prefixUtf16: EXPLAIN_PREFIX.length })).toEqual({ explain: true });
  });
});
