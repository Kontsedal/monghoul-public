/**
 * The rules of a MongoDB plan: the Explain view's insights with their thresholds, as findings on
 * the stage they are about. The cases read real explain documents where a test server gives the
 * shape, and a small document where a threshold needs exact numbers.
 */
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import { explainFixture, findExplain, mongodbModel } from '@tests/helpers/client/mongodbFixtures';
import { describe, expect, it } from 'vitest';

const rulesOf = (doc: string | Record<string, unknown>) =>
  (mongodbModel(doc).findings ?? []).map((f) => [f.type, f.ruleId, f.nodeId]);

const findingOf = (doc: string | Record<string, unknown>, ruleId: string): PlanFinding => {
  const finding = (mongodbModel(doc).findings ?? []).find((f) => f.ruleId === ruleId);
  if (!finding) throw new Error(`no ${ruleId}`);
  return finding;
};

/** A COLLSCAN that examined `examined` documents and kept `kept`. */
const scan = (examined: number, kept: number) =>
  findExplain({
    stage: 'COLLSCAN',
    filter: { status: { $eq: 'x' } },
    nReturned: kept,
    docsExamined: examined
  });

describe('a collection scan', () => {
  it('says what it examined and returned, and offers the index', () => {
    const finding = findingOf('find-collscan-exec.7', 'mg.collscan');
    expect(finding).toMatchObject({
      // 286 of 2,000 is 14%: waste, but not under the low-yield threshold of 10%.
      type: 'info',
      nodeId: '0',
      title: 'COLLSCAN examined 2,000 documents of shop.sales and returned 286',
      // The title gives both counts, so the body gives the cause only.
      text: 'No index of the collection serves the filter.'
    });
    // No time to weigh by: the part of the examined documents it did not keep.
    expect(finding.weight).toBeCloseTo(1 - 286 / 2000, 5);
    expect(finding.actions[0]?.createIndex).toMatchObject({
      collection: 'sales',
      keys: { note: 1 }
    });
  });

  it('is a warning only with measured waste under the low-yield threshold', () => {
    expect(findingOf(scan(10_000, 50), 'mg.collscan').type).toBe('warning');
    expect(findingOf(scan(10_000, 5_000), 'mg.collscan').type).toBe('info');
    expect(findingOf(scan(100, 1), 'mg.collscan').type).toBe('info');
  });

  it('is a note with queryPlanner, which gives no numbers', () => {
    expect(findingOf('find-collscan-planner.7', 'mg.collscan')).toMatchObject({
      type: 'info',
      title: 'COLLSCAN reads shop.sales with no index',
      text: 'No index of the collection serves the filter. Execution statistics were not requested, so the documents it examines are not known.'
    });
  });

  it('says the query asked for the scan with a $natural hint, which examined one document', () => {
    // MongoDB 8.0: find({}).hint({$natural: 1}).limit(1).
    const finding = findingOf('find-natural-limit-exec.8', 'mg.collscan');
    expect(finding).toMatchObject({
      type: 'info',
      title: 'COLLSCAN examined 1 document of shop.sales and returned 1',
      text: 'The query asked for a collection scan with a $natural hint.',
      actions: []
    });
  });

  it('says the planner chose the scan when a rejected plan reads an index', () => {
    const doc = findExplain({
      stage: 'COLLSCAN',
      filter: { a: { $eq: 1 } },
      nReturned: 10,
      docsExamined: 100_000
    });
    (doc['queryPlanner'] as Record<string, unknown>)['rejectedPlans'] = [
      { stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'a_1' } }
    ];
    expect(findingOf(doc, 'mg.collscan').text).toBe(
      'The planner chose the scan over a candidate plan that reads an index.'
    );
  });

  it('keeps the success off the plan', () => {
    expect(rulesOf('find-collscan-exec.7').map(([, rule]) => rule)).not.toContain('mg.index-used');
  });
});

/** A FETCH that examined `examined` documents an index scan found and kept `kept`. */
const fetch = (examined: number, kept: number) =>
  findExplain({
    stage: 'FETCH',
    filter: { status: { $eq: 'x' } },
    nReturned: kept,
    docsExamined: examined,
    inputStage: {
      stage: 'IXSCAN',
      keyPattern: { region: 1 },
      indexName: 'region_1',
      nReturned: examined,
      keysExamined: examined
    }
  });

describe('what a read kept of what it examined', () => {
  it('is a warning under 10% of more than 100, and a note under half of more than 50', () => {
    expect(rulesOf(fetch(1000, 99))).toContainEqual(['warning', 'mg.low-efficiency', '0']);
    expect(rulesOf(fetch(100, 1))).not.toContainEqual(['warning', 'mg.low-efficiency', '0']);
    expect(rulesOf(fetch(100, 1))).toContainEqual(['info', 'mg.moderate-efficiency', '0']);
    expect(rulesOf(fetch(1000, 100))).toContainEqual(['info', 'mg.moderate-efficiency', '0']);
    expect(rulesOf(fetch(50, 1)).map(([, rule]) => rule)).not.toContain('mg.moderate-efficiency');
    expect(rulesOf(fetch(1000, 500)).map(([, rule]) => rule)).not.toContain(
      'mg.moderate-efficiency'
    );
  });

  it('says the counts and the share', () => {
    expect(findingOf(fetch(921003, 22), 'mg.low-efficiency')).toMatchObject({
      title: 'FETCH kept 22 of 921,003 documents it examined',
      text: 'That is under 1% of what it read from testdb.items.'
    });
  });

  it('is no second finding on a COLLSCAN: its own finding gives what it examined and kept', () => {
    for (const [examined, kept] of [
      [1000, 99],
      [1000, 100],
      [921003, 22]
    ] as const) {
      const rules = rulesOf(scan(examined, kept)).map(([, rule]) => rule);
      expect(rules).toContain('mg.collscan');
      expect(rules).not.toContain('mg.low-efficiency');
      expect(rules).not.toContain('mg.moderate-efficiency');
    }
  });

  it('reads the FETCH that filtered after the index', () => {
    expect(rulesOf('find-rejected-exec.7')).toContainEqual(['info', 'mg.moderate-efficiency', '0']);
  });
});

describe('a sort in memory', () => {
  it('is a warning with the documents it sorted and their size', () => {
    expect(findingOf('find-sort-exec.7', 'mg.in-memory-sort')).toMatchObject({
      nodeId: '0',
      title: 'SORT sorted 286 documents in memory',
      text: 'The sort held 41.2 kB in memory, because no index gives their order.'
    });
  });

  it('is no finding when the sort measured no input', () => {
    const sort = (input: number) =>
      findExplain({
        stage: 'SORT',
        sortPattern: { placedAt: -1 },
        nReturned: input,
        inputStage: { stage: 'COLLSCAN', nReturned: input, docsExamined: input }
      });
    const rules = (input: number) => rulesOf(sort(input)).map(([, rule]) => rule);
    expect(rules(40)).toContain('mg.in-memory-sort');
    expect(rules(0)).not.toContain('mg.in-memory-sort');
  });

  it('is no warning for a SORT of groups, which no index serves', () => {
    expect(rulesOf('agg-group-exec.8').map(([, rule]) => rule)).not.toContain('mg.in-memory-sort');
  });
});

describe('the index the plan reads', () => {
  it('is the good sign when no finding is a warning', () => {
    expect(findingOf('find-ixscan-limit-exec.7', 'mg.index-used')).toMatchObject({
      type: 'success',
      nodeId: '0.0.0',
      title: 'The plan reads the index region_1',
      // Only that it reads through the index: no claim it reads fewer documents.
      text: ''
    });
    expect(findingOf('find-idhack-exec.7', 'mg.index-used').title).toBe(
      'The plan finds the document by its _id'
    );
  });

  it('notes a scan that read more than ten keys a document', () => {
    const keys = (read: number, returned: number) =>
      findExplain({
        stage: 'FETCH',
        nReturned: returned,
        docsExamined: returned,
        inputStage: { stage: 'IXSCAN', indexName: 'a_1', nReturned: read, keysExamined: read }
      });
    expect(rulesOf(keys(1100, 100))).toContainEqual(['info', 'mg.key-ratio', '0.0']);
    expect(rulesOf(keys(1000, 100)).map(([, rule]) => rule)).not.toContain('mg.key-ratio');
    expect(rulesOf(keys(100, 1)).map(([, rule]) => rule)).not.toContain('mg.key-ratio');
  });
});

describe('an aggregate', () => {
  it('notes a $group that kept under 5% of more than 100 documents, on both engines', () => {
    expect(findingOf('agg-group-exec.7', 'mg.group-reduction')).toMatchObject({
      nodeId: '0.1',
      title: '$group made 999 documents into 2 groups'
    });
    expect(findingOf('agg-group-exec.8', 'mg.group-reduction')).toMatchObject({
      nodeId: '0.0',
      title: 'GROUP made 999 documents into 2 groups'
    });
  });

  it('warns of a $lookup that scanned the other collection, with the index it needs', () => {
    expect(findingOf('agg-lookup-exec.7', 'mg.lookup-scan')).toMatchObject({
      type: 'warning',
      nodeId: '0.1',
      title: '$lookup scanned orders 400 times',
      text: 'It read 240,000 documents in all, because no index serves saleId.'
    });
  });

  it('warns of a stage that wrote to disk', () => {
    const doc = {
      explainVersion: '1',
      stages: [
        { $cursor: { queryPlanner: { namespace: 'shop.o', winningPlan: { stage: 'COLLSCAN' } } } },
        {
          $sort: { sortKey: { total: -1 } },
          usedDisk: true,
          spilledDataStorageSize: 3 * 1024 * 1024,
          nReturned: 240,
          executionTimeMillisEstimate: 96
        }
      ]
    };
    expect(findingOf(doc, 'mg.disk-spill')).toMatchObject({
      nodeId: '0.1',
      title: '$sort wrote to disk',
      text: '$sort did not fit in memory and wrote 3.0 MB to disk, which is slower.'
    });
  });

  it('notes a sort of more than 1,000 groups with no $limit after it', () => {
    const doc = (limit: boolean) => ({
      explainVersion: '1',
      stages: [
        { $cursor: { queryPlanner: { namespace: 'shop.o', winningPlan: { stage: 'COLLSCAN' } } } },
        { $group: { _id: '$k' }, nReturned: 1500, executionTimeMillisEstimate: 5 },
        { $sort: { sortKey: { n: -1 } }, nReturned: 1500, executionTimeMillisEstimate: 6 },
        ...(limit ? [{ $limit: 5, nReturned: 5, executionTimeMillisEstimate: 6 }] : [])
      ]
    });
    expect(rulesOf(doc(false))).toContainEqual(['info', 'mg.sort-no-limit', '0.2']);
    expect(rulesOf(doc(true)).map(([, rule]) => rule)).not.toContain('mg.sort-no-limit');
  });

  it('notes a pipeline that returned under 20% of what its $cursor read', () => {
    expect(findingOf('agg-unwind-exec.7', 'mg.pipeline-reduction').title).toBe(
      'The pipeline made 1,000 documents into 5'
    );
  });

  it('notes Atlas Search, and warns when it is not the first stage', () => {
    const doc = (first: boolean) => ({
      explainVersion: '1',
      stages: [
        ...(first ? [] : [{ $match: { a: 1 } }]),
        { $search: { text: { query: 'x', path: 'a' } } },
        { $limit: 5 }
      ]
    });
    expect(rulesOf(doc(true)).map(([, rule]) => rule)).toEqual(['mg.atlas-search']);
    expect(rulesOf(doc(false))).toContainEqual(['warning', 'mg.search-not-first', '0.1']);
  });
});

describe('the order of the findings', () => {
  it('puts the larger weight first, then the order of the plan', () => {
    // No stage of the shards has a time over 0 ms, so each weighs as the part it did not keep:
    // sh8a kept 269 of 1,982 (13.6%), sh8b 303 of 2,018 (15.0%).
    const findings = mongodbModel('find-sharded-exec.8').findings ?? [];
    expect(findings.map((f) => [f.ruleId, f.nodeId])).toEqual([
      ['mg.collscan', '0.1.0.0'],
      ['mg.collscan', '0.0.0.0']
    ]);
  });
});

describe('a sharded plan (captured on two-shard clusters of 7.0 and 8.0)', () => {
  it('names the shard in the title of a finding under a shard, so no two titles are one', () => {
    for (const [name, a, b] of [
      ['find-sharded-exec.8', 'sh8b', 'sh8a'],
      ['find-sharded-exec.7', 'sh7b', 'sh7a']
    ] as const) {
      const findings = mongodbModel(name).findings ?? [];
      expect(findings.map((f) => f.title)).toEqual([
        `COLLSCAN examined 1,982 documents of shop.sales and returned 269 on ${b}`,
        `COLLSCAN examined 2,018 documents of shop.sales and returned 303 on ${a}`
      ]);
      // Each shard reads the same collection, so each offers the same index.
      expect(findings.map((f) => f.actions[0]?.createIndex)).toMatchObject([
        { collection: 'sales', keys: { note: 1 } },
        { collection: 'sales', keys: { note: 1 } }
      ]);
    }
  });

  it("notes each shard's $group of a sharded aggregate, on 7.0's pipeline and 8.0's plan", () => {
    const titles = (name: string) =>
      (mongodbModel(name).findings ?? [])
        .filter((f) => f.ruleId === 'mg.group-reduction')
        .map((f) => f.title);
    expect(titles('agg-sharded-group-exec.7')).toEqual([
      '$group made 1,965 documents into 2 groups on sh7b',
      '$group made 1,935 documents into 2 groups on sh7a'
    ]);
    expect(titles('agg-sharded-group-exec.8')).toEqual([
      'GROUP made 1,935 documents into 2 groups on sh8a',
      'GROUP made 1,965 documents into 2 groups on sh8b'
    ]);
  });
});

describe('a $unionWith', () => {
  it("finds the scan of the other collection in its $cursor's plan, and offers that collection's index", () => {
    // MongoDB 8.0: sales $match, then $unionWith orders with a $match on total.
    const finding = findingOf('agg-unionwith-exec.8', 'mg.collscan');
    expect(finding.title).toBe('COLLSCAN examined 600 documents of shop.orders and returned 99');
    expect(finding.actions[0]?.createIndex).toMatchObject({
      collection: 'orders',
      keys: { total: 1 }
    });
  });
});

describe("MongoDB 8's optimized $lookup and $unwind", () => {
  it('reads EQ_LOOKUP_UNWIND as a join of the other collection, with its index', () => {
    // Captured on 8.0.15 with internalQueryFrameworkControl trySbeEngine: the default
    // (trySbeRestricted) runs this pipeline on the classic engine.
    const finding = findingOf('agg-lookup-unwind-exec.8', 'mg.lookup-index');
    expect(finding.title).toBe('EQ_LOOKUP_UNWIND reads orders by saleId');
    expect(finding.actions[0]?.createIndex).toMatchObject({
      collection: 'orders',
      keys: { saleId: 1 }
    });
    expect(rulesOf('agg-lookup-unwind-exec.8').map(([, rule]) => rule)).not.toContain(
      'mg.low-efficiency'
    );
  });
});

describe('an $or in the filter', () => {
  it('offers no index, and says it builds none for the branches', () => {
    // MongoDB 8.0: find({$or: [{note: 'x'}, {flag: true}]}) with no index on either field.
    const finding = findingOf('find-or-collscan-exec.8', 'mg.collscan');
    expect(finding.text).toBe('No index serves every branch of the $or of the filter.');
    expect(finding.actions).toEqual([
      {
        kind: 'rewrite',
        label: 'Monghoul builds no index for the branches of an $or.'
      }
    ]);
  });
});

describe('the cause of a scan is the scan’s own plan', () => {
  it('reads an empty slot-based filter as no filter', () => {
    // MongoDB 8.0 writes `filter: {}` on a COLLSCAN with no filter.
    expect(findingOf('agg-group-sort-limit-exec.8', 'mg.collscan').text).toMatch(
      /^The query has no filter, so no index narrows the read\./
    );
  });

  it("applies a $natural hint to the explain's own plan, not a $unionWith's", () => {
    const doc = explainFixture('agg-unionwith-exec.8');
    (doc['command'] as Record<string, unknown>)['hint'] = { $natural: 1 };
    const scan = findingOf(doc, 'mg.collscan');
    expect(scan.text).toMatch(/^No index of the collection serves the filter\./);
    expect(scan.actions[0]?.createIndex).toMatchObject({
      collection: 'orders',
      keys: { total: 1 }
    });
  });

  it("counts the rejected plans of the scan's own plan and shard only", () => {
    const union = explainFixture('agg-unionwith-exec.8');
    const cursor = (union['stages'] as Array<Record<string, any>>)[0]?.['$cursor'];
    cursor.queryPlanner.rejectedPlans = [
      { stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'amount_1' } }
    ];
    expect(findingOf(union, 'mg.collscan').text).toMatch(
      /^No index of the collection serves the filter\./
    );
    const sharded = explainFixture('find-sharded-exec.8');
    const shards = (sharded['queryPlanner'] as any).winningPlan.shards as Array<
      Record<string, any>
    >;
    const a = shards.find((shard) => shard['shardName'] === 'sh8a') as Record<string, any>;
    a['rejectedPlans'] = [{ stage: 'FETCH', inputStage: { stage: 'IXSCAN', indexName: 'note_1' } }];
    const texts = Object.fromEntries(
      (mongodbModel(sharded).findings ?? []).map((f) => [f.title.slice(-4), f.text])
    );
    expect(texts['sh8a']).toMatch(/^The planner chose the scan over a candidate plan/);
    expect(texts['sh8b']).toMatch(/^No index of the collection serves the filter\./);
  });
});

describe('an $or beside a common condition', () => {
  it('offers the index of the conditions outside the $or, and says no index is built for the branches', () => {
    const finding = findingOf(
      findExplain({
        stage: 'COLLSCAN',
        filter: { $and: [{ x: { $eq: 1 } }, { $or: [{ a: { $eq: 1 } }, { b: { $eq: 2 } }] }] },
        nReturned: 10,
        docsExamined: 10_000
      }),
      'mg.collscan'
    );
    expect(finding.text).toMatch(/^No index of the collection serves the filter\./);
    expect(finding.actions.map((a) => a.createIndex?.keys ?? a.label)).toEqual([
      { x: 1 },
      'Monghoul builds no index for the branches of an $or.'
    ]);
  });
});

describe('a time-series collection', () => {
  it('offers no index on the buckets, and says why', () => {
    // MongoDB 8.0: find({temp: {$gt: 30}}) on a time-series collection reads system.buckets.weather.
    const finding = findingOf('find-timeseries-exec.8', 'mg.collscan');
    expect(finding.actions.some((a) => a.createIndex)).toBe(false);
    expect(finding.actions.map((a) => a.label)).toContain(
      'The scan reads the buckets of a time-series collection. Monghoul offers no index for them; an index of the time-series collection goes on its own fields.'
    );
  });
});

describe('a body says only what its title does not', () => {
  it('gives the share for a group and for a low-yield read', () => {
    expect(findingOf(fetch(100, 15), 'mg.moderate-efficiency').text).toBe(
      'That is 15% of what it read from testdb.items.'
    );
    const group = (mongodbModel('agg-group-exec.7').findings ?? []).find(
      (f) => f.ruleId === 'mg.group-reduction'
    );
    expect(group?.title).toBe('$group made 999 documents into 2 groups');
    expect(group?.text).toBe('It returned under 1% of its input.');
  });

  it('says what each join strategy does', () => {
    // MongoDB 8.0 ran the join as a HashJoin: it reads the other collection one time.
    expect(findingOf('agg-lookup-unwind-exec.8', 'mg.lookup-index').text).toBe(
      'A HashJoin reads all of orders one time into a hash table. With an index on saleId, the server can look up the matches of each document instead.'
    );
  });
});
