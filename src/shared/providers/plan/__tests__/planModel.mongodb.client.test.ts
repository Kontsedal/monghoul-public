/**
 * A MongoDB explain in the plan model, on real explain documents of MongoDB 7.0 and 8.0.
 */
import { MORE_STEPS, PLAN_DEPTH_MAX } from '@shared/providers/plan/planDepth';
import { countText } from '@shared/providers/plan/planFindings';
import { planModelNodes } from '@shared/providers/plan/planMath';
import { MONGODB_PIPELINE, type PlanNode } from '@shared/providers/plan/planModel';
import { mongodbPlanModel } from '@shared/providers/plan/planModel.mongodb';
import { explainFixture, findExplain, mongodbModel } from '@tests/helpers/client/mongodbFixtures';
import { describe, expect, it } from 'vitest';

/** A node's kind, collection and index, as one word, for a shape check. */
const shapeOf = (node: PlanNode): unknown => ({
  kind: node.kind,
  ...(node.relation ? { relation: node.relation } : {}),
  ...(node.index ? { index: node.index } : {}),
  ...(node.children.length > 0 ? { children: node.children.map(shapeOf) } : {})
});

describe('a find', () => {
  it('reads the classic plan of a collection scan with its numbers', () => {
    const model = mongodbModel('find-collscan-exec.7');
    expect(model.summary).toMatchObject({
      engine: 'mongodb',
      mode: 'analyze',
      options: ['executionStats'],
      rowsReturned: 286,
      rowsRead: 2000,
      keysRead: 0
    });
    expect(model.root).toMatchObject({
      kind: 'COLLSCAN',
      relation: 'shop.sales',
      description: 'Reads the collection with no index',
      metrics: { totalMs: 0, rowsActual: 286, rowsRead: 2000 }
    });
    expect(model.root.conditions).toEqual([
      { role: 'filter', label: 'Filter', text: '{"note":{"$eq":"x"}}' }
    ]);
  });

  it('names the index, its bounds and its key, and counts the keys it read', () => {
    const model = mongodbModel('find-ixscan-limit-exec.7');
    expect(shapeOf(model.root)).toEqual({
      kind: 'LIMIT',
      children: [
        {
          kind: 'FETCH',
          relation: 'shop.sales',
          children: [{ kind: 'IXSCAN', relation: 'shop.sales', index: 'region_1' }]
        }
      ]
    });
    const scan = model.root.children[0]?.children[0] as PlanNode;
    expect(scan.metrics).toMatchObject({ rowsActual: 5, keysRead: 5 });
    expect(scan.metrics.rowsRead).toBeUndefined();
    expect(scan.conditions).toEqual([
      { role: 'index', label: 'Bounds of region', text: '["eu", "eu"]' },
      { role: 'index', label: 'Key pattern', text: '{"region":1}' }
    ]);
    expect(scan.extras).toContainEqual({ group: 'Run', label: 'works', value: 5 });
    expect(scan.extras).toContainEqual({ group: 'Index', label: 'isMultiKey', value: 'no' });
  });

  it('gives a sort its memory, and the self time from the inclusive estimates', () => {
    const sort = mongodbModel('find-sort-exec.7').root;
    expect(sort.kind).toBe('SORT');
    expect(sort.metrics.memoryKb).toBeCloseTo(42168 / 1024, 5);
    expect(sort.conditions).toContainEqual({
      role: 'sort',
      label: 'Sort',
      text: '{"createdAt":-1}'
    });
    expect(sort.extras).toContainEqual({
      group: 'Sort',
      label: 'memLimit',
      value: 104857600,
      unit: 'bytes'
    });
    const timed = mongodbModel(
      findExplain({
        stage: 'SORT',
        executionTimeMillisEstimate: 30,
        nReturned: 40,
        inputStage: {
          stage: 'COLLSCAN',
          executionTimeMillisEstimate: 20,
          nReturned: 40,
          docsExamined: 900
        }
      })
    );
    expect(timed.root.metrics.selfMs).toBe(10);
    expect(timed.root.metrics.share).toBeCloseTo(1 / 3, 5);
    // Each time is the server's estimate, so each self time is marked approximate.
    expect(timed.root.approximate).toBe(true);
    expect(timed.root.children[0]?.approximate).toBe(true);
  });

  it('reads the slot-based plan, with the numbers of its operators by plan node', () => {
    const model = mongodbModel('find-ixscan-exec.8');
    expect(shapeOf(model.root)).toEqual({
      kind: 'FETCH',
      relation: 'shop.sales',
      children: [{ kind: 'IXSCAN', relation: 'shop.sales', index: 'region_1' }]
    });
    expect(model.root.metrics).toMatchObject({ rowsActual: 1, rowsRead: 1 });
    expect(model.root.children[0]?.metrics).toMatchObject({ rowsActual: 1, keysRead: 1 });
    expect(model.summary.extras).toContainEqual({
      group: 'Explain',
      label: 'Engine',
      value: 'slot-based (explainVersion 2)'
    });
  });

  it('has no numbers with queryPlanner, and says the verbosity', () => {
    const model = mongodbModel('find-collscan-planner.7');
    expect(model.summary).toMatchObject({ mode: 'estimate', options: ['queryPlanner'] });
    expect(model.summary.executionMs).toBeUndefined();
    expect(model.root.metrics).toEqual({});
  });

  it('reads a sharded plan: one row for each shard, its plan under it, on 7.0 and 8.0', () => {
    // Captured on clusters of two single-node shards; the shard key is a hashed _id.
    for (const [name, a, b] of [
      ['find-sharded-exec.8', 'sh8b', 'sh8a'],
      ['find-sharded-exec.7', 'sh7b', 'sh7a']
    ] as const) {
      const model = mongodbModel(name);
      expect(shapeOf(model.root)).toEqual({
        kind: 'SHARD_MERGE',
        children: [a, b].map((shard) => ({
          kind: `Shard ${shard}`,
          children: [
            { kind: 'SHARDING_FILTER', children: [{ kind: 'COLLSCAN', relation: 'shop.sales' }] }
          ]
        }))
      });
      expect(model.summary).toMatchObject({ rowsReturned: 572, rowsRead: 4000, keysRead: 0 });
      expect(model.root.children.map((shard) => shard.metrics.rowsActual)).toEqual([303, 269]);
      expect(model.root.children[0]?.extras).toContainEqual({
        group: 'Shard',
        label: 'connectionString',
        value: `${a}/xp-fix3-${a}:27018`
      });
    }
  });

  it('cuts a plan deeper than the model holds', () => {
    let stage: Record<string, unknown> = { stage: 'COLLSCAN' };
    for (let i = 0; i < PLAN_DEPTH_MAX + 5; i++) stage = { stage: 'LIMIT', inputStage: stage };
    const nodes = planModelNodes(mongodbModel(findExplain(stage)).root);
    expect(nodes.some((node) => node.kind === MORE_STEPS)).toBe(true);
  });

  it('is undefined for a document that is no MongoDB explain', () => {
    expect(mongodbPlanModel({ ok: 1 })).toBeUndefined();
    expect(mongodbPlanModel({ stages: ['x'] })).toBeUndefined();
  });
});

describe('an aggregate', () => {
  it('puts the stages at the top in their order, the $cursor plan under the $cursor', () => {
    const model = mongodbModel('agg-group-exec.7');
    expect(model.root.kind).toBe(MONGODB_PIPELINE);
    expect(shapeOf(model.root)).toEqual({
      kind: MONGODB_PIPELINE,
      children: [
        {
          kind: '$cursor',
          children: [
            {
              kind: 'PROJECTION_SIMPLE',
              children: [
                {
                  kind: 'FETCH',
                  relation: 'shop.sales',
                  children: [{ kind: 'IXSCAN', relation: 'shop.sales', index: 'region_1' }]
                }
              ]
            }
          ]
        },
        { kind: '$group' },
        { kind: '$sort' }
      ]
    });
    expect(model.root.children.map((stage) => stage.metrics.rowsActual)).toEqual([999, 2, 2]);
    expect(model.summary.rowsReturned).toBe(2);
    expect(model.root.children[1]?.conditions[0]?.role).toBe('group');
  });

  it('gives a later stage its part of the time, as each estimate holds the ones before', () => {
    const model = mongodbModel({
      explainVersion: '1',
      stages: [
        {
          $cursor: {
            queryPlanner: { namespace: 'shop.orders', winningPlan: { stage: 'COLLSCAN' } },
            executionStats: {
              nReturned: 900,
              executionTimeMillis: 30,
              totalDocsExamined: 900,
              totalKeysExamined: 0,
              executionStages: { stage: 'COLLSCAN', executionTimeMillisEstimate: 20 }
            }
          },
          nReturned: 900,
          executionTimeMillisEstimate: 25
        },
        { $group: { _id: '$a' }, nReturned: 9, executionTimeMillisEstimate: 70 },
        { $sort: { sortKey: { n: 1 } }, nReturned: 9, executionTimeMillisEstimate: 75 }
      ]
    });
    const [cursor, group, sort] = model.root.children as [PlanNode, PlanNode, PlanNode];
    expect([cursor.metrics.totalMs, group.metrics.totalMs, sort.metrics.totalMs]).toEqual([
      25, 45, 5
    ]);
    expect(cursor.metrics.selfMs).toBe(5);
    // The self times are 5, 20 (the COLLSCAN), 45 and 5: their sum, 75, is the base of a share.
    expect(cursor.children[0]?.metrics.selfMs).toBe(20);
    expect(group.metrics.share).toBeCloseTo(45 / 75, 5);
    expect(sort.metrics.share).toBeCloseTo(5 / 75, 5);
    // The $cursor's executionTimeMillis holds the stages that pull from it, so it is the
    // pipeline's elapsed time (B1: captured on 7.0 and 8.0, both engines).
    expect(model.summary.executionMs).toBe(30);
    expect(model.summary.extras.some((extra) => extra.label === 'Cursor time')).toBe(false);
    expect(group.extras).toContainEqual({
      group: 'Run',
      label: 'Time with the stages before it',
      value: 70,
      unit: 'ms'
    });
  });

  it('nests the branches of a $facet with their stages, which hold no time', () => {
    const facet = mongodbModel('agg-classic-exec.7').root.children[2] as PlanNode;
    expect(facet.kind).toBe('$facet');
    expect(
      facet.children.map((branch) => [branch.kind, branch.children.map((s) => s.kind)])
    ).toEqual([
      ['top', ['$internalFacetTeeConsumer', '$sort']],
      ['n', ['$internalFacetTeeConsumer', '$group', '$project']]
    ]);
    expect(
      planModelNodes(facet)
        .slice(1)
        .every((n) => n.metrics.totalMs === undefined)
    ).toBe(true);
    expect(facet.children[0]?.description).toBe('The $facet branch "top"');
  });

  it("counts the documents a $lookup examined in the readout's totals", () => {
    // The cursor examined 400 documents of sales, and the $lookup 240,000 of orders.
    expect(mongodbModel('agg-lookup-exec.7').summary).toMatchObject({
      rowsRead: 240_400,
      keysRead: 400
    });
    // The $cursor's executionTimeMillis, 2, holds the last stage's estimate of 1.
    expect(mongodbModel('agg-classic-exec.7').summary.executionMs).toBe(2);
  });

  it('names the collection a $lookup reads and counts what it examined', () => {
    const lookup = mongodbModel('agg-lookup-exec.7').root.children[1] as PlanNode;
    expect(lookup).toMatchObject({
      kind: '$lookup',
      relation: 'shop.orders',
      metrics: { rowsActual: 400, rowsRead: 240000, keysRead: 0 }
    });
    expect(lookup.conditions).toContainEqual({ role: 'join', label: 'Join', text: '_id = saleId' });
  });

  it('reads an aggregate the slot-based engine ran in the plan, with no stages', () => {
    const model = mongodbModel('agg-group-exec.8');
    expect(shapeOf(model.root)).toEqual({
      kind: 'SORT',
      children: [
        {
          kind: 'GROUP',
          children: [
            {
              kind: 'FETCH',
              relation: 'shop.sales',
              children: [{ kind: 'IXSCAN', relation: 'shop.sales', index: 'region_1' }]
            }
          ]
        }
      ]
    });
    expect(model.root.children[0]?.metrics.rowsActual).toBe(2);
  });

  it("keeps the plan of a $unionWith's $cursor, on the other collection, with no time", () => {
    const model = mongodbModel('agg-unionwith-exec.8');
    const union = model.root.children[1] as PlanNode;
    expect(shapeOf(union)).toEqual({
      kind: '$unionWith',
      relation: 'shop.orders',
      children: [
        {
          kind: 'pipeline',
          children: [
            {
              kind: '$cursor',
              children: [
                {
                  kind: 'PROJECTION_SIMPLE',
                  children: [{ kind: 'COLLSCAN', relation: 'shop.orders' }]
                }
              ]
            }
          ]
        }
      ]
    });
    const scan = planModelNodes(union).find((node) => node.kind === 'COLLSCAN') as PlanNode;
    expect(scan.metrics).toEqual({ rowsActual: 99, rowsRead: 600 });
    // The readout counts the union's reads: 50 documents of sales and 600 of orders.
    expect(model.summary).toMatchObject({ rowsRead: 650, keysRead: 50, rowsReturned: 149 });
  });

  it('reads a pipeline with no $cursor', () => {
    const model = mongodbModel('agg-collstats-exec.7');
    expect(model.root.children.map((stage) => stage.kind)).toEqual(['$collStats']);
    expect(model.findings).toEqual([]);
  });
});

describe('a sharded aggregate', () => {
  it("puts each shard's pipeline under the merge, and keeps the merger part as rows", () => {
    for (const [name, shardRow] of [
      [
        'agg-sharded-group-exec.7',
        { kind: 'Shard sh7b', children: [{ kind: '$cursor' }, { kind: '$group' }] }
      ],
      ['agg-sharded-group-exec.8', { kind: 'Shard sh8a', children: [{ kind: 'GROUP' }] }]
    ] as const) {
      const model = mongodbModel(name);
      const kinds = model.root.children.map((stage) => stage.kind);
      expect(kinds).toEqual(['$mergeCursors', '$group', '$sort']);
      const merge = model.root.children[0] as PlanNode;
      expect(merge.children).toHaveLength(2);
      const first = merge.children[0] as PlanNode;
      expect({
        kind: first.kind,
        children: first.children.map((stage) => ({ kind: stage.kind }))
      }).toEqual(shardRow);
      // Every stage under a shard names the shard's collection.
      const reads = planModelNodes(merge).filter((node) => node.kind === 'FETCH');
      expect(reads.map((node) => node.relation)).toEqual(['shop.sales', 'shop.sales']);
      // The merge returns no count the server measured, so the readout has no Returned.
      expect(model.summary.rowsReturned).toBeUndefined();
      expect(model.summary.rowsRead).toBe(3900);
    }
  });

  it('gives a shard row no time of its own: its elapsed time is an extra, and the stages hold the shares', () => {
    const merge = mongodbModel('agg-sharded-group-exec.8').root.children[0] as PlanNode;
    expect(merge.children.map((shard) => shard.metrics.totalMs)).toEqual([undefined, undefined]);
    expect(merge.children[0]?.extras).toContainEqual({
      group: 'Shard',
      label: 'Elapsed on the shard',
      value: 3,
      unit: 'ms'
    });
    // A 7.0 shard's pipeline is its own sequence: its $group holds its part, 2 less 2. The shard's
    // elapsed time is its $cursor's executionTimeMillis, which holds the $group.
    const seven = mongodbModel('agg-sharded-group-exec.7').root.children[0] as PlanNode;
    const shard = seven.children[0] as PlanNode;
    expect(shard.metrics.totalMs).toBeUndefined();
    expect(shard.children.map((stage) => stage.metrics.totalMs)).toEqual([2, 0]);
    // The shares are the stages': no shard row and no merge row takes one.
    for (const name of ['agg-sharded-group-exec.8', 'find-sharded-exec.8']) {
      const nodes = planModelNodes(mongodbModel(name).root);
      const rows = nodes.filter(
        (node) => node.kind.startsWith('Shard ') || node.kind === 'SHARD_MERGE'
      );
      expect(rows.every((node) => node.metrics.share === undefined)).toBe(true);
    }
    const find = mongodbModel('find-sharded-exec.8').root;
    expect(find.extras).toContainEqual({
      group: 'Shard',
      label: 'Elapsed with the merge',
      value: 1,
      unit: 'ms'
    });
  });

  it("gives the merger part's rows their short phrase: the readout says they have no numbers", () => {
    // The readout's merge sentence says it one time for the plan.
    const model = mongodbModel('agg-sharded-group-exec.8');
    expect(model.root.children.map((row) => row.description)).toEqual([
      'Joins the documents of each shard',
      'Groups the documents',
      'Sorts the documents'
    ]);
  });

  it('draws an aggregate routed whole to one shard as that shard, with no merge row', () => {
    // MongoDB 8.0.15, a two-shard cluster: $match on the whole shard key, then $group.
    const model = mongodbModel('agg-one-shard-exec.8');
    expect(model.root.children.map((row) => row.kind)).toEqual(['Shard sh8a']);
    const shard = model.root.children[0] as PlanNode;
    expect(shard.children[0]?.kind).toBe('GROUP');
    expect(planModelNodes(model.root).some((node) => node.kind === '$mergeCursors')).toBe(false);
  });

  it('reads the merger part with no numbers at queryPlanner too', () => {
    const model = mongodbModel('agg-sharded-group-planner.8');
    expect(model.summary.mode).toBe('estimate');
    expect(model.root.children.map((stage) => stage.kind)).toEqual([
      '$mergeCursors',
      '$group',
      '$sort'
    ]);
  });
});

describe('the counters of a count and of a write', () => {
  const run = (name: string) =>
    Object.fromEntries(
      mongodbModel(name)
        .summary.extras.filter((extra) => extra.group === 'Run')
        .map((extra) => [extra.label, extra.value])
    );

  it('keeps what a count counted and what a write would change, on 7.0 and 8.0', () => {
    for (const v of ['7', '8']) {
      expect(run(`cmd-count-exec.${v}`)).toEqual({ Counted: 572 });
      expect(run(`cmd-update-exec.${v}`)).toEqual({
        Matched: 19,
        'Would modify': 19,
        'Would upsert': 0
      });
      expect(run(`cmd-upsert-exec.${v}`)).toMatchObject({ 'Would upsert': 1 });
      expect(run(`cmd-delete-exec.${v}`)).toEqual({ 'Would delete': 15 });
      expect(run(`cmd-findandmodify-exec.${v}`)).toEqual({
        Matched: 1,
        'Would modify': 1,
        'Would upsert': 0
      });
      expect(run(`cmd-distinct-exec.${v}`)).toEqual({});
    }
    const count = mongodbModel('cmd-count-exec.8').root;
    expect(count.extras).toContainEqual({ group: 'Run', label: 'nCounted', value: 572 });
    const update = mongodbModel('cmd-update-exec.8').root;
    expect(update.extras).toContainEqual({ group: 'Write', label: 'nWouldModify', value: 19 });
  });
});

describe("an aggregate's elapsed time, with a heavy late stage", () => {
  // A cheap indexed $match, then a $group, a $facet or a $lookup over 140,000 documents,
  // captured on 7.0.30 and 8.0.15 on the classic (c) and the slot-based (s) engine.
  const captures = [
    'agg-heavy-group-exec.7c',
    'agg-heavy-group-exec.8c',
    'agg-heavy-facet-exec.7c',
    'agg-heavy-facet-exec.7s',
    'agg-heavy-facet-exec.8c',
    'agg-heavy-facet-exec.8s',
    'agg-heavy-lookup-exec.7c',
    'agg-heavy-lookup-exec.7s',
    'agg-heavy-lookup-exec.8c',
    'agg-heavy-lookup-exec.8s'
  ];

  it("takes the $cursor's executionTimeMillis as the time, as it holds the later stages", () => {
    for (const name of captures) {
      const model = mongodbModel(name);
      const stages = model.root.children;
      const last = stages[stages.length - 1] as PlanNode;
      const lastWith = last.extras.find((extra) => extra.label === 'Time with the stages before it')
        ?.value as number;
      // The elapsed time is at least the last stage's inclusive estimate, to 1 ms of rounding.
      expect(model.summary.executionMs, name).toBeGreaterThanOrEqual(lastWith - 1);
      expect(lastWith, name).toBeGreaterThan(50);
    }
  });

  it("splits the time by the stages' inclusive estimates, with real times", () => {
    const model = mongodbModel('agg-heavy-group-exec.7c');
    const [cursor, group] = model.root.children as [PlanNode, PlanNode];
    expect(group.kind).toBe('$group');
    // $cursor 119 ms inclusive, $group 127: the group's own part is 8 ms. Reading the 140,000
    // documents is the cost, and the elapsed time, 132 ms, holds both.
    expect(cursor.metrics.totalMs).toBe(119);
    expect(group.metrics.totalMs).toBe(8);
    expect(model.summary.executionMs).toBe(132);
  });

  it('reads a pipeline the slot-based engine ran whole by its own elapsed time', () => {
    for (const name of ['agg-heavy-group-exec.7s', 'agg-heavy-group-exec.8s']) {
      const model = mongodbModel(name);
      expect(model.root.kind, name).toBe('GROUP');
      expect(model.summary.executionMs, name).toBeGreaterThan(50);
    }
  });
});

describe('the rejected plans', () => {
  it('lists each rejected plan as a small tree with no numbers at executionStats', () => {
    const [rejected] = mongodbModel('find-rejected-exec.7').rejected ?? [];
    expect(shapeOf(rejected?.root as PlanNode)).toEqual({
      kind: 'FETCH',
      relation: 'shop.sales',
      children: [{ kind: 'IXSCAN', relation: 'shop.sales', index: 'region_1' }]
    });
    expect(rejected?.trial).toBeUndefined();
  });

  it('matches each trial of allPlansExecution with its plan, on both engines', () => {
    for (const name of ['find-rejected-all.7', 'find-rejected-all.8']) {
      const model = mongodbModel(name);
      expect(model.summary.options).toEqual(['allPlansExecution']);
      const [rejected] = model.rejected ?? [];
      expect(rejected?.trial).toEqual({
        executionMs: 0,
        rowsReturned: 0,
        rowsRead: 202,
        keysRead: 202,
        score: 1.0002
      });
      expect(rejected?.root.metrics.rowsActual).toBe(0);
    }
  });

  it("keeps each shard's rejected plans with the shard's name and trial", () => {
    for (const [name, shards] of [
      ['find-sharded-all.8', ['sh8b', 'sh8a']],
      ['find-sharded-all.7', ['sh7a', 'sh7b']]
    ] as const) {
      const rejected = mongodbModel(name).rejected ?? [];
      expect(rejected.map((plan) => plan.shard)).toEqual(shards);
      for (const plan of rejected) {
        expect(plan.trial?.rowsReturned).toBe(0);
        expect(planModelNodes(plan.root).some((node) => node.index === 'region_1')).toBe(true);
      }
    }
  });

  it('has none for a plan with one candidate', () => {
    expect(mongodbModel('find-collscan-exec.7').rejected).toBeUndefined();
  });

  it('reads a long number as the sidecar sends it', () => {
    const doc = explainFixture('find-collscan-exec.7');
    const stats = doc['executionStats'] as Record<string, unknown>;
    stats['totalDocsExamined'] = { $numberLong: '5000000000' };
    expect(mongodbModel(doc).summary.rowsRead).toBe(5_000_000_000);
  });

  it('reads a long number above 2^53 as a number the view marks approximate', () => {
    const doc = explainFixture('find-collscan-exec.7');
    const stats = doc['executionStats'] as Record<string, unknown>;
    stats['totalDocsExamined'] = { $numberLong: '9007199254740993' };
    const read = mongodbModel(doc).summary.rowsRead as number;
    expect(Number.isSafeInteger(read)).toBe(false);
    expect(countText(read)).toBe('about 9.0e15');
  });
});
