import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { planModelNodes } from '@shared/providers/plan/planMath';
import type { PlanNode } from '@shared/providers/plan/planModel';
import { postgresqlPlanModel } from '@shared/providers/plan/planModel.postgresql';
import {
  type PostgresqlPlanNode,
  readPostgresqlPlan
} from '@shared/providers/postgresql/postgresqlPlan';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { describe, expect, it } from 'vitest';

/**
 * A PostgreSQL plan in the plan model, read from plans PostgreSQL 15 and 18 gave for
 * `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` (`tests/fixtures/postgresql/plans`, captured from the
 * test servers): a parallel aggregate, nested loops, a CTE with an InitPlan and a SubPlan, a sort
 * to disk and a hash in batches.
 */

const ANALYZE: SqlExplainRequest = { mode: 'analyze', options: ['ANALYZE', 'BUFFERS'] };

/** The model of a fixture, read as the plan view reads a result. */
function modelOf(name: string, explain: SqlExplainRequest | null = ANALYZE) {
  const text = readFileSync(
    join(process.cwd(), 'tests/fixtures/postgresql/plans', `${name}.json`),
    'utf8'
  );
  const result = {
    version: 1,
    providerId: 'postgresql',
    operationId: 'op',
    requestDigest: 'd',
    status: 'success',
    executedAt: '2026-11-30T00:00:00.000Z',
    executionTimeMs: 40,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    command: 'EXPLAIN',
    ...(explain ? { explain } : {}),
    payload: {
      kind: 'tabular',
      columns: [
        {
          id: 'c0',
          ordinal: 0,
          name: 'QUERY PLAN',
          typeOid: 114,
          typeName: 'json',
          format: 'postgres-text',
          category: 'json'
        }
      ],
      rows: [[text]],
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  } as SqlResult;
  const plan = readPostgresqlPlan(result);
  if (!plan) throw new Error(`no plan in ${name}`);
  return postgresqlPlanModel(plan);
}

const nodeAt = (root: PlanNode, id: string) => {
  const found = planModelNodes(root).find((n) => n.id === id);
  if (!found) throw new Error(`no node ${id}`);
  return found;
};

const sumOfSelf = (root: PlanNode) =>
  planModelNodes(root).reduce((sum, n) => sum + (n.metrics.selfMs ?? 0), 0);

describe('the summary', () => {
  it('names the request the result carries, and the times and rows of the root', () => {
    const { summary } = modelOf('pg18-sortspill');
    expect(summary).toMatchObject({
      engine: 'postgresql',
      mode: 'analyze',
      options: ['ANALYZE', 'BUFFERS'],
      executionMs: 34.694,
      planningMs: 0.053,
      rowsReturned: 60_000,
      rowsEstimated: 60_000
    });
  });

  it('a typed EXPLAIN names no request: the plan says that it ran, with its buffers', () => {
    expect(modelOf('pg15-sortspill', null).summary).toMatchObject({
      mode: 'analyze',
      options: ['ANALYZE', 'BUFFERS']
    });
  });
});

describe('self time from real plans', () => {
  for (const version of ['pg15', 'pg18']) {
    it(`${version}: a parallel plan divides the workers' loops by the processes`, () => {
      const { root } = modelOf(`${version}-parallel`);
      const gather = nodeAt(root, '0.0');
      const sort = nodeAt(root, '0.0.0');
      const scan = nodeAt(root, '0.0.0.0');
      expect(gather.kind).toBe('Gather Merge');
      expect(gather.metrics.workers).toEqual({ planned: 2, launched: 2 });
      // Three processes ran the Sort and the scan at the same time: the wall time is one loop's.
      expect(sort.metrics.loops).toBe(3);
      expect(sort.metrics.totalMs).toBeCloseTo(version === 'pg18' ? 4.584 : 3.248, 6);
      expect(scan.metrics.selfMs).toBeCloseTo(version === 'pg18' ? 1.699 : 1.595, 6);
      expect(sort.metrics.selfMs).toBeCloseTo(version === 'pg18' ? 2.885 : 1.653, 6);
      // The nodes the workers share are about right only; the Aggregate above is exact.
      expect([gather, sort, scan].every((n) => n.approximate)).toBe(true);
      expect(root.approximate).toBe(false);
      // The self times add up to the root's time, and the shares to 1.
      expect(sumOfSelf(root)).toBeCloseTo(root.metrics.totalMs ?? 0, 6);
      const shares = planModelNodes(root).reduce((sum, n) => sum + (n.metrics.share ?? 0), 0);
      expect(shares).toBeCloseTo(1, 6);
      // Rows over all loops; the estimate of one worker over its loops is too high here.
      expect(scan.metrics.rowsActual).toBeCloseTo(version === 'pg18' ? 49_989.99 : 49_989, 2);
      expect(scan.metrics.misestimate?.direction).toBe('over');
    });
  }

  it('pg18: a nested loop counts the inner scan over its 1,000 loops', () => {
    const { root } = modelOf('pg18-nestloopplain');
    const inner = nodeAt(root, '0.1');
    expect(inner).toMatchObject({ kind: 'Index Scan', relation: 'lane_b' });
    expect(inner.metrics).toMatchObject({ loops: 1000, rowsActual: 30_000, rowsEstimated: 30_000 });
    expect(inner.metrics.totalMs).toBeCloseTo(5, 6);
    expect(root.metrics.selfMs).toBeCloseTo(6.836 - 0.13 - 5, 6);
    expect(inner.metrics.misestimate).toEqual({ factor: 1, direction: 'exact' });
  });

  it('pg18: a Memoize whose loops round to 0 ms never takes less than the scan under it', () => {
    const { root } = modelOf('pg18-nestloop');
    const memoize = nodeAt(root, '0.1');
    expect(memoize.kind).toBe('Memoize');
    expect(memoize.metrics).toMatchObject({ loops: 60_000, totalMs: 0, selfMs: 0 });
    expect(memoize.approximate).toBe(true);
    // The join subtracts the 2 ms of the Index Scan under the Memoize.
    expect(root.metrics.selfMs).toBeCloseTo(15.221 - 2.483 - 2, 6);
  });

  for (const version of ['pg15', 'pg18']) {
    it(`${version}: a CTE's time is in its CTE Scan's, and an InitPlan's and a SubPlan's in their parent's`, () => {
      const { root } = modelOf(`${version}-cte`);
      const cte = nodeAt(root, '0.0');
      const scan = nodeAt(root, '0.2');
      const subplan = nodeAt(root, '0.4');
      expect(cte.timeOwner).toBe('0.2');
      expect(scan.kind).toBe('CTE Scan');
      // The CTE Scan holds the CTE's time; the join does not subtract the CTE twice.
      expect(scan.metrics.selfMs).toBeCloseTo(
        (scan.metrics.totalMs ?? 0) - (cte.metrics.totalMs ?? 0),
        6
      );
      expect(root.metrics.selfMs).toBeGreaterThan(0);
      expect(root.metrics.selfMs).toBeLessThan(0.2);
      expect(sumOfSelf(root)).toBeCloseTo(root.metrics.totalMs ?? 0, 6);
      // The SubPlan ran 40 times, one for each outer row.
      expect(subplan.metrics).toMatchObject({ loops: 40, rowsActual: 40 });
      expect(subplan.extras).toContainEqual({
        group: 'Plan',
        label: 'Subplan',
        value: 'SubPlan 4'
      });
      // A node with a subplan, and a subplan's nodes, are about right only.
      expect([root, cte, subplan, nodeAt(root, '0.1.0.0')].every((n) => n.approximate)).toBe(true);
      expect(nodeAt(root, '0.3').approximate).toBe(false);
    });
  }

  it('pg18: a sort to disk and a hash in batches keep their own self time', () => {
    const sort = modelOf('pg18-sortspill').root;
    expect(sort.metrics.selfMs).toBeCloseTo(32.894 - 2.508, 6);
    expect(sort.conditions).toEqual([{ role: 'sort', label: 'Sort key', text: 'payload' }]);
    const join = modelOf('pg18-hashbatches').root;
    expect(join.metrics.selfMs).toBeCloseTo(19.819 - 2.225 - 7.377, 6);
    expect(join.conditions.map((c) => c.label)).toEqual(['Join condition']);
  });
});

describe('a plan with no ANALYZE', () => {
  it('has no time and gives each node its cost share of the root', () => {
    const plan = readPostgresqlPlan({
      ...({} as SqlResult),
      providerId: 'postgresql',
      payload: {
        kind: 'tabular',
        columns: [
          {
            id: 'c0',
            ordinal: 0,
            name: 'QUERY PLAN',
            typeOid: 114,
            typeName: 'json',
            format: 'postgres-text',
            category: 'json'
          }
        ],
        rows: [
          [
            JSON.stringify([
              {
                Plan: {
                  'Node Type': 'ModifyTable',
                  Operation: 'Update',
                  'Relation Name': 'orders',
                  'Total Cost': 270.4,
                  'Plan Rows': 0,
                  Plans: [{ 'Node Type': 'Seq Scan', 'Total Cost': 200, 'Plan Rows': 310 }]
                }
              }
            ])
          ]
        ],
        completeness: {
          rowsComplete: true,
          valuesComplete: true,
          reason: 'complete',
          continuation: null,
          rerunRequired: false
        }
      },
      explain: { mode: 'estimate', options: [] }
    } as SqlResult);
    if (!plan) throw new Error('no plan');
    const { summary, root } = postgresqlPlanModel(plan);
    expect(summary).toMatchObject({
      mode: 'estimate',
      options: [],
      rowsToChange: 310,
      cost: 270.4
    });
    expect(summary.rowsEstimated).toBeUndefined();
    // ModifyTable's own 0 is the rows it returns: the node shows no estimate.
    expect(root.metrics.rowsEstimated).toBeUndefined();
    expect(nodeAt(root, '0.0').metrics.rowsEstimated).toBe(310);
    expect(root.description).toBe('Updates the rows of its input');
    expect(root.metrics.totalMs).toBeUndefined();
    expect(root.metrics.costShare).toBeCloseTo(70.4 / 270.4, 6);
    expect(nodeAt(root, '0.0').metrics.costShare).toBeCloseTo(200 / 270.4, 6);
  });
});

describe('buffers, memory and the plan facts from real plans (BUFFERS)', () => {
  it("pg18: a node's own buffers are its blocks less the blocks of the nodes it holds", () => {
    const { root } = modelOf('pg18-nestloopplain');
    // The join's blocks are all its inner scan's and its outer scan's.
    expect(root.metrics.buffersTotal).toMatchObject({ hit: 31_962, read: 57 });
    expect(root.metrics.buffers).toMatchObject({ hit: 0, read: 0 });
    expect(nodeAt(root, '0.1').metrics.buffers).toMatchObject({ hit: 31_943, read: 57 });
    // Shared and local blocks add up: a TEMP table reads local blocks.
    expect(nodeAt(root, '0.1').extras).toContainEqual({
      group: 'Buffers with the nodes under it',
      label: 'Local hit',
      value: 31_943,
      unit: 'blocks'
    });
    expect(nodeAt(root, '0.1').extras).toContainEqual({
      group: 'Rows',
      label: 'Index searches',
      value: 1000
    });
  });

  for (const version of ['pg15', 'pg18']) {
    it(`${version}: a CTE's blocks come off its CTE Scan, not twice off the join`, () => {
      const { root } = modelOf(`${version}-cte`);
      expect(root.metrics.buffersTotal?.hit).toBe(703);
      expect(root.metrics.buffers?.hit).toBe(0);
      expect(nodeAt(root, '0.2').metrics.buffers?.hit).toBe(0);
      expect(nodeAt(root, '0.0.0').metrics.buffers?.hit).toBe(561);
    });

    it(`${version}: a sort to disk gives its disk and temporary blocks`, () => {
      const { root } = modelOf(`${version}-sortspill`);
      expect(root.metrics.diskKb).toBeGreaterThan(0);
      expect(root.metrics.memoryKb).toBeUndefined();
      expect(root.metrics.buffers?.tempWritten).toBeGreaterThan(0);
      expect(root.extras).toContainEqual({
        group: 'Sort',
        label: 'Sort method',
        value: 'external merge'
      });
    });

    it(`${version}: a hash in batches gives its batches, its memory and its own temporary blocks`, () => {
      const { root } = modelOf(`${version}-hashbatches`);
      const hash = nodeAt(root, '0.1');
      expect(hash.metrics.memoryKb).toBeGreaterThan(0);
      const batches = hash.extras.find((extra) => extra.label === 'Batches');
      expect(Number(batches?.value)).toBeGreaterThan(1);
      const joinOwn = root.metrics.buffers?.tempWritten ?? 0;
      const hashOwn = hash.metrics.buffers?.tempWritten ?? 0;
      expect(joinOwn + hashOwn).toBe(root.metrics.buffersTotal?.tempWritten);
      expect(hashOwn).toBeGreaterThan(0);
    });
  }

  it("pg18: a parallel sort lists each worker's sort", () => {
    const sort = nodeAt(modelOf('pg18-parallel').root, '0.0.0');
    expect(sort.extras.filter((extra) => extra.group === 'Workers').map((e) => e.label)).toEqual([
      'Worker 0',
      'Worker 1'
    ]);
    expect(sort.metrics.memoryKb).toBe(1448);
    expect(sort.conditions).toEqual([{ role: 'sort', label: 'Sort key', text: '((v % 10))' }]);
    expect(modelOf('pg18-parallel').root.conditions).toEqual([
      { role: 'group', label: 'Group key', text: '((v % 10))' }
    ]);
  });

  it('pg18: the summary has the JIT time, the planning buffers, and a typed EXPLAIN its options', () => {
    const { summary } = modelOf('pg18-cte', null);
    expect(summary.options).toEqual(['ANALYZE', 'BUFFERS']);
    expect(summary.jitMs).toBeGreaterThan(0);
    expect(summary.extras.filter((extra) => extra.group === 'JIT').map((e) => e.label)).toEqual([
      'Functions',
      'Generation',
      'Inlining',
      'Optimization',
      'Emission',
      'Options'
    ]);
    expect(summary.extras).toContainEqual({
      group: 'Planning buffers',
      label: 'Shared hit',
      value: 10,
      unit: 'blocks'
    });
  });
});

describe('the plan of WAL, SERIALIZE, MEMORY and TIMING OFF', () => {
  const plan = (top: Record<string, unknown>, request?: SqlExplainRequest) => {
    const result = {
      version: 1,
      providerId: 'postgresql',
      operationId: 'op',
      requestDigest: 'd',
      status: 'success',
      executedAt: '2026-11-30T00:00:00.000Z',
      executionTimeMs: 1,
      connectionTimeMs: 1,
      resultLimit: 1000,
      statementClass: 'read',
      command: 'EXPLAIN',
      ...(request ? { explain: request } : {}),
      payload: {
        kind: 'tabular',
        columns: [{ id: 'c0', name: 'QUERY PLAN', category: 'json', typeLabel: 'json' }],
        rows: [[JSON.stringify([top])]],
        completeness: { rowsComplete: true, valuesComplete: true }
      }
    } as unknown as SqlResult;
    const read = readPostgresqlPlan(result);
    if (!read) throw new Error('not a plan');
    return postgresqlPlanModel(read);
  };
  const NODE = {
    'Node Type': 'Seq Scan',
    'Relation Name': 't',
    'Plan Rows': 10,
    'Actual Rows': 10,
    'Actual Loops': 1,
    'WAL Records': 2,
    'WAL FPI': 0,
    'WAL Bytes': 120,
    'WAL Buffers Full': 0
  };

  it("shows the plan's WAL with its zeros, and a node's WAL without them", () => {
    const model = plan({ Plan: NODE, 'Execution Time': 1 });
    expect(model.summary.extras.filter((extra) => extra.group === 'WAL')).toEqual([
      { group: 'WAL', label: 'Records', value: 2 },
      { group: 'WAL', label: 'Full page images', value: 0 },
      { group: 'WAL', label: 'Bytes', value: 120, unit: 'bytes' },
      { group: 'WAL', label: 'Buffers full', value: 0 }
    ]);
    expect(
      model.root.extras.filter((extra) => extra.group === 'WAL with the nodes under it')
    ).toEqual([
      { group: 'WAL with the nodes under it', label: 'Records', value: 2 },
      { group: 'WAL with the nodes under it', label: 'Bytes', value: 120, unit: 'bytes' }
    ]);
  });

  it('shows the serialization and the planner memory, and a typed EXPLAIN names its options', () => {
    const model = plan({
      Plan: NODE,
      Planning: { 'Memory Used': 6, 'Memory Allocated': 8 },
      Serialization: { Time: 0.008, 'Output Volume': 1, Format: 'text' },
      'Execution Time': 1
    });
    expect(
      model.summary.extras
        .filter((extra) => extra.group === 'Serialization' || extra.group === 'Planning memory')
        .map((extra) => [extra.group, extra.label, extra.value, extra.unit])
    ).toEqual([
      ['Serialization', 'Time', 0.008, 'ms'],
      ['Serialization', 'Output', 1, 'kB'],
      ['Serialization', 'Format', 'text', undefined],
      ['Planning memory', 'Used', 6, 'kB'],
      ['Planning memory', 'Allocated', 8, 'kB']
    ]);
    // No request on the result: the plan says what it holds. No time on a node that ran is
    // TIMING OFF.
    expect(model.summary.options).toEqual(['ANALYZE', 'WAL', 'TIMING OFF', 'SERIALIZE', 'MEMORY']);
    expect(model.root.metrics.totalMs).toBeUndefined();
    // The request on the result wins.
    const asked: SqlExplainRequest = { mode: 'analyze', options: ['ANALYZE', 'WAL'] };
    expect(plan({ Plan: NODE }, asked).summary.options).toEqual(asked.options);
  });
});

describe('a parallel plan whose leader took no part', () => {
  it('divides by the processes that ran the nodes: the loops under the Gather, not workers + 1', () => {
    // pg18, `parallel_leader_participation = off`: two workers ran the Sort and the scan.
    const { root } = modelOf('pg18-parallel-leaderoff');
    const sort = nodeAt(root, '0.0.0');
    const scan = nodeAt(root, '0.0.0.0');
    expect(sort.metrics.loops).toBe(2);
    expect(sort.metrics.totalMs).toBeCloseTo(25.197, 6);
    expect(scan.metrics.totalMs).toBeCloseTo(22.916, 6);
    expect(sumOfSelf(root)).toBeCloseTo(root.metrics.totalMs ?? 0, 6);
  });
});

describe('a CTE name in two query scopes', () => {
  /** A subquery that defines `WITH x AS MATERIALIZED` and reads it once. */
  const scope = (): PostgresqlPlanNode => ({
    nodeType: 'Subquery Scan',
    actualLoops: 1,
    actualTotalTime: 15,
    children: [
      {
        nodeType: 'Seq Scan',
        parentRelationship: 'InitPlan',
        subplanName: 'CTE x',
        actualLoops: 1,
        actualTotalTime: 10,
        children: []
      },
      {
        nodeType: 'CTE Scan',
        parentRelationship: 'Outer',
        cteName: 'x',
        actualLoops: 1,
        actualTotalTime: 12,
        children: []
      }
    ]
  });

  it('gives each producer to the CTE Scan of its own scope, so no time counts twice', () => {
    const plan: PostgresqlPlanNode = {
      nodeType: 'Append',
      actualLoops: 1,
      actualTotalTime: 30,
      children: [scope(), scope()]
    };
    const { root } = postgresqlPlanModel(plan);
    expect(nodeAt(root, '0.0.0').timeOwner).toBe('0.0.1');
    expect(nodeAt(root, '0.1.0').timeOwner).toBe('0.1.1');
    expect(sumOfSelf(root)).toBeCloseTo(30, 6);
    // Each producer has one scan, so neither scan is approximate for a shared CTE.
    expect(nodeAt(root, '0.1.1').approximate).toBe(false);
  });
});
