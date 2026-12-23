import { describe, expect, it } from 'bun:test';
import {
  actualRowsOf,
  EXPLAIN_ANALYZE,
  EXPLAIN_ANALYZE_PREFIX,
  EXPLAIN_ESTIMATE,
  EXPLAIN_PREFIX,
  isAnalyzed,
  isFullScan,
  isIndexScan,
  type PostgresqlPlanNode,
  planNodes,
  planScan,
  postgresqlExplainPrefix
} from '@shared/providers/postgresql/postgresqlPlan';

/**
 * The shared plan helpers of EXPLAIN ANALYZE, in the sidecar's suite too: the client draws with
 * them, and the server's coverage measures `src/shared/`.
 */

const node = (patch: Partial<PostgresqlPlanNode>): PostgresqlPlanNode => ({
  nodeType: 'Seq Scan',
  children: [],
  ...patch
});

describe('the EXPLAIN prefixes', () => {
  it('builds each prefix from its request: the options, then the JSON format', () => {
    expect(postgresqlExplainPrefix(EXPLAIN_ESTIMATE)).toBe(EXPLAIN_PREFIX);
    expect(EXPLAIN_PREFIX).toBe('EXPLAIN (FORMAT JSON) ');
    expect(postgresqlExplainPrefix(EXPLAIN_ANALYZE)).toBe(EXPLAIN_ANALYZE_PREFIX);
    expect(postgresqlExplainPrefix({ mode: 'analyze', options: ['ANALYZE', 'VERBOSE'] })).toBe(
      'EXPLAIN (ANALYZE, VERBOSE, FORMAT JSON) '
    );
  });
});

describe('the actual numbers', () => {
  it('a plan is analyzed when its root has loops; rows count over every loop', () => {
    expect(isAnalyzed(node({ actualLoops: 1, actualRows: 3 }))).toBe(true);
    expect(isAnalyzed(node({ rows: 3 }))).toBe(false);
    expect(actualRowsOf(node({ actualRows: 4, actualLoops: 25 }))).toBe(100);
    expect(actualRowsOf(node({ actualRows: 4 }))).toBe(4);
    expect(actualRowsOf(node({ rows: 4 }))).toBeUndefined();
  });
});

describe('the scan kinds and the badge', () => {
  it('names a full scan first, then an index scan with its index', () => {
    const plan = node({
      nodeType: 'Hash Join',
      children: [
        node({ nodeType: 'Index Scan', index: 'orders_pkey' }),
        node({ nodeType: 'Seq Scan' })
      ]
    });
    expect(planNodes(plan).map((n) => n.nodeType)).toEqual(['Hash Join', 'Index Scan', 'Seq Scan']);
    expect(planScan(plan)).toEqual({ nodeType: 'Seq Scan' });
    expect(planScan(plan.children[0]!)).toEqual({ nodeType: 'Index Scan', index: 'orders_pkey' });
    expect(isFullScan('Seq Scan') && isIndexScan('Bitmap Index Scan')).toBe(true);
  });
});
