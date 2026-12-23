import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  createPlanHistory,
  historyItemOf,
  measureOf,
  PLAN_HISTORY_MAX,
  timeOfDay
} from '@renderer/features/sqlQuery/plan/providerQuery.planHistory';
import type { PlanSource } from '@renderer/results/views/explainView/explainView.types';
import { sqlitePlanModel } from '@shared/providers/plan/planModel.sqlite';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { ExplainStats } from '@shared/types';
import {
  capturedModel,
  capturedPlan,
  documentOf,
  planResult
} from '@tests/helpers/client/planFixtures';
import { describe, expect, it } from 'vitest';

/**
 * The tab's plan history: the last five plans of its Explain runs, one time each, the older plan
 * the user picks, and the baseline of a compare.
 */

const PLANS = ['pg18-sortspill', 'pg18-hashbatches', 'pg18-nestloop', 'pg18-cte', 'pg18-parallel'];

/** A plan result of `name`, as run `op` at minute `minute` of 14:00 UTC. */
function run(
  op: string,
  name: string,
  minute = 0
): { result: SqlResult; document: Record<string, unknown> } {
  const result = {
    ...planResult('[]'),
    operationId: op,
    executedAt: `2026-11-30T14:${String(minute).padStart(2, '0')}:00.000Z`
  };
  return { result, document: documentOf(capturedPlan(name)) };
}

function setup() {
  const result = signal<SqlResult | null>(null);
  const document = signal<Record<string, unknown> | null>(null);
  const source = signal<PlanSource | undefined>(undefined);
  const stats = signal<ExplainStats | null>(null);
  const host = defineController((ctx) =>
    createPlanHistory(ctx, { result, document, source, stats })
  );
  const c = createTestController(host, {
    deps: {} as never,
    props: undefined as never
  });
  const show = (next: { result: SqlResult; document: Record<string, unknown> }) => {
    result.set(next.result);
    document.set(next.document);
  };
  return {
    api: c.api,
    show,
    result,
    document,
    source,
    stats,
    dispose: c.dispose
  };
}

describe('the history', () => {
  it('keeps each plan result one time, the last five, the oldest first', () => {
    const { api, show } = setup();
    for (const [i, name] of [...PLANS, 'pg15-cte'].entries()) show(run(`op${i}`, name, i));
    // The same result shown again does not join a second time.
    show(run('op5', 'pg15-cte', 5));
    expect(api.entries.peek().map((entry) => entry.id)).toEqual([
      'op1',
      'op2',
      'op3',
      'op4',
      'op5'
    ]);
    expect(api.entries.peek()).toHaveLength(PLAN_HISTORY_MAX);
    expect(api.latest.peek()?.id).toBe('op5');
    expect(api.items.peek()[4]?.label).toMatch(/^Plan 5 of 5 · \d\d:05 · /);
  });

  it('a result that is no plan joins nothing, and a statement known later fills its entry', () => {
    const { api, show, document, source } = setup();
    const first = run('op1', 'pg18-cte');
    show(first);
    expect(api.entries.peek()[0]?.source).toBeUndefined();
    source.set({ raw: '[]', statement: 'SELECT 1' });
    expect(api.entries.peek()).toHaveLength(1);
    expect(api.entries.peek()[0]?.source?.statement).toBe('SELECT 1');
    document.set({ queryPlanner: {} });
    show({ result: { ...first.result, operationId: 'op2' }, document: { queryPlanner: {} } });
    expect(api.entries.peek()).toHaveLength(1);
  });

  it('shows an older plan in the latest place until a new plan comes, and goes back', () => {
    const { api, show } = setup();
    show(run('op1', 'pg18-cte', 1));
    show(run('op2', 'pg18-nestloop', 2));
    api.show('op1');
    expect(api.older.peek()?.id).toBe('op1');
    expect(api.shownId.peek()).toBe('op1');
    api.show('op2');
    expect(api.older.peek()).toBeNull();
    api.show('op1');
    show(run('op3', 'pg18-parallel', 3));
    // A new plan is the one the tab shows.
    expect(api.older.peek()).toBeNull();
    expect(api.shownId.peek()).toBe('op3');
  });

  it("keeps each plan's badge and run time, so an older plan's header follows it", () => {
    const { api, show, stats } = setup();
    stats.set({ planSummary: 'Seq Scan' } as ExplainStats);
    show({
      ...run('op1', 'pg18-cte', 1),
      result: { ...run('op1', 'pg18-cte', 1).result, executionTimeMs: 11 }
    });
    stats.set({ planSummary: 'Index Scan' } as ExplainStats);
    show(run('op2', 'pg18-nestloop', 2));
    api.show('op1');
    expect(api.older.peek()?.stats?.planSummary).toBe('Seq Scan');
    expect(api.older.peek()?.timeMs).toBe(11);
  });

  it('compares the shown plan with a baseline, and none with itself', () => {
    const { api, show, source } = setup();
    source.set({ raw: '[]', statement: 'SELECT 1' });
    show(run('op1', 'pg18-cte', 1));
    show(run('op2', 'pg18-nestloop', 2));
    api.compareWith('op1');
    const baseline = api.baseline.peek();
    expect(baseline?.id).toBe('op1');
    expect(baseline?.words).toMatch(/^plan 1 of 2, \d\d:01$/);
    expect(baseline?.statement).toBe('SELECT 1');
    api.show('op1');
    expect(api.baseline.peek()).toBeNull();
    api.show('op2');
    api.compareWith(null);
    expect(api.baseline.peek()).toBeNull();
  });
});

describe('the words of a plan', () => {
  it('its time of day, and its total: the time, the cost, the rows to read or the steps', () => {
    expect(timeOfDay('2026-11-30T14:02:00.000Z')).toMatch(/^\d\d:02$/);
    expect(
      measureOf({
        ...capturedModel('pg18-cte'),
        summary: { ...capturedModel('pg18-cte').summary, executionMs: 10.4 }
      })
    ).toBe('10.4 ms');
    const estimate = capturedModel('pg18-cte', { mode: 'estimate', options: [] });
    expect(
      measureOf({
        ...estimate,
        summary: { ...estimate.summary, executionMs: undefined, cost: 1204 }
      })
    ).toBe('cost 1,204');
    const sqlite = sqlitePlanModel({
      nodeType: 'QUERY PLAN',
      children: [{ nodeType: 'SCAN t', children: [] }]
    });
    expect(measureOf(sqlite)).toBe('1 step');
  });
});

describe('the mode word of a history row', () => {
  /** An entry whose plan has `summary`, with a time so the measure is the time. */
  const entry = (summary: Record<string, unknown>) =>
    ({
      id: 'op',
      at: '2026-11-30T14:00:00.000Z',
      model: { summary: { executionMs: 3, ...summary } }
    }) as never;

  it("uses MongoDB's own words, as its Explain menu does", () => {
    const word = (verbosity: string, mode: string) =>
      historyItemOf(entry({ engine: 'mongodb', mode, options: [verbosity] }), 0, 1).mode;
    expect(word('queryPlanner', 'estimate')).toBe('Query planner');
    expect(word('executionStats', 'analyze')).toBe('Execution stats');
    expect(word('allPlansExecution', 'analyze')).toBe('All plans');
  });

  it('keeps Analyze and Estimate for the SQL engines', () => {
    const word = (mode: string) =>
      historyItemOf(entry({ engine: 'postgresql', mode, options: [] }), 0, 1).mode;
    expect(word('analyze')).toBe('Analyze');
    expect(word('estimate')).toBe('Estimate');
  });
});
