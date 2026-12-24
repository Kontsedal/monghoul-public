import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ClickhousePlanNode } from '@shared/providers/clickhouse/clickhousePlan';
import type { PlanModel, PlanNode } from '@shared/providers/plan/planModel';
import { clickhousePlanModel } from '@shared/providers/plan/planModel.clickhouse';
import { sqlitePlanModel } from '@shared/providers/plan/planModel.sqlite';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { SQLITE_PLAN_ROOT } from '@shared/providers/sqlite/sqlitePlan';
import {
  cappedNodes,
  EXPLAIN_NODES_MAX,
  EXPLAIN_NOTES,
  explainPlanAnswer,
  planModelOfResult
} from '@sidecar/mcp/answers/explainAnswer';

/**
 * `query_explain`'s answer of a plan model: the cap at the nodes with the largest share and
 * their ancestors, the fields a plan does not give left out, and the notes of each engine.
 */

/** A node of a synthetic plan, with a share. */
function node(id: string, share: number | undefined, children: PlanNode[] = []): PlanNode {
  return {
    id,
    kind: `K${id}`,
    children,
    metrics: share === undefined ? {} : { share },
    conditions: [],
    extras: [],
    approximate: false
  };
}

/** A PostgreSQL fixture plan (`tests/fixtures/postgresql/plans`) as a result of a run. */
function postgresqlResult(name: string, explain?: SqlExplainRequest): SqlResult {
  const text =
    name === 'estimate'
      ? ESTIMATE_PLAN
      : readFileSync(
          join(process.cwd(), 'tests/fixtures/postgresql/plans', `${name}.json`),
          'utf8'
        );
  return {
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
}

/** A plan with no run: a typed `EXPLAIN (FORMAT JSON)` of a scan under a limit. */
const ESTIMATE_PLAN = JSON.stringify([
  {
    Plan: {
      'Node Type': 'Limit',
      'Total Cost': 2.5,
      'Plan Rows': 10,
      'Plan Width': 8,
      Plans: [
        {
          'Node Type': 'Seq Scan',
          'Parent Relationship': 'Outer',
          'Relation Name': 'items',
          Alias: 'items',
          'Total Cost': 20,
          'Plan Rows': 200,
          'Plan Width': 8
        }
      ]
    }
  }
]);

const ANALYZE: SqlExplainRequest = { mode: 'analyze', options: ['ANALYZE', 'BUFFERS'] };

describe('cappedNodes', () => {
  it('lists every node of a small plan root first, each with its parent', () => {
    const root = node('0', 0.1, [node('0.0', 0.5, [node('0.0.0', 0.2)]), node('0.1', 0.2)]);
    const { nodes, nodeCount, truncated } = cappedNodes(root);
    expect(nodes.map((n) => [n.id, n.parentId])).toEqual([
      ['0', undefined],
      ['0.0', '0'],
      ['0.0.0', '0.0'],
      ['0.1', '0']
    ]);
    expect(nodeCount).toBe(4);
    expect(truncated).toBe(false);
  });

  it('keeps the nodes with the largest share and their ancestors, in the plan order', () => {
    // 0 -> 0.0 -> 0.0.0 (0.6), and 0.1 (0.3), 0.2 (0.05), 0.3 (0.05).
    const root = node('0', 0, [
      node('0.0', 0, [node('0.0.0', 0.6)]),
      node('0.1', 0.3),
      node('0.2', 0.05),
      node('0.3', 0.05)
    ]);
    const { nodes, nodeCount, truncated } = cappedNodes(root, 2);
    expect(nodes.map((n) => n.id)).toEqual(['0', '0.0', '0.0.0', '0.1']);
    expect(nodeCount).toBe(6);
    expect(truncated).toBe(true);
  });

  it('ranks by the cost share when nothing ran, and keeps the plan order on a tie', () => {
    const cost = (id: string, costShare: number, children: PlanNode[] = []): PlanNode => ({
      ...node(id, undefined, children),
      metrics: { costShare }
    });
    const root = cost('0', 0, [cost('0.0', 0.2), cost('0.1', 0.2), cost('0.2', 0.6)]);
    expect(cappedNodes(root, 2).nodes.map((n) => n.id)).toEqual(['0', '0.0', '0.2']);
  });

  it(`cuts a long plan to ${EXPLAIN_NODES_MAX} nodes and their ancestors`, () => {
    // A chain of 80 nodes whose deepest 10 hold all the time: their 70 ancestors come too.
    let chain = node('0.x79', 0.1);
    for (let i = 78; i >= 0; i--) chain = node(`0.x${i}`, i >= 70 ? 0.1 : 0, [chain]);
    const wide = node('0', 0, [chain, ...Array.from({ length: 30 }, (_, i) => node(`0.w${i}`, 0))]);
    const { nodes, nodeCount, truncated } = cappedNodes(wide);
    expect(nodeCount).toBe(111);
    expect(truncated).toBe(true);
    // The 10 with time, then 40 more in plan order: every one of them is on the chain.
    expect(nodes).toHaveLength(81);
    expect(nodes.every((n) => !n.id.startsWith('0.w'))).toBe(true);
  });
});

describe('explainPlanAnswer', () => {
  it('leaves out each field the plan does not give', () => {
    const model: PlanModel = {
      summary: { engine: 'sqlite', mode: 'estimate', options: [], extras: [] },
      root: node('0', undefined)
    };
    const answer = explainPlanAnswer(model, 'estimate');
    expect(answer.nodes).toEqual([{ id: '0', kind: 'K0' }]);
    expect(answer.summary).toEqual({});
    expect(answer.findings).toEqual([]);
    expect(answer.truncated).toBeUndefined();
    expect(answer).toMatchObject({ version: 1, nodeCount: 1, units: { time: 'ms' } });
  });

  it("maps a PostgreSQL analyze: times, shares, rows, buffers, the estimate's error", () => {
    const model = planModelOfResult('postgresql', postgresqlResult('pg18-nestloop', ANALYZE));
    if (!model) throw new Error('no model');
    const answer = explainPlanAnswer(model, 'analyze');
    expect(answer).toMatchObject({
      engine: 'postgresql',
      mode: 'analyze',
      options: ['ANALYZE', 'BUFFERS'],
      notes: [EXPLAIN_NOTES.analyzed, EXPLAIN_NOTES.readOnly]
    });
    expect(answer.summary.executionMs).toBeGreaterThan(0);
    expect(answer.nodes[0]).toMatchObject({ id: '0', kind: 'Nested Loop', joinType: 'Inner' });
    const shares = answer.nodes.reduce((sum, n) => sum + (n.share ?? 0), 0);
    expect(shares).toBeCloseTo(1, 2);
    for (const n of answer.nodes) {
      expect(n.costShare).toBeUndefined();
      expect(n.rowsActual).toBeGreaterThanOrEqual(0);
      expect(n.misestimate?.direction).toMatch(/under|over|exact/);
    }
    expect(answer.nodes.some((n) => n.buffers !== undefined)).toBe(true);
  });

  it('maps a typed EXPLAIN: the mode and the options come from the plan', () => {
    const model = planModelOfResult('postgresql', postgresqlResult('estimate'));
    if (!model) throw new Error('no model');
    const answer = explainPlanAnswer(model, 'estimate');
    expect(answer).toMatchObject({ mode: 'estimate', notes: [EXPLAIN_NOTES.estimate] });
    expect(answer.nodes[0]?.costShare).toBeDefined();
    expect(answer.nodes[0]?.selfMs).toBeUndefined();
  });

  it("notes a data change's estimate when analyze was asked", () => {
    const model = planModelOfResult('postgresql', postgresqlResult('estimate'));
    if (!model) throw new Error('no model');
    expect(explainPlanAnswer(model, 'analyze').notes).toEqual([
      EXPLAIN_NOTES.writeNotRun,
      EXPLAIN_NOTES.estimate
    ]);
  });

  it('maps a ClickHouse plan: the granules and parts of a read, its index condition', () => {
    const plan: ClickhousePlanNode = {
      nodeType: 'Expression',
      description: 'Project names',
      indexes: [],
      children: [
        {
          nodeType: 'ReadFromMergeTree',
          description: 'db.events',
          indexes: [
            {
              type: 'PrimaryKey',
              keys: ['kind'],
              condition: "(kind in ['buy', 'buy'])",
              initialParts: 4,
              selectedParts: 1,
              initialGranules: 1256,
              selectedGranules: 3
            }
          ],
          children: []
        }
      ],
      estimate: { parts: 1, rows: 24_576, marks: 3 }
    };
    const answer = explainPlanAnswer(clickhousePlanModel(plan), 'estimate');
    expect(answer).toMatchObject({
      engine: 'clickhouse',
      mode: 'estimate',
      summary: { rowsToRead: 24_576 },
      notes: [EXPLAIN_NOTES.clickhouseEstimate]
    });
    expect(answer.nodes[1]).toMatchObject({
      parentId: '0',
      kind: 'ReadFromMergeTree',
      granules: { selected: 3, total: 1256 },
      parts: { selected: 1, total: 4 },
      conditions: [{ role: 'index', text: "(kind in ['buy', 'buy'])" }]
    });
  });

  it('maps a SQLite plan: steps and their tables, no numbers, and the Analyze note', () => {
    const model = sqlitePlanModel({
      nodeType: SQLITE_PLAN_ROOT,
      children: [{ nodeType: 'SEARCH o USING INDEX by_day (placed_at>?)', children: [] }]
    });
    const answer = explainPlanAnswer(model, 'analyze');
    expect(answer.nodes).toEqual([
      { id: '0', kind: SQLITE_PLAN_ROOT },
      {
        id: '0.0',
        parentId: '0',
        kind: 'SEARCH',
        relation: 'o',
        index: 'by_day',
        conditions: [{ role: 'index', label: 'Constraint', text: '(placed_at>?)' }]
      }
    ]);
    expect(answer.notes).toEqual([EXPLAIN_NOTES.sqliteAnalyze, EXPLAIN_NOTES.sqlite]);
  });

  it('gives each finding its rule, node, text and actions', () => {
    const model = sqlitePlanModel({
      nodeType: SQLITE_PLAN_ROOT,
      children: [{ nodeType: 'SEARCH c USING AUTOMATIC COVERING INDEX (region=?)', children: [] }]
    });
    const [finding] = explainPlanAnswer(model, 'estimate').findings;
    expect(finding).toMatchObject({
      ruleId: 'sq.automatic-index',
      type: 'warning',
      nodeId: '0.0',
      actions: [{ kind: 'ddl' }]
    });
    expect(Object.keys(finding ?? {})).not.toContain('weight');
  });

  it('names no table, column or condition of the plan in a note', () => {
    const model = planModelOfResult('postgresql', postgresqlResult('pg18-cte', ANALYZE));
    if (!model) throw new Error('no model');
    const answer = explainPlanAnswer(model, 'analyze', 3);
    expect(answer.truncated).toBe(true);
    const words = answer.nodes.flatMap((n) => [n.relation, n.index].filter(Boolean)) as string[];
    for (const note of answer.notes) {
      expect(Object.values(EXPLAIN_NOTES) as string[]).toContain(note);
      for (const word of words) expect(note).not.toContain(word);
    }
  });
});

describe('planModelOfResult', () => {
  it('answers null for a result that holds no plan, and for another engine', () => {
    const rows = postgresqlResult('pg18-nestloop');
    const plain = {
      ...rows,
      payload: { ...rows.payload, columns: [{ ...(rows.payload as any).columns[0], name: 'x' }] }
    } as SqlResult;
    expect(planModelOfResult('postgresql', plain)).toBeNull();
    expect(planModelOfResult('mongodb', rows)).toBeNull();
  });
});

describe('the statement names the tables of an index statement', () => {
  /** A SQLite Explain result of `SEARCH o ...` in a file that has `orders` and an unrelated `o`. */
  const sqliteResult = {
    version: 1,
    providerId: 'sqlite',
    operationId: 'op',
    requestDigest: 'd',
    status: 'success',
    executedAt: '2026-11-30T00:00:00.000Z',
    executionTimeMs: 1,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    command: 'EXPLAIN',
    tableStats: {
      stat1: false,
      tables: [
        { name: 'orders', stats: [] },
        { name: 'o', stats: [] }
      ]
    },
    payload: {
      kind: 'tabular',
      columns: ['id', 'parent', 'notused', 'detail'].map((name, ordinal) => ({
        id: `c${ordinal}`,
        ordinal,
        name,
        typeName: '',
        format: 'sqlite-text',
        category: 'other'
      })),
      rows: [['2', '0', '0', 'SEARCH o USING AUTOMATIC COVERING INDEX (status=?)']],
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  } as unknown as SqlResult;
  const sqlOf = (statement?: string) =>
    planModelOfResult('sqlite', sqliteResult, statement)?.findings?.find(
      (f) => f.ruleId === 'sq.automatic-index'
    )?.actions[0]?.sql;

  it("names the alias's table from the request's text, and nothing without it", () => {
    expect(sqlOf('SELECT * FROM orders AS o WHERE o.status = 1')).toBe(
      'CREATE INDEX orders_status_idx ON orders (status);'
    );
    expect(sqlOf()).toBeUndefined();
  });

  it('a PostgreSQL plan with no Schema names its table only as the statement does', () => {
    const plan = planModelOfResult(
      'postgresql',
      postgresqlResult('pg18-cte', ANALYZE),
      'SELECT * FROM lane_b'
    );
    expect(JSON.stringify(plan?.findings)).toContain('ON lane_b (a_id, id)');
    const none = planModelOfResult('postgresql', postgresqlResult('pg18-cte', ANALYZE));
    expect(JSON.stringify(none?.findings)).not.toContain('CREATE INDEX');
  });
});
