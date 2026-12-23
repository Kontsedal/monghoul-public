/**
 * The PostgreSQL plan scenes, split out of
 * `workspacesPostgresql.ts`, which is at the 800-line cap: a join explained with ANALYZE and
 * BUFFERS, and an UPDATE explained with no ANALYZE. They use that file's result and draft builders.
 */

import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { column, ordersDraft, pgResult } from './workspacesPostgresql';

/** The join the plan scene explains: the editor holds the statement the plan is of. */
export const ORDERS_JOIN_SQL = [
  'SELECT o."id", o."status", o."total", c."name"',
  'FROM "sales"."orders" o',
  'JOIN "sales"."customers" c ON c."id" = o."customer_id"',
  `WHERE o."status" = 'paid' AND c."region" = 'eu'`,
  'ORDER BY o."placed_at" DESC'
].join('\n');

/**
 * A node's BUFFERS fields as PostgreSQL writes them: every kind, with the shared hits and reads
 * given and the rest 0.
 */
const blocks = (hit: number, read = 0) => ({
  'Shared Hit Blocks': hit,
  'Shared Read Blocks': read,
  'Shared Dirtied Blocks': 0,
  'Shared Written Blocks': 0,
  'Local Hit Blocks': 0,
  'Local Read Blocks': 0,
  'Local Dirtied Blocks': 0,
  'Local Written Blocks': 0,
  'Temp Read Blocks': 0,
  'Temp Written Blocks': 0
});

/**
 * The answer of `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` of the join,
 * in PostgreSQL's JSON form: a Sort over a Hash Join of a Seq Scan on orders and a Hash over an
 * Index Scan on customers. The Seq Scan keeps most of the rows it reads, so it is no trouble
 * Each node's blocks hold the blocks of the nodes under it, as PostgreSQL gives them.
 */
export const ANALYZED_PLAN_TEXT = JSON.stringify([
  {
    Plan: {
      'Node Type': 'Sort',
      'Parallel Aware': false,
      'Async Capable': false,
      'Startup Cost': 412.75,
      'Total Cost': 418.2,
      'Plan Rows': 1090,
      'Plan Width': 48,
      'Actual Startup Time': 9.812,
      'Actual Total Time': 10.104,
      'Actual Rows': 1032,
      'Actual Loops': 1,
      'Sort Key': ['o.placed_at DESC'],
      'Sort Method': 'quicksort',
      'Sort Space Used': 129,
      'Sort Space Type': 'Memory',
      ...blocks(412, 9),
      Plans: [
        {
          'Node Type': 'Hash Join',
          'Parent Relationship': 'Outer',
          'Join Type': 'Inner',
          'Startup Cost': 31.75,
          'Total Cost': 301.4,
          'Plan Rows': 1090,
          'Plan Width': 48,
          'Actual Startup Time': 0.388,
          'Actual Total Time': 8.902,
          'Actual Rows': 1032,
          'Actual Loops': 1,
          'Inner Unique': true,
          'Hash Cond': '(o.customer_id = c.id)',
          ...blocks(400, 9),
          Plans: [
            {
              'Node Type': 'Seq Scan',
              'Parent Relationship': 'Outer',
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
              'Rows Removed by Filter': 246,
              ...blocks(120, 9)
            },
            {
              'Node Type': 'Hash',
              'Parent Relationship': 'Inner',
              'Startup Cost': 25.5,
              'Total Cost': 25.5,
              'Plan Rows': 500,
              'Plan Width': 12,
              'Actual Startup Time': 0.351,
              'Actual Total Time': 0.352,
              'Actual Rows': 448,
              'Actual Loops': 1,
              'Hash Buckets': 1024,
              'Hash Batches': 1,
              'Peak Memory Usage': 29,
              ...blocks(280),
              Plans: [
                {
                  'Node Type': 'Index Scan',
                  'Parent Relationship': 'Outer',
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
                  'Rows Removed by Index Recheck': 0,
                  ...blocks(280)
                }
              ]
            }
          ]
        }
      ]
    },
    Planning: {
      ...blocks(18)
    },
    'Planning Time': 0.412,
    Triggers: [],
    'Execution Time': 10.388
  }
]);

/** The data change the second plan scene explains. */
const ORDERS_UPDATE_SQL = [
  `UPDATE "sales"."orders" SET "status" = 'cancelled'`,
  `WHERE "status" = 'pending' AND "placed_at" < now() - interval '30 days'`
].join('\n');

/**
 * The answer of `EXPLAIN (FORMAT JSON)` of the UPDATE: Explain of a data change runs no ANALYZE,
 * because ANALYZE would run the write, so the plan has estimates only.
 */
const WRITE_PLAN_TEXT = JSON.stringify([
  {
    Plan: {
      'Node Type': 'ModifyTable',
      Operation: 'Update',
      'Parallel Aware': false,
      'Async Capable': false,
      'Relation Name': 'orders',
      Schema: 'sales',
      Alias: 'orders',
      'Startup Cost': 0,
      'Total Cost': 270.4,
      'Plan Rows': 0,
      'Plan Width': 0,
      Plans: [
        {
          'Node Type': 'Seq Scan',
          'Parent Relationship': 'Outer',
          'Relation Name': 'orders',
          Schema: 'sales',
          Alias: 'orders',
          'Startup Cost': 0,
          'Total Cost': 270.4,
          'Plan Rows': 310,
          'Plan Width': 38,
          Filter: "((status = 'pending'::text) AND (placed_at < (now() - '30 days'::interval)))"
        }
      ]
    }
  }
]);

/**
 * A draft of `text` whose result is the plan `plan`, as Explain answers it. The sidecar's
 * `executionTimeMs` holds the connection time, so the connection time is less: the write plan's
 * 3 ms with the orders read's 4 ms of connection showed `-1ms` in the header.
 */
export const planDraft = (
  text: string,
  plan: string,
  executionTimeMs: number,
  explain: SqlResult['explain']
) =>
  ordersDraft({
    text,
    result: pgResult(
      {
        operationId: 'op-plan',
        command: 'EXPLAIN',
        executionTimeMs,
        connectionTimeMs: 1,
        explain,
        payload: {
          kind: 'tabular',
          columns: [column(0, 'QUERY PLAN', 114, 'json', 'json')],
          rows: [[plan]],
          completeness: {
            rowsComplete: true,
            valuesComplete: true,
            reason: 'complete',
            continuation: null,
            rerunRequired: false
          }
        }
      },
      1,
      false
    )
  });

/**
 * Explain of a join: the ANALYZE plan in MongoDB's Explain view as a
 * tree, with the actual rows and time, and a neutral Seq Scan badge.
 */
export const POSTGRESQL_DRAFT_PLAN = planDraft(ORDERS_JOIN_SQL, ANALYZED_PLAN_TEXT, 16, {
  mode: 'analyze',
  options: ['ANALYZE', 'BUFFERS']
});

/** Explain of an UPDATE: a plain EXPLAIN, so the plan's rows and cost are estimates. */
export const POSTGRESQL_DRAFT_PLAN_WRITE = planDraft(ORDERS_UPDATE_SQL, WRITE_PLAN_TEXT, 3, {
  mode: 'estimate',
  options: []
});
