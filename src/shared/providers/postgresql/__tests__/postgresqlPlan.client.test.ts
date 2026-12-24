import {
  actualRowsOf,
  EXPLAIN_ANALYZE_PREFIX,
  EXPLAIN_PREFIX,
  isAnalyzed,
  isFullScan,
  isIndexScan,
  PLAN_NODE_LIMIT,
  type PostgresqlPlanNode,
  planNodes,
  planScan,
  postgresqlExplainPrefix,
  readPostgresqlPlan
} from '@shared/providers/postgresql/postgresqlPlan';
import type { SqlCell, SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import { describe, expect, it } from 'vitest';

/**
 * The PostgreSQL plan reader: one row of one `json` column `QUERY PLAN` that holds `[{"Plan":
 * ...}]` is a plan; anything else is not.
 */

const PLAN_COLUMN: SqlColumn = {
  id: 'c0',
  ordinal: 0,
  name: 'QUERY PLAN',
  typeOid: 114,
  typeName: 'json',
  format: 'postgres-text',
  category: 'json'
};

function resultOf(rows: SqlCell[][], columns: SqlColumn[] = [PLAN_COLUMN]): SqlResult {
  return {
    version: 1,
    providerId: 'postgresql',
    operationId: 'op-1',
    requestDigest: 'd',
    status: 'success',
    executedAt: 'x',
    executionTimeMs: 1,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    payload: {
      kind: 'tabular',
      columns,
      rows,
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  };
}

const JOIN = JSON.stringify([
  {
    Plan: {
      'Node Type': 'Hash Join',
      'Join Type': 'Inner',
      'Startup Cost': 1.04,
      'Total Cost': 38.2,
      'Plan Rows': 9,
      'Plan Width': 4,
      'Hash Cond': '(o.id = p.id)',
      Plans: [
        {
          'Node Type': 'Seq Scan',
          'Relation Name': 'orders',
          Alias: 'o',
          'Total Cost': 30.4,
          'Plan Rows': 2040,
          Filter: '(total > 10)'
        },
        {
          'Node Type': 'Hash',
          Plans: [
            {
              'Node Type': 'Index Scan',
              'Relation Name': 'plain',
              Schema: 'catalog',
              'Index Name': 'plain_pkey',
              'Index Cond': '(id > 1)',
              'Plan Rows': 3
            }
          ]
        }
      ]
    }
  }
]);

describe('readPostgresqlPlan', () => {
  it('reads the nodes, their fields and their children', () => {
    const plan = readPostgresqlPlan(resultOf([[JOIN]]));
    expect(plan).toMatchObject({
      nodeType: 'Hash Join',
      joinType: 'Inner',
      startupCost: 1.04,
      totalCost: 38.2,
      rows: 9,
      width: 4,
      joinCond: '(o.id = p.id)'
    });
    expect(planNodes(plan!).map((n) => n.nodeType)).toEqual([
      'Hash Join',
      'Seq Scan',
      'Hash',
      'Index Scan'
    ]);
    expect(plan!.children[0]).toEqual({
      nodeType: 'Seq Scan',
      relation: 'orders',
      alias: 'o',
      totalCost: 30.4,
      rows: 2040,
      filter: '(total > 10)',
      children: []
    });
    expect(plan!.children[1]!.children[0]).toMatchObject({
      schema: 'catalog',
      index: 'plain_pkey',
      indexCond: '(id > 1)'
    });
  });

  it('a text plan, a cut plan, another shape, two rows or another column is not a plan', () => {
    expect(readPostgresqlPlan(null)).toBeNull();
    expect(readPostgresqlPlan(resultOf([['Seq Scan on orders']]))).toBeNull();
    expect(
      readPostgresqlPlan(resultOf([[{ kind: 'truncated', prefix: '[{"Plan"', originalBytes: 9 }]]))
    ).toBeNull();
    expect(readPostgresqlPlan(resultOf([['{"Plan": {"Node Type": "Result"}}']]))).toBeNull();
    expect(readPostgresqlPlan(resultOf([['[{"Plan": {}}]']]))).toBeNull();
    expect(readPostgresqlPlan(resultOf([[JOIN], [JOIN]]))).toBeNull();
    expect(readPostgresqlPlan(resultOf([[JOIN]], [{ ...PLAN_COLUMN, name: 'plan' }]))).toBeNull();
    expect(
      readPostgresqlPlan(resultOf([[JOIN]], [{ ...PLAN_COLUMN, category: 'text' }]))
    ).toBeNull();
    expect(readPostgresqlPlan(resultOf([[null]]))).toBeNull();
  });

  it(`reads at most ${PLAN_NODE_LIMIT} nodes`, () => {
    const many = {
      'Node Type': 'Append',
      Plans: Array.from({ length: PLAN_NODE_LIMIT + 5 }, () => ({ 'Node Type': 'Result' }))
    };
    const plan = readPostgresqlPlan(resultOf([[JSON.stringify([{ Plan: many }])]]));
    expect(planNodes(plan!)).toHaveLength(PLAN_NODE_LIMIT);
  });
});

describe('planScan', () => {
  it('names a full scan first, then an index scan with its index, then a scan, then the root', () => {
    expect(planScan(readPostgresqlPlan(resultOf([[JOIN]]))!)).toEqual({ nodeType: 'Seq Scan' });
    const node = (nodeType: string, extra: object = {}, children: object[] = []) => ({
      'Node Type': nodeType,
      ...extra,
      Plans: children
    });
    const read = (plan: object) =>
      planScan(readPostgresqlPlan(resultOf([[JSON.stringify([{ Plan: plan }])]]))!);
    expect(read(node('Limit', {}, [node('Index Only Scan', { 'Index Name': 'i' })]))).toEqual({
      nodeType: 'Index Only Scan',
      index: 'i'
    });
    expect(read(node('Limit', {}, [node('CTE Scan')]))).toEqual({ nodeType: 'CTE Scan' });
    expect(read(node('Result'))).toEqual({ nodeType: 'Result' });
    expect(isFullScan('Seq Scan')).toBe(true);
    expect(['Index Scan', 'Index Only Scan', 'Bitmap Index Scan'].every(isIndexScan)).toBe(true);
    expect(isIndexScan('Bitmap Heap Scan')).toBe(false);
  });
});

/**
 * The answer of `EXPLAIN (ANALYZE, FORMAT JSON)` of a join, in the form PostgreSQL's documentation
 * gives ("Using EXPLAIN", "EXPLAIN ANALYZE"): each node has its `Actual` keys beside the
 * estimate, the keys of one loop, and the top level has `Planning Time`, `Triggers` and
 * `Execution Time` beside "Plan". The keys the reader does not read (`Parallel Aware`, `Sort
 * Method`, `Hash Buckets`, ...) are there as the server writes them.
 */
const ANALYZED_JOIN = JSON.stringify([
  {
    Plan: {
      'Node Type': 'Sort',
      'Parallel Aware': false,
      'Async Capable': false,
      'Startup Cost': 412.75,
      'Total Cost': 418.2,
      'Plan Rows': 2180,
      'Plan Width': 48,
      'Actual Startup Time': 9.812,
      'Actual Total Time': 10.104,
      'Actual Rows': 1932,
      'Actual Loops': 1,
      'Sort Key': ['o.placed_at DESC'],
      'Sort Method': 'quicksort',
      'Sort Space Used': 241,
      'Sort Space Type': 'Memory',
      Plans: [
        {
          'Node Type': 'Hash Join',
          'Parent Relationship': 'Outer',
          'Parallel Aware': false,
          'Async Capable': false,
          'Join Type': 'Inner',
          'Startup Cost': 31.75,
          'Total Cost': 301.4,
          'Plan Rows': 2180,
          'Plan Width': 48,
          'Actual Startup Time': 0.388,
          'Actual Total Time': 8.902,
          'Actual Rows': 1932,
          'Actual Loops': 1,
          'Inner Unique': true,
          'Hash Cond': '(o.customer_id = c.id)',
          Plans: [
            {
              'Node Type': 'Seq Scan',
              'Parent Relationship': 'Outer',
              'Parallel Aware': false,
              'Async Capable': false,
              'Relation Name': 'orders',
              Schema: 'sales',
              Alias: 'o',
              'Startup Cost': 0,
              'Total Cost': 245,
              'Plan Rows': 2180,
              'Plan Width': 40,
              'Actual Startup Time': 0.011,
              'Actual Total Time': 4.611,
              'Actual Rows': 2154,
              'Actual Loops': 1,
              Filter: "(status = 'paid'::text)",
              'Rows Removed by Filter': 246
            },
            {
              'Node Type': 'Hash',
              'Parent Relationship': 'Inner',
              'Parallel Aware': false,
              'Async Capable': false,
              'Startup Cost': 25.5,
              'Total Cost': 25.5,
              'Plan Rows': 500,
              'Plan Width': 12,
              'Actual Startup Time': 0.351,
              'Actual Total Time': 0.352,
              'Actual Rows': 448,
              'Actual Loops': 1,
              'Hash Buckets': 1024,
              'Original Hash Buckets': 1024,
              'Hash Batches': 1,
              'Original Hash Batches': 1,
              'Peak Memory Usage': 29,
              Plans: [
                {
                  'Node Type': 'Index Scan',
                  'Parent Relationship': 'Outer',
                  'Parallel Aware': false,
                  'Async Capable': false,
                  'Scan Direction': 'Forward',
                  'Index Name': 'customers_region_idx',
                  'Relation Name': 'customers',
                  Schema: 'sales',
                  Alias: 'c',
                  'Startup Cost': 0.28,
                  'Total Cost': 28.5,
                  'Plan Rows': 500,
                  'Plan Width': 12,
                  'Actual Startup Time': 0.019,
                  'Actual Total Time': 0.214,
                  'Actual Rows': 448,
                  'Actual Loops': 1,
                  'Index Cond': "(region = 'eu'::text)",
                  'Rows Removed by Index Recheck': 0
                }
              ]
            }
          ]
        }
      ]
    },
    'Planning Time': 0.412,
    Triggers: [],
    'Execution Time': 10.388
  }
]);

describe('an EXPLAIN ANALYZE plan', () => {
  it('reads the actual rows, loops and times of each node, and the times beside "Plan"', () => {
    const plan = readPostgresqlPlan(resultOf([[ANALYZED_JOIN]]))!;
    expect(plan).toMatchObject({
      nodeType: 'Sort',
      rows: 2180,
      actualRows: 1932,
      actualLoops: 1,
      actualStartupTime: 9.812,
      actualTotalTime: 10.104,
      executionTime: 10.388,
      planningTime: 0.412
    });
    expect(isAnalyzed(plan)).toBe(true);
    const [join] = plan.children;
    expect(join).toMatchObject({ nodeType: 'Hash Join', joinCond: '(o.customer_id = c.id)' });
    expect(join!.children[0]).toEqual({
      nodeType: 'Seq Scan',
      relation: 'orders',
      schema: 'sales',
      alias: 'o',
      startupCost: 0,
      totalCost: 245,
      rows: 2180,
      width: 40,
      filter: "(status = 'paid'::text)",
      actualRows: 2154,
      actualLoops: 1,
      actualStartupTime: 0.011,
      actualTotalTime: 4.611,
      rowsRemovedByFilter: 246,
      parentRelationship: 'Outer',
      parallelAware: false,
      children: []
    });
    expect(join!.children[1]!.children[0]).toMatchObject({
      nodeType: 'Index Scan',
      index: 'customers_region_idx',
      actualRows: 448
    });
    // The times beside "Plan" are the root's only.
    expect(planNodes(plan).filter((n) => n.executionTime !== undefined)).toEqual([plan]);
    expect(planScan(plan)).toEqual({ nodeType: 'Seq Scan' });
  });

  it('a plan with no ANALYZE has no actual numbers and no times', () => {
    const plan = readPostgresqlPlan(resultOf([[JOIN]]))!;
    expect(isAnalyzed(plan)).toBe(false);
    expect(planNodes(plan).every((n) => actualRowsOf(n) === undefined)).toBe(true);
    expect(plan.executionTime).toBeUndefined();
    expect(plan.planningTime).toBeUndefined();
  });

  it('a data change plan reads its operation', () => {
    const update = JSON.stringify([
      {
        Plan: {
          'Node Type': 'ModifyTable',
          Operation: 'Update',
          'Relation Name': 'orders',
          Schema: 'sales',
          Alias: 'orders',
          'Total Cost': 270.4,
          'Plan Rows': 0,
          Plans: [
            {
              'Node Type': 'Seq Scan',
              'Relation Name': 'orders',
              Schema: 'sales',
              Alias: 'orders',
              'Total Cost': 270.4,
              'Plan Rows': 310,
              Filter: "(status = 'pending'::text)"
            }
          ]
        }
      }
    ]);
    const plan = readPostgresqlPlan(resultOf([[update]]))!;
    expect(plan).toMatchObject({ nodeType: 'ModifyTable', operation: 'Update', rows: 0 });
    expect(isAnalyzed(plan)).toBe(false);
  });

  it('the rows of a node are the rows of one loop times its loops', () => {
    const inner: PostgresqlPlanNode = {
      nodeType: 'Index Scan',
      actualRows: 2.5,
      actualLoops: 4,
      children: []
    };
    expect(actualRowsOf(inner)).toBe(10);
    expect(actualRowsOf({ nodeType: 'Result', actualRows: 3, children: [] })).toBe(3);
    // A node that never ran has 0 loops and 0 rows.
    expect(actualRowsOf({ ...inner, actualRows: 0, actualLoops: 0 })).toBe(0);
  });
});

describe("Explain's prefixes", () => {
  it('each prefix is its request: the options, then the JSON format', () => {
    expect(EXPLAIN_PREFIX).toBe('EXPLAIN (FORMAT JSON) ');
    // A read's Explain asks for the buffers too.
    expect(EXPLAIN_ANALYZE_PREFIX).toBe('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ');
    expect(postgresqlExplainPrefix({ mode: 'analyze', options: ['ANALYZE', 'BUFFERS'] })).toBe(
      'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '
    );
  });

  it("the plan's root keeps the request the result names, and none without one", () => {
    const explain = { mode: 'analyze' as const, options: ['ANALYZE'] };
    expect(readPostgresqlPlan({ ...resultOf([[JOIN]]), explain })?.request).toEqual(explain);
    expect(readPostgresqlPlan(resultOf([[JOIN]]))).not.toHaveProperty('request');
  });
});

describe('the conditions of a node, each under its own field', () => {
  it('keeps a Hash Cond beside a Join Filter, and an Index Cond apart from a Recheck Cond', () => {
    const text = JSON.stringify([
      {
        Plan: {
          'Node Type': 'Hash Join',
          'Hash Cond': '(o.customer_id = c.id)',
          'Join Filter': '(o.total > c.credit)',
          Plans: [
            {
              'Node Type': 'Merge Join',
              'Merge Cond': '(a.id = b.id)',
              Plans: [
                {
                  'Node Type': 'Bitmap Heap Scan',
                  'Relation Name': 'orders',
                  'Recheck Cond': '(status = 1)',
                  Plans: [
                    {
                      'Node Type': 'Bitmap Index Scan',
                      'Index Name': 'by_status',
                      'Index Cond': '(status = 1)'
                    }
                  ]
                }
              ]
            }
          ]
        }
      }
    ]);
    const plan = readPostgresqlPlan(resultOf([[text]]))!;
    expect(plan).toMatchObject({
      joinCond: '(o.customer_id = c.id)',
      joinFilter: '(o.total > c.credit)'
    });
    const merge = plan.children[0]!;
    expect(merge.joinCond).toBe('(a.id = b.id)');
    expect(merge.joinFilter).toBeUndefined();
    const heap = merge.children[0]!;
    expect(heap).toMatchObject({ recheckCond: '(status = 1)' });
    expect(heap.indexCond).toBeUndefined();
    expect(heap.children[0]).toMatchObject({ indexCond: '(status = 1)' });
    expect(heap.children[0]!.recheckCond).toBeUndefined();
  });
});

describe('a plan of 10,000 levels from the raw result', () => {
  it('reads the cell with no stack overflow, and the model and the rows hold it', async () => {
    let node: Record<string, unknown> = { 'Node Type': 'Result', 'Plan Rows': 1 };
    for (let i = 0; i < 9_999; i++) {
      node = { 'Node Type': 'Result', 'Plan Rows': 1, Plans: [node] };
    }
    const plan = readPostgresqlPlan(resultOf([[JSON.stringify([{ Plan: node }])]]));
    expect(plan?.nodeType).toBe('Result');
    expect(planNodes(plan!)).toHaveLength(10_000);
    const { postgresqlPlanModel } = await import('@shared/providers/plan/planModel.postgresql');
    const model = postgresqlPlanModel(plan!);
    let deepest = model.root;
    while (deepest.children[0]) deepest = deepest.children[0];
    expect(deepest.kind).toBe('More steps');
  });
});
