import { createTestController } from '@kontsedal/olas-core/testing';
import { explainViewController } from '@renderer/results/views/explainView/explainView.controller';
import { sqliteExplainDocument } from '@renderer/results/views/explainView/planModel/explainView.sqlite';
import { sqlitePlanModel } from '@shared/providers/plan/planModel.sqlite';
import { SQLITE_PLAN_ROOT, type SqlitePlanNode } from '@shared/providers/sqlite/sqlitePlan';
import { describe, expect, it } from 'vitest';

/** A SQLite plan in the plan model: the steps, their tables, no numbers. */

const step = (nodeType: string, children: SqlitePlanNode[] = []): SqlitePlanNode => ({
  nodeType,
  children
});

const PLAN = step(SQLITE_PLAN_ROOT, [
  step('SCAN o'),
  step('SEARCH c USING AUTOMATIC COVERING INDEX (region=?)'),
  step('SEARCH p USING INDEX by_day (placed_at>?)'),
  step('USE TEMP B-TREE FOR ORDER BY')
]);

describe('sqlitePlanModel', () => {
  it('is an estimate with no option and no number', () => {
    const { summary, root } = sqlitePlanModel(PLAN);
    expect(summary).toEqual({ engine: 'sqlite', mode: 'estimate', options: [], extras: [] });
    expect(root.metrics).toEqual({});
    expect(root.children.map((n) => [n.id, n.kind, n.relation, n.index])).toEqual([
      ['0.0', 'SCAN', 'o', undefined],
      ['0.1', 'SEARCH', 'c', undefined],
      ['0.2', 'SEARCH', 'p', 'by_day'],
      ['0.3', 'USE TEMP B-TREE FOR ORDER BY', undefined, undefined]
    ]);
  });

  it("names a read's constraint, an automatic index and a covering index", () => {
    const [, automatic, search] = sqlitePlanModel(PLAN).root.children;
    expect(automatic?.conditions).toEqual([
      { role: 'index', label: 'Constraint', text: '(region=?)' }
    ]);
    expect(automatic?.extras.map((extra) => extra.label)).toEqual([
      'Detail',
      'Automatic index',
      'Covering index'
    ]);
    expect(automatic?.description).toBe('Builds an index for this statement');
    expect(search?.conditions[0]?.text).toBe('(placed_at>?)');
  });

  it('says how each read finds its rows, from the fields of its step', () => {
    const plan = step(SQLITE_PLAN_ROOT, [
      step('SCAN o'),
      step('SEARCH c USING INTEGER PRIMARY KEY (rowid=?)'),
      step('SEARCH orders USING COVERING INDEX orders_by_day (placed_at>?)'),
      step('SEARCH p USING INDEX by_day (placed_at>?)'),
      step('SEARCH c USING AUTOMATIC PARTIAL COVERING INDEX (region=?)'),
      step('USE TEMP B-TREE FOR ORDER BY')
    ]);
    expect(sqlitePlanModel(plan).root.children.map((n) => n.access)).toEqual([
      undefined,
      'USING INTEGER PRIMARY KEY (rowid=?)',
      'orders_by_day, covering (placed_at>?)',
      'by_day (placed_at>?)',
      'automatic partial covering index (region=?)',
      undefined
    ]);
  });

  it("reads an alias's table from the statement's aliases, and keeps an alias it does not know", () => {
    const aliases = new Map([['o', 'orders']]);
    const model = sqlitePlanModel(
      step(SQLITE_PLAN_ROOT, [step('SCAN o'), step('SCAN c')]),
      aliases
    );
    expect(model.root.children.map((n) => [n.relation, n.alias])).toEqual([
      ['orders', 'o'],
      ['c', undefined]
    ]);
    expect(model.findings?.map((f) => f.title)).toContain('SQLite reads every row of orders');
  });

  it("is on the Explain controller's analysis", () => {
    const c = createTestController(explainViewController, {
      deps: {} as never,
      props: undefined as never
    });
    c.api.setData(sqliteExplainDocument(PLAN));
    expect(c.api.analysis.peek().planModel?.summary.engine).toBe('sqlite');
    c.api.setData({ queryPlanner: { winningPlan: { stage: 'COLLSCAN' } } });
    expect(c.api.analysis.peek().planModel?.summary.engine).toBe('mongodb');
    c.dispose();
  });
});
