import {
  sqliteExplainDocument,
  sqliteExplainStats,
  sqlitePlanOf
} from '@renderer/results/views/explainView/planModel/explainView.sqlite';
import {
  explainPrefixOf,
  sqlClientAdapterOf
} from '@renderer/workspace/providers/sql/sqlClientAdapters';
import { sqlPlanReaderOf } from '@renderer/workspace/providers/sql/sqlPlanReaders';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import { sqlitePlanModel } from '@shared/providers/plan/planModel.sqlite';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import {
  readSqlitePlan,
  SQLITE_EXPLAIN_PREFIX,
  SQLITE_PLAN_ROOT,
  type SqlitePlanNode,
  sqliteReadOf
} from '@shared/providers/sqlite/sqlitePlan';
import { describe, expect, it } from 'vitest';

/** A finding as one line of words: its title, its text and its actions. */
const insightsOfFindings = (findings: readonly PlanFinding[]) =>
  findings.map((finding) => ({
    type: finding.type,
    title: finding.title,
    description: [
      finding.text,
      ...finding.actions.map((action) =>
        action.sql === undefined ? `${action.label}.` : `${action.label}: ${action.sql}`
      )
    ].join(' ')
  }));

/**
 * SQLite's plan in the Explain view: EXPLAIN QUERY PLAN's rows as a tree, a full scan, a search
 * through an index, a sort in a temporary B-tree, and the badge's stats.
 */

/** The old view's insights of a plan: its model's findings. */
const sqliteInsights = (plan: SqlitePlanNode) =>
  insightsOfFindings(sqlitePlanModel(plan).findings ?? []);

const column = (ordinal: number, name: string) => ({
  id: `c${ordinal}`,
  ordinal,
  name,
  typeName: '',
  format: 'sqlite-text',
  category: 'other' as const
});

/** An Explain result of a join: a scan of orders, a search of customers, a sort. */
function explainResult(rows: (string | null)[][]): SqlResult {
  return {
    version: 1,
    providerId: 'sqlite',
    operationId: 'op',
    requestDigest: 'd',
    status: 'success',
    executedAt: '2026-10-30T09:00:00.000Z',
    executionTimeMs: 1,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    command: 'EXPLAIN',
    payload: {
      kind: 'tabular',
      columns: ['id', 'parent', 'notused', 'detail'].map((name, i) => column(i, name)),
      rows,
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

const JOIN = explainResult([
  ['2', '0', '0', 'SCAN orders'],
  ['8', '0', '0', 'SEARCH customers USING INTEGER PRIMARY KEY (rowid=?)'],
  ['20', '0', '0', 'USE TEMP B-TREE FOR ORDER BY']
]);

describe('readSqlitePlan', () => {
  it('builds the tree from the rows, steps in their order under their parent', () => {
    const plan = readSqlitePlan(
      explainResult([
        ['1', '0', '0', 'COMPOUND QUERY'],
        ['2', '1', '0', 'LEFT-MOST SUBQUERY'],
        ['3', '2', '0', 'SCAN a'],
        ['4', '1', '0', 'UNION ALL'],
        ['5', '4', '0', 'SCAN b']
      ])
    );
    expect(plan).toEqual({
      nodeType: SQLITE_PLAN_ROOT,
      children: [
        {
          nodeType: 'COMPOUND QUERY',
          children: [
            { nodeType: 'LEFT-MOST SUBQUERY', children: [{ nodeType: 'SCAN a', children: [] }] },
            { nodeType: 'UNION ALL', children: [{ nodeType: 'SCAN b', children: [] }] }
          ]
        }
      ]
    });
  });

  it("reads no plan from another engine's result or another shape", () => {
    expect(readSqlitePlan({ ...JOIN, providerId: 'clickhouse' } as SqlResult)).toBeNull();
    expect(readSqlitePlan(null)).toBeNull();
  });

  it("a read of a table with the plan's four columns is no plan", () => {
    expect(readSqlitePlan({ ...JOIN, command: 'SELECT' } as SqlResult)).toBeNull();
    const { command: _, ...stored } = JOIN;
    expect(readSqlitePlan(stored as SqlResult)).toBeNull();
  });
});

describe("SQLite's plan in the Explain view", () => {
  const plan = readSqlitePlan(JOIN);
  if (!plan) throw new Error('no plan');

  it("SQLite's client parts: the plan view, its Explain prefix and scripts", () => {
    const adapter = sqlClientAdapterOf('sqlite');
    expect(adapter?.planShape).toBeDefined();
    expect(sqlPlanReaderOf('sqlite')).toBeDefined();
    expect(adapter?.scripts).toBe(true);
    // Grid edits: one transaction a batch, and no DEFAULT in an update. A BOOLEAN column's
    // true and false write 1 and 0, because SQLite has no boolean (2.2.0).
    expect(adapter?.gridEdits).toEqual({
      transaction: true,
      changes: 100,
      updateDefault: false,
      booleans: 'bits'
    });
    expect(explainPrefixOf('sqlite', { prefixUtf16: SQLITE_EXPLAIN_PREFIX.length })).toBe(
      SQLITE_EXPLAIN_PREFIX
    );
  });

  it('round-trips through the view document, and the model says what each step does', () => {
    expect(sqlitePlanOf(sqliteExplainDocument(plan))).toBe(plan);
    const { root } = sqlitePlanModel(plan);
    expect(root.kind).toBe(SQLITE_PLAN_ROOT);
    expect(root.children.map((node) => node.description)).toEqual([
      'Reads the table row by row',
      'Finds rows through an index or a key',
      'Orders the rows in a temporary index'
    ]);
  });

  it('says what to look at: the full scan, the search, the sort', () => {
    expect(sqliteInsights(plan).map((insight) => [insight.type, insight.title])).toEqual([
      ['info', 'SQLite reads every row of orders'],
      ['info', 'SQLite sorts the rows for ORDER BY']
    ]);
    expect(sqliteExplainStats(plan)).toMatchObject({ planSummary: 'SCAN orders', estimate: {} });
    // The badge names the table of an alias when the statement says which.
    const aliased = readSqlitePlan(explainResult([['2', '0', '0', 'SCAN o']]));
    if (!aliased) throw new Error('no plan');
    expect(sqliteExplainStats(aliased).planSummary).toBe('SCAN o');
    expect(sqliteExplainStats(aliased, 'SELECT * FROM orders o').planSummary).toBe('SCAN orders');
  });

  it('a table name with a space is read whole', () => {
    const spaced = readSqlitePlan(
      explainResult([
        ['2', '0', '0', 'SCAN my table'],
        ['5', '0', '0', 'SEARCH other one USING INDEX by_key (k=?)'],
        ['8', '0', '0', 'SCAN CONSTANT ROW']
      ])
    );
    if (!spaced) throw new Error('no plan');
    expect(sqliteInsights(spaced).map((insight) => insight.title)).toEqual([
      'SQLite reads every row of my table'
    ]);
  });

  it('a scan through an index reads the whole index in its order: no full scan, no search', () => {
    const covering = readSqlitePlan(
      explainResult([['3', '0', '0', 'SCAN orders USING COVERING INDEX orders_by_day']])
    );
    if (!covering) throw new Error('no plan');
    // A scan of a whole index is no full scan of the table and no search: no finding.
    expect(sqliteInsights(covering)).toEqual([]);
    expect(sqlitePlanModel(covering).root.children[0]?.description).toBe('Reads an index in order');
  });

  it('an automatic index is a warning that names its columns, never a search', () => {
    const automatic = readSqlitePlan(
      explainResult([
        ['2', '0', '0', 'SCAN o'],
        ['4', '0', '0', 'SEARCH c USING AUTOMATIC COVERING INDEX (region=? AND "first name"=?)'],
        ['6', '0', '0', 'SEARCH t USING AUTOMATIC PARTIAL COVERING INDEX (x>?)']
      ])
    );
    if (!automatic) throw new Error('no plan');
    const insights = sqliteInsights(automatic);
    expect(insights.map((insight) => [insight.type, insight.title])).toEqual([
      ['info', 'SQLite reads every row of o'],
      ['warning', 'SQLite builds an automatic index on c'],
      ['warning', 'SQLite builds an automatic index on t']
    ]);
    // The plan alone cannot tell a table from an alias: no statement.
    expect(insights[1]?.description).toBe(
      'SQLite builds an index on c (region, first name) each time the statement runs, because no stored index fits. When the statement runs again and again, a stored index saves that work. A stored index saves the build when the statement repeats.'
    );
    expect(insights[2]?.description).toContain('an index on t (x) each time');
  });
});

describe('sqliteReadOf', () => {
  const read = (detail: string) => sqliteReadOf({ nodeType: detail, children: [] });

  it('names the kind, the table, the index and the columns of each read', () => {
    expect(read('SCAN orders')).toEqual({ kind: 'scan', table: 'orders' });
    expect(read('SCAN orders USING INDEX by_day')).toEqual({
      kind: 'index-scan',
      table: 'orders',
      index: 'by_day'
    });
    expect(read('SEARCH orders USING INDEX by_day (placed_at>?)')).toEqual({
      kind: 'search',
      table: 'orders',
      index: 'by_day',
      columns: ['placed_at']
    });
    expect(read('SEARCH c USING INTEGER PRIMARY KEY (rowid=?)')).toEqual({
      kind: 'search',
      table: 'c',
      columns: ['rowid']
    });
    expect(read('SEARCH t USING AUTOMATIC COVERING INDEX (x=?)')).toEqual({
      kind: 'automatic-index',
      table: 't',
      columns: ['x']
    });
    expect(read('SCAN CONSTANT ROW')).toBeUndefined();
    expect(read('USE TEMP B-TREE FOR ORDER BY')).toBeUndefined();
  });

  it('names no columns when a term does not parse', () => {
    expect(read('SEARCH t USING AUTOMATIC COVERING INDEX (lower(x)=?)')).toEqual({
      kind: 'automatic-index',
      table: 't'
    });
  });
});
