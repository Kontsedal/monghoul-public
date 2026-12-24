import type { ClickhousePlanNode } from '@shared/providers/clickhouse/clickhousePlan';
import { clickhousePlanModel } from '@shared/providers/plan/planModel.clickhouse';
import { describe, expect, it } from 'vitest';

/** A ClickHouse plan in the plan model: granules and parts, the index conditions. */

const READ: ClickhousePlanNode = {
  nodeType: 'ReadFromMergeTree',
  description: 'db.events',
  indexes: [
    { type: 'MinMax', condition: 'true', initialGranules: 1256, selectedGranules: 1256 },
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
};

const PLAN: ClickhousePlanNode = {
  nodeType: 'Expression',
  description: 'Project names',
  indexes: [],
  children: [
    { nodeType: 'Sorting', description: 'Sorting for ORDER BY', indexes: [], children: [READ] }
  ],
  estimate: { parts: 1, rows: 24_576, marks: 3 }
};

describe('clickhousePlanModel', () => {
  it('is an estimate with its rows to read', () => {
    const { summary } = clickhousePlanModel(PLAN);
    expect(summary).toMatchObject({
      engine: 'clickhouse',
      mode: 'estimate',
      options: [],
      rowsToRead: 24_576
    });
    expect(summary.rowsEstimated).toBeUndefined();
    expect(summary.extras.map((extra) => [extra.label, extra.value])).toEqual([
      ['Parts to read', 1],
      ['Granules to read', 3]
    ]);
    const { estimate: _none, ...bare } = PLAN;
    expect(clickhousePlanModel(bare).summary.rowsToRead).toBeUndefined();
  });

  it("gives a read its table, its granules and parts, and each index's condition", () => {
    const { root } = clickhousePlanModel(PLAN);
    expect(root).toMatchObject({ id: '0', kind: 'Expression', description: 'Project names' });
    const read = root.children[0]?.children[0];
    expect(read).toMatchObject({
      id: '0.0.0',
      kind: 'ReadFromMergeTree',
      relation: 'db.events',
      metrics: { granules: { selected: 3, total: 1256 }, parts: { selected: 1, total: 4 } }
    });
    expect(read?.description).toBeUndefined();
    // A `true` condition prunes nothing and is no condition.
    expect(read?.conditions).toEqual([
      { role: 'index', label: 'PrimaryKey (kind)', text: "(kind in ['buy', 'buy'])" }
    ]);
    expect(read?.extras.map((extra) => extra.label)).toEqual(['MinMax', 'PrimaryKey (kind)']);
  });
});

describe("the read's facts for the node panel", () => {
  it("names a skip index's type, the key's search, a Statistics index and each projection", () => {
    const read: ClickhousePlanNode = {
      nodeType: 'ReadFromMergeTree',
      description: 'db.events',
      indexes: [
        { type: 'Statistics', keys: ['kind'], condition: '(kind = 1)' },
        {
          type: 'PrimaryKey',
          keys: ['kind'],
          condition: '(kind = 1)',
          searchAlgorithm: 'binary search'
        },
        { type: 'Skip', name: 'tags_bf', description: 'bloom_filter GRANULARITY 1', keys: ['tags'] }
      ],
      projections: [
        {
          name: 'by_user',
          description: 'Projection has been analyzed',
          condition: '(user_id = 5)',
          searchAlgorithm: 'binary search',
          selectedParts: 2,
          selectedMarks: 3,
          filteredParts: 4
        },
        { name: 'bare' }
      ],
      children: []
    };
    const extras = clickhousePlanModel(read).root.extras.map((e) => [e.group, e.label, e.value]);
    expect(extras).toEqual([
      ['Indexes', 'Statistics (kind)', 'no counts · (kind = 1)'],
      ['Indexes', 'PrimaryKey (kind)', 'no counts · (kind = 1)'],
      ['Indexes', 'PrimaryKey (kind), search', 'binary search'],
      ['Indexes', 'Skip tags_bf (tags)', 'no counts'],
      ['Indexes', 'Skip tags_bf (tags), type', 'bloom_filter GRANULARITY 1'],
      ['Projections', 'by_user', '2 parts, 3 marks, 4 parts ruled out · (user_id = 5)'],
      ['Projections', 'by_user, type', 'Projection has been analyzed'],
      ['Projections', 'by_user, search', 'binary search'],
      ['Projections', 'bare', 'no counts']
    ]);
  });

  it("gives a read's order, its prewhere and a step's sort", () => {
    const read: ClickhousePlanNode = {
      nodeType: 'ReadFromMergeTree',
      description: 'db.events',
      indexes: [],
      readType: 'InReverseOrder',
      prewhere: 'equals(kind, 1)',
      sort: {
        prefix: [{ column: 'ts', ascending: false }],
        result: [
          { column: 'ts', ascending: false },
          { column: 'user_id', ascending: true, withFill: true }
        ]
      },
      children: []
    };
    const { root } = clickhousePlanModel(read);
    expect(root.conditions).toEqual([
      { role: 'filter', label: 'Prewhere', text: 'equals(kind, 1)' },
      { role: 'sort', label: 'Sorted input', text: 'ts DESC' },
      { role: 'sort', label: 'Result sort', text: 'ts DESC, user_id WITH FILL' }
    ]);
    expect(root.extras).toContainEqual({
      group: 'Read',
      label: 'Order',
      value: 'the reverse order of the sorting key'
    });
  });
});

describe('clickhousePlanModel of EXPLAIN ANALYZE', () => {
  const ANALYZED: ClickhousePlanNode = {
    nodeType: 'Expression',
    indexes: [],
    request: { mode: 'analyze', options: ['ANALYZE'] },
    analyze: { timeMs: 38.78, planningMs: 12.55, executionMs: 26.23, readRows: 352_260 },
    runtime: { rowsIn: 5, rowsOut: 5, timeMs: 1, timeShare: 1, stages: [] },
    children: [
      {
        nodeType: 'Limit',
        indexes: [],
        runtime: { rowsIn: 10, rowsOut: 5, stages: [] },
        children: [
          {
            ...READ,
            runtime: {
              rowsIn: 2_000,
              rowsOut: 10,
              bytesIn: 32_000,
              timeMs: 9,
              timeShare: 90,
              stages: [{ timeMs: 9, share: 90, parallelism: 3.2, threads: 4 }]
            }
          }
        ]
      }
    ]
  };

  it('is an analyze with the query summary and the rows the root returned', () => {
    const { summary } = clickhousePlanModel(ANALYZED);
    expect(summary).toMatchObject({
      engine: 'clickhouse',
      mode: 'analyze',
      options: ['ANALYZE'],
      executionMs: 26.23,
      planningMs: 12.55,
      rowsReturned: 5
    });
    expect(summary.extras).toContainEqual({ group: 'Run', label: 'Rows read', value: 352_260 });
  });

  it('gives each step its own time as its self time, and its rows in and out', () => {
    const { root } = clickhousePlanModel(ANALYZED);
    const limit = root.children[0]!;
    const read = limit.children[0]!;
    // The time of a node holds the nodes under it; the self time is the step's own.
    expect(root.metrics).toMatchObject({ totalMs: 10, selfMs: 1, rowsActual: 5 });
    expect(limit.metrics).toMatchObject({ totalMs: 9, selfMs: 0, rowsActual: 5 });
    expect(read.metrics).toMatchObject({
      totalMs: 9,
      selfMs: 9,
      rowsActual: 10,
      rowsRead: 2_000,
      bytesRead: 32_000
    });
    expect(read.metrics.share).toBeCloseTo(0.9, 6);
    // The server rounds what it measured: a measured step is approximate.
    expect([root.approximate, read.approximate]).toEqual([true, true]);
    expect(
      read.extras.filter((extra) => extra.group === 'Run').map((extra) => extra.label)
    ).toEqual(['Rows in', 'Rows out', 'Bytes in', 'Time']);
    // A plan with no runtime has no time.
    expect(clickhousePlanModel(PLAN).root.metrics.totalMs).toBeUndefined();
  });
});

describe('a read of EXPLAIN ANALYZE', () => {
  it('gives no rows read when the server counts no input for the read step', () => {
    const read: ClickhousePlanNode = {
      nodeType: 'ReadFromMergeTree',
      description: 'fixture.t',
      indexes: [],
      runtime: { rowsIn: 0, rowsOut: 26, bytesIn: 0, bytesOut: 208, timeMs: 6.74, stages: [] },
      children: []
    };
    const { metrics } = clickhousePlanModel(read).root;
    expect(metrics.rowsRead).toBeUndefined();
    expect(metrics.bytesRead).toBeUndefined();
    expect(metrics.rowsActual).toBe(26);
  });
});
