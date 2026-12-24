/**
 * The SQL plan scenes of the plan table: a PostgreSQL estimate, two
 * captured ANALYZE plans (parallel workers with a misestimate, a sort that spilled to disk), a
 * plan of 65 nodes whose quiet branches start closed, and the profile of a ClickHouse read's run.
 * The captured plans are the files the plan model's tests read, as PostgreSQL 18 answered them.
 */

import type { ClickhouseQueryLogProfileState } from '@shared/providers/clickhouse/clickhouseQueryLog';
import cteTwoReadersPlan from '../../tests/fixtures/postgresql/plans/pg18-cte-two-readers.json';
import parallelPlan from '../../tests/fixtures/postgresql/plans/pg18-parallel.json';
import sortSpillPlan from '../../tests/fixtures/postgresql/plans/pg18-sortspill.json';
import { ANALYZED_PLAN_TEXT, ORDERS_JOIN_SQL, planDraft } from './workspacesPostgresqlPlans';

/** The fields only ANALYZE and BUFFERS write: an estimate has none of them. */
const MEASURED =
  /^(Actual |Shared |Local |Temp |Rows Removed|Heap Fetches|Exact Heap|Lossy Heap|Sort Space|Sort Method|Peak Memory|Workers Launched|Hash Batches|Original Hash|Hash Buckets|Disk Usage|I\/O )/;

/** A plan's JSON with every measured field taken out, as `EXPLAIN (FORMAT JSON)` answers it. */
function estimateOf(text: string): string {
  const strip = (node: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(node)
        .filter(([key]) => !MEASURED.test(key))
        .map(([key, value]) => [
          key,
          key === 'Plans' && Array.isArray(value)
            ? value.map((child) => strip(child as Record<string, unknown>))
            : value
        ])
    );
  const [top] = JSON.parse(text) as Array<{ Plan: Record<string, unknown> }>;
  return JSON.stringify([{ Plan: strip(top!.Plan) }]);
}

const ANALYZE = { mode: 'analyze' as const, options: ['ANALYZE', 'BUFFERS'] };

/** Estimate plan of the orders join: the planner's rows and costs, and nothing ran. */
export const POSTGRESQL_DRAFT_PLAN_ESTIMATE = planDraft(
  ORDERS_JOIN_SQL,
  estimateOf(ANALYZED_PLAN_TEXT),
  2,
  { mode: 'estimate', options: [] }
);

/**
 * A captured parallel plan: a Gather Merge of two workers under an aggregate that expected 49,990
 * groups and got 10.
 */
export const POSTGRESQL_DRAFT_PLAN_PARALLEL = planDraft(
  [
    'SELECT "v" % 10 AS "bucket", count(*)',
    'FROM "public"."write_target"',
    'WHERE "v" > 10',
    'GROUP BY "v" % 10'
  ].join('\n'),
  JSON.stringify(parallelPlan),
  31,
  ANALYZE
);

/**
 * The first 10 orders by an Incremental Sort: a finding with an index statement and the sentence
 * that explains it.
 */
export const POSTGRESQL_DRAFT_PLAN_TOP_N = planDraft(
  'SELECT * FROM "sales"."orders" ORDER BY "ordered_at" DESC, "total" LIMIT 10',
  JSON.stringify([
    {
      Plan: {
        'Node Type': 'Limit',
        'Startup Cost': 0.6,
        'Total Cost': 4.2,
        'Plan Rows': 10,
        'Actual Total Time': 0.9,
        'Actual Rows': 10,
        'Actual Loops': 1,
        Plans: [
          {
            'Node Type': 'Incremental Sort',
            'Parent Relationship': 'Outer',
            'Sort Key': ['orders.ordered_at DESC', 'orders.total'],
            'Presorted Key': ['orders.ordered_at'],
            'Startup Cost': 0.6,
            'Total Cost': 41200,
            'Plan Rows': 120000,
            'Actual Total Time': 0.8,
            'Actual Rows': 10,
            'Actual Loops': 1,
            Plans: [
              {
                'Node Type': 'Index Scan',
                'Parent Relationship': 'Outer',
                'Scan Direction': 'Backward',
                'Index Name': 'orders_ordered_at_idx',
                'Relation Name': 'orders',
                Schema: 'sales',
                Alias: 'orders',
                'Startup Cost': 0.4,
                'Total Cost': 38000,
                'Plan Rows': 120000,
                'Actual Total Time': 0.5,
                'Actual Rows': 11,
                'Actual Loops': 1
              }
            ]
          }
        ]
      },
      'Planning Time': 0.2,
      'Execution Time': 1.0
    }
  ]),
  1,
  ANALYZE
);

/** A captured sort that spilled to disk: `work_mem` was too small for its rows. */
/**
 * One CTE read by two scans (PostgreSQL 18, captured): an InitPlan's scan
 * reads the stored rows first in the plan's order, and the join's scan runs the CTE.
 */
export const POSTGRESQL_DRAFT_PLAN_CTE = planDraft(
  'WITH c AS MATERIALIZED (SELECT k, count(*) AS n FROM t GROUP BY k) SELECT o.k, o.n, (SELECT max(n) FROM c) AS top FROM c o JOIN c i ON i.k = o.k ORDER BY o.n',
  JSON.stringify(cteTwoReadersPlan),
  10,
  ANALYZE
);

export const POSTGRESQL_DRAFT_PLAN_SPILL = planDraft(
  'SELECT * FROM "public"."lane_b" ORDER BY "payload"',
  JSON.stringify(sortSpillPlan),
  41,
  ANALYZE
);

/** The buffers of a node, the shared hits and reads given and the rest 0. */
const blocks = (hit: number, read = 0) => ({
  'Shared Hit Blocks': hit,
  'Shared Read Blocks': read,
  'Shared Dirtied Blocks': 0,
  'Shared Written Blocks': 0,
  'Temp Read Blocks': 0,
  'Temp Written Blocks': 0
});

/** The partitions of the large plan; the first two hold the month the query reads. */
const PARTITIONS = 30;

/** One partition's read: a bitmap heap scan over its index. Two are busy, the rest find nothing. */
function partitionScan(i: number) {
  const name = `events_p${String(i + 1).padStart(2, '0')}`;
  const busy = i < 2;
  const rows = busy ? 41_200 - i * 9_000 : 0;
  const heapMs = busy ? 38.4 - i * 11.2 : 0.012;
  const indexMs = busy ? 4.1 - i * 1.3 : 0.006;
  return {
    'Node Type': 'Bitmap Heap Scan',
    'Parent Relationship': 'Member',
    'Relation Name': name,
    Schema: 'analytics',
    Alias: name,
    'Startup Cost': 12.4,
    'Total Cost': busy ? 4210.5 : 12.4,
    'Plan Rows': busy ? 40_000 : 12,
    'Plan Width': 64,
    'Actual Startup Time': busy ? 3.2 : 0.006,
    'Actual Total Time': heapMs,
    'Actual Rows': rows,
    'Actual Loops': 1,
    'Recheck Cond': "(kind = 'purchase'::text)",
    'Exact Heap Blocks': busy ? 1840 : 0,
    ...blocks(busy ? 1950 : 2, busy ? 120 : 0),
    Plans: [
      {
        'Node Type': 'Bitmap Index Scan',
        'Parent Relationship': 'Outer',
        'Index Name': `${name}_kind_idx`,
        'Startup Cost': 0,
        'Total Cost': busy ? 210.2 : 4.3,
        'Plan Rows': busy ? 40_000 : 12,
        'Plan Width': 0,
        'Actual Startup Time': indexMs,
        'Actual Total Time': indexMs,
        'Actual Rows': rows,
        'Actual Loops': 1,
        'Index Cond': "(kind = 'purchase'::text)",
        ...blocks(busy ? 110 : 2)
      }
    ]
  };
}

const scans = Array.from({ length: PARTITIONS }, (_, i) => partitionScan(i));
const appendMs = scans.reduce((sum, scan) => sum + scan['Actual Total Time'], 0) + 2.1;
const appendRows = scans.reduce((sum, scan) => sum + scan['Actual Rows'], 0);

/**
 * A plan of 65 nodes: a sort over a join of an Append of 30 partitions with the accounts. 28
 * partitions find nothing, so their branches hold under 1% of the time and start closed.
 */
const LARGE_PLAN_TEXT = JSON.stringify([
  {
    Plan: {
      'Node Type': 'Sort',
      'Startup Cost': 9120.4,
      'Total Cost': 9240.1,
      'Plan Rows': 80_000,
      'Plan Width': 72,
      'Actual Startup Time': appendMs + 31.2,
      'Actual Total Time': appendMs + 34.8,
      'Actual Rows': appendRows,
      'Actual Loops': 1,
      'Sort Key': ['e.created_at DESC'],
      'Sort Method': 'quicksort',
      'Sort Space Used': 9_120,
      'Sort Space Type': 'Memory',
      ...blocks(4400, 240),
      Plans: [
        {
          'Node Type': 'Hash Join',
          'Parent Relationship': 'Outer',
          'Join Type': 'Inner',
          'Startup Cost': 48.2,
          'Total Cost': 6120.4,
          'Plan Rows': 80_000,
          'Plan Width': 72,
          'Actual Startup Time': 1.9,
          'Actual Total Time': appendMs + 12.6,
          'Actual Rows': appendRows,
          'Actual Loops': 1,
          'Hash Cond': '(e.account_id = a.id)',
          ...blocks(4400, 240),
          Plans: [
            {
              'Node Type': 'Append',
              'Parent Relationship': 'Outer',
              'Startup Cost': 12.4,
              'Total Cost': 5120.7,
              'Plan Rows': 80_360,
              'Plan Width': 64,
              'Actual Startup Time': 3.2,
              'Actual Total Time': appendMs,
              'Actual Rows': appendRows,
              'Actual Loops': 1,
              'Subplans Removed': 0,
              ...blocks(4240, 240),
              Plans: scans
            },
            {
              'Node Type': 'Hash',
              'Parent Relationship': 'Inner',
              'Startup Cost': 22.5,
              'Total Cost': 22.5,
              'Plan Rows': 1000,
              'Plan Width': 16,
              'Actual Startup Time': 1.6,
              'Actual Total Time': 1.6,
              'Actual Rows': 1000,
              'Actual Loops': 1,
              'Hash Buckets': 1024,
              'Hash Batches': 1,
              'Peak Memory Usage': 64,
              ...blocks(160),
              Plans: [
                {
                  'Node Type': 'Seq Scan',
                  'Parent Relationship': 'Outer',
                  'Relation Name': 'accounts',
                  Schema: 'analytics',
                  Alias: 'a',
                  'Startup Cost': 0,
                  'Total Cost': 22.5,
                  'Plan Rows': 1000,
                  'Plan Width': 16,
                  'Actual Startup Time': 0.01,
                  'Actual Total Time': 0.9,
                  'Actual Rows': 1000,
                  'Actual Loops': 1,
                  ...blocks(160)
                }
              ]
            }
          ]
        }
      ]
    },
    Planning: blocks(64),
    'Planning Time': 2.41,
    Triggers: [],
    'Execution Time': appendMs + 35.1
  }
]);

/** The plan of 65 nodes, with the statement that reads one month over every partition. */
export const POSTGRESQL_DRAFT_PLAN_LARGE = planDraft(
  [
    'SELECT e.*, a."name"',
    'FROM "analytics"."events" e',
    'JOIN "analytics"."accounts" a ON a."id" = e."account_id"',
    `WHERE e."kind" = 'purchase'`,
    'ORDER BY e."created_at" DESC'
  ].join('\n'),
  LARGE_PLAN_TEXT,
  110,
  ANALYZE
);

/** The query log's row of the capped hits read (`providerTabs.runProfile`). */
export const CLICKHOUSE_RUN_PROFILE: ClickhouseQueryLogProfileState = {
  state: 'found',
  profile: {
    queryId: 'op-hits',
    outcome: 'finished',
    queryDurationMs: 184,
    readRows: 1_286_144,
    readBytes: 41_156_608,
    resultRows: 1000,
    resultBytes: 96_512,
    writtenRows: 0,
    writtenBytes: 0,
    memoryUsage: 23_855_104,
    peakThreadsUsage: 8,
    usedDataSkippingIndices: ['events.hits.tags_bf'],
    usedJoinAlgorithms: [],
    usedProjections: [],
    events: {
      SelectedParts: 6,
      SelectedPartsTotal: 6,
      SelectedMarks: 157,
      SelectedMarksTotal: 1256,
      SelectedRows: 1_286_144,
      QueryConditionCacheHits: 0,
      QueryConditionCacheMisses: 6,
      ExternalSortWritePart: 2,
      ExternalSortUncompressedBytes: 18_874_368
    },
    host: 'ch-1',
    distributed: false,
    notes: []
  }
};
