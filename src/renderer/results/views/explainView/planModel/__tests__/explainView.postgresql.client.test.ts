import { createTestController } from '@kontsedal/olas-core/testing';
import { explainViewController } from '@renderer/results/views/explainView/explainView.controller';
import {
  postgresqlExplainDocument,
  postgresqlExplainStats,
  postgresqlPlanOf
} from '@renderer/results/views/explainView/planModel/explainView.postgresql';
import {
  type PostgresqlPlanNode,
  postgresqlRowsToChange
} from '@shared/providers/postgresql/postgresqlPlan';
import { describe, expect, it } from 'vitest';

/**
 * A PostgreSQL plan in the Explain view: the document, the badge's stats and the controller's plan
 * model; MongoDB's cards and suggestions stay out. Only a filtered scan of EXPLAIN ANALYZE takes
 * the badge's caution.
 */

const SEQ: PostgresqlPlanNode = {
  nodeType: 'Seq Scan',
  relation: 'orders',
  schema: 'sales',
  alias: 'o',
  rows: 2040,
  totalCost: 30.4,
  filter: '(total > 10)',
  children: []
};
const INDEXED: PostgresqlPlanNode = {
  nodeType: 'Index Scan',
  relation: 'plain',
  alias: 'plain',
  index: 'plain_pkey',
  indexCond: '(id = 1)',
  rows: 1,
  children: []
};
const JOIN: PostgresqlPlanNode = {
  nodeType: 'Hash Join',
  joinType: 'Inner',
  joinCond: '(o.id = plain.id)',
  rows: 9,
  totalCost: 38.2,
  children: [SEQ, { nodeType: 'Hash', children: [INDEXED] }]
};
const SORTED: PostgresqlPlanNode = {
  nodeType: 'Sort',
  sortKey: ['total', 'id'],
  rows: 5,
  children: [INDEXED]
};

/** The join of EXPLAIN ANALYZE: the scan read 2,400 rows and its filter removed 246 of them. */
const ANALYZED_SEQ: PostgresqlPlanNode = {
  ...SEQ,
  actualRows: 2154,
  actualLoops: 1,
  actualStartupTime: 0.011,
  actualTotalTime: 4.611,
  rowsRemovedByFilter: 246
};
const ANALYZED_INDEXED: PostgresqlPlanNode = {
  ...INDEXED,
  actualRows: 1,
  actualLoops: 2154,
  actualTotalTime: 0.004
};
const ANALYZED_JOIN: PostgresqlPlanNode = {
  ...JOIN,
  nodeType: 'Nested Loop',
  actualRows: 1932,
  actualLoops: 1,
  actualTotalTime: 9.4,
  executionTime: 10.3876,
  planningTime: 0.412,
  children: [ANALYZED_SEQ, ANALYZED_INDEXED]
};
/** A scan of 48,000 rows whose filter removed 47,520: the one case that is trouble. */
const FILTERED: PostgresqlPlanNode = {
  ...SEQ,
  relation: 'events',
  schema: undefined,
  alias: undefined,
  filter: "(kind = 'refund'::text)",
  actualRows: 480,
  actualLoops: 1,
  actualTotalTime: 28,
  rowsRemovedByFilter: 47_520,
  executionTime: 31.2,
  planningTime: 0.1
};

describe("the badge's stats", () => {
  it("with no ANALYZE: the scan, its index, the root's estimate, and no actual numbers", () => {
    // A plan that reads a table in full and one through an index names both.
    expect(postgresqlExplainStats(JOIN)).toEqual({
      planSummary: 'Seq and index scans',
      indexName: 'plain_pkey',
      docsExamined: 0,
      keysExamined: 0,
      nReturned: 0,
      executionTimeMs: 0,
      estimate: { rows: 9, cost: 38.2 }
    });
    expect(postgresqlExplainStats(SORTED)).toMatchObject({
      planSummary: 'Index Scan',
      indexName: 'plain_pkey',
      estimate: { rows: 5, cost: 0 }
    });
  });

  it('with ANALYZE: the returned rows and the time, and the filtered scan flag', () => {
    expect(postgresqlExplainStats(SEQ).planSummary).toBe('Seq Scan');
    expect(postgresqlExplainStats(ANALYZED_JOIN)).toEqual({
      planSummary: 'Seq and index scans',
      indexName: 'plain_pkey',
      docsExamined: 0,
      keysExamined: 0,
      nReturned: 1932,
      executionTimeMs: 10,
      estimate: { rows: 9, cost: 38.2 },
      actual: { rows: 1932, timeMs: 10.39 }
    });
    expect(postgresqlExplainStats(FILTERED)).toMatchObject({
      nReturned: 480,
      actual: { rows: 480, timeMs: 31.2 },
      filteredScan: true
    });
  });
});

describe('the document', () => {
  it('the document carries the plan, and a MongoDB explain carries none', () => {
    expect(postgresqlPlanOf(postgresqlExplainDocument(JOIN))).toBe(JOIN);
    expect(postgresqlPlanOf({ queryPlanner: {} })).toBeNull();
  });
});

describe("MongoDB's Explain controller over a plan", () => {
  it('reads the plan model, and reads a MongoDB explain as its own engine', () => {
    const c = createTestController(explainViewController, {
      deps: {} as never,
      props: undefined as never
    });
    c.api.setData(postgresqlExplainDocument(JOIN));
    const analysis = c.api.analysis.peek();
    expect(analysis.engine).toBe('postgresql');
    expect(analysis.planModel?.summary.engine).toBe('postgresql');
    c.api.setData({ queryPlanner: { winningPlan: { stage: 'COLLSCAN' } } });
    expect(c.api.analysis.peek().engine).toBe('mongodb');
    c.dispose();
  });
});

describe('a data change plan', () => {
  /** `EXPLAIN (FORMAT JSON)` of an UPDATE: ModifyTable returns no rows and changes 310. */
  const WRITE: PostgresqlPlanNode = {
    nodeType: 'ModifyTable',
    operation: 'Update',
    relation: 'orders',
    schema: 'sales',
    rows: 0,
    totalCost: 270.4,
    children: [{ ...SEQ, rows: 310, totalCost: 270.4 }]
  };

  it("shows the rows to change, never ModifyTable's 0", () => {
    expect(postgresqlRowsToChange(WRITE)).toBe(310);
    expect(postgresqlRowsToChange(JOIN)).toBeUndefined();
    expect(postgresqlExplainStats(WRITE).estimate).toEqual({ rowsToChange: 310, cost: 270.4 });
  });
});
