import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  createProviderPlan,
  planMembers
} from '@renderer/features/sqlQuery/plan/providerQuery.plan';
import { rawPlanText } from '@renderer/features/sqlQuery/plan/providerQuery.planMember';
import { postgresqlPlanOf } from '@renderer/results/views/explainView/planModel/explainView.postgresql';
import type { RunPlacement } from '@renderer/workspace/providers/runSubmissions.types';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * The plan view of a draft: a plan result opens on the plan; a pick of Table or JSON holds for that
 * result only; MongoDB's Explain member lives on the plan. The plan's chunk loads once here, so
 * each plan builds its member in the same turn.
 */

beforeAll(async () => {
  await planMembers.load();
});

function resultOf(operationId: string, cell: string, name = 'QUERY PLAN'): SqlResult {
  return {
    version: 1,
    providerId: 'postgresql',
    operationId,
    requestDigest: 'd',
    status: 'success',
    executedAt: 'x',
    executionTimeMs: 1,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    payload: {
      kind: 'tabular',
      columns: [
        {
          id: 'c0',
          ordinal: 0,
          name,
          typeOid: 114,
          typeName: 'json',
          format: 'postgres-text',
          category: 'json'
        }
      ],
      rows: [[cell]],
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  };
}

const PLAN = JSON.stringify([
  { Plan: { 'Node Type': 'Seq Scan', 'Relation Name': 'orders', 'Plan Rows': 4 } }
]);

function setup(draft?: ProviderQueryTab) {
  const result = signal<SqlResult | null>(resultOf('op-1', PLAN));
  // The Interface settings' hidden ids, read inside the plan's computed.
  const hidden = signal<ReadonlySet<string>>(new Set());
  const features = { isVisible: (id: string) => !hidden.value.has(id) };
  const placed = signal<ReadonlyMap<string, RunPlacement>>(new Map());
  const host = defineController((ctx) =>
    createProviderPlan(ctx, { result, tabId: 'tab-1', placed, draft: signal(draft) })
  );
  const c = createTestController(host, {
    deps: { features } as never,
    props: undefined as never
  });
  return { ...c.api, result, hidden, placed };
}

describe('the plan view and the Interface settings', () => {
  it('a picked view the settings hide gives way to the plan, and the Explain member follows', () => {
    const p = setup();
    p.setView('raw');
    expect(p.explain.items.peek()).toHaveLength(0);
    p.hidden.set(new Set(['result.view.raw']));
    expect(p.view.peek()).toBe('plan');
    expect(p.explain.items.peek()).toHaveLength(1);
  });

  it('a hidden Explain view opens the plan on Table', () => {
    const p = setup();
    p.hidden.set(new Set(['result.view.advanced_explain']));
    expect(p.view.peek()).toBe('table');
    expect(p.explain.items.peek()).toHaveLength(0);
  });
});

describe('the plan view of a draft', () => {
  it('a plan result opens on the plan, with its document, its badge and the Explain member', () => {
    const p = setup();
    expect(p.view.peek()).toBe('plan');
    expect(postgresqlPlanOf(p.document.peek()!)?.relation).toBe('orders');
    expect(p.stats.peek()).toMatchObject({ planSummary: 'Seq Scan', estimate: { rows: 4 } });
    expect(p.explain.items.peek()).toHaveLength(1);
  });

  it('Table or JSON holds for this result; the next plan opens on the plan again', () => {
    const p = setup();
    p.setView('raw');
    expect(p.view.peek()).toBe('raw');
    expect(p.explain.items.peek()).toHaveLength(0);
    p.setView('plan');
    expect(p.view.peek()).toBe('plan');
    p.setView('table');
    p.result.set(resultOf('op-2', PLAN));
    expect(p.view.peek()).toBe('plan');
  });

  it('a result that is not a plan has no plan view', () => {
    const p = setup();
    p.result.set(resultOf('op-3', PLAN, 'plan'));
    expect(p.view.peek()).toBeNull();
    expect(p.document.peek()).toBeNull();
    expect(p.stats.peek()).toBeNull();
    expect(p.explain.items.peek()).toHaveLength(0);
    p.result.set(null);
    expect(p.view.peek()).toBeNull();
    p.setView('table');
    expect(p.view.peek()).toBeNull();
  });

  it('a test-sql plan-shaped result has no plan view: the engine has no plan reader', () => {
    const p = setup();
    p.result.set({ ...resultOf('op-4', PLAN), providerId: 'test-sql' } as SqlResult);
    expect(p.view.peek()).toBeNull();
    expect(p.plan.peek()).toBeNull();
    expect(p.document.peek()).toBeNull();
    expect(p.stats.peek()).toBeNull();
    expect(p.explain.items.peek()).toHaveLength(0);
  });
});

describe("the plan's source for its copies", () => {
  it("is the server's one cell, and the statement when this window ran the result", () => {
    const p = setup();
    expect(p.source.peek()).toEqual({ raw: PLAN });
    p.placed.set(
      new Map([
        [
          'tab-1',
          {
            operationId: 'op-1',
            executedText: 'EXPLAIN (FORMAT JSON) SELECT 1',
            sourceStartUtf16: 0,
            sourceEndUtf16: 8,
            prefixUtf16: 22,
            requestRevision: 1
          }
        ]
      ])
    );
    expect(p.source.peek()).toEqual({ raw: PLAN, statement: 'SELECT 1' });
    p.result.set(resultOf('op-2', PLAN));
    expect(p.source.peek()).toEqual({ raw: PLAN });
    p.result.set(resultOf('op-3', PLAN, 'plan'));
    expect(p.source.peek()).toBeUndefined();
  });

  it("SQLite's rows read as tab-separated lines under the column names", () => {
    const steps = {
      ...resultOf('op', ''),
      payload: {
        kind: 'tabular',
        columns: [{ name: 'id' }, { name: 'detail' }],
        rows: [
          ['3', 'SCAN o'],
          ['9', null]
        ],
        completeness: {}
      }
    } as unknown as SqlResult;
    expect(rawPlanText(steps)).toBe(['id\tdetail', '3\tSCAN o', '9\t'].join('\n'));
    expect(rawPlanText(null)).toBeUndefined();
  });
});

describe("the draft's text of a plan this window did not run", () => {
  const draftOf = (requestRevision: number) =>
    ({ requestRevision, request: { text: 'SELECT * FROM sales.orders' } }) as ProviderQueryTab;

  it('names the tables when the run read the draft of the same revision, and else nothing', () => {
    const p = setup(draftOf(1));
    p.result.set({ ...resultOf('op-1', PLAN), requestRevision: 1 });
    expect(p.source.peek()).toEqual({ raw: PLAN, names: 'SELECT * FROM sales.orders' });
    p.result.set({ ...resultOf('op-2', PLAN), requestRevision: 2 });
    expect(p.source.peek()).toEqual({ raw: PLAN });
  });
});
