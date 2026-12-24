import type { ClickhousePlanNode } from '@shared/providers/clickhouse/clickhousePlan';
import {
  capPlanDepth,
  MORE_STEPS,
  moreStepsText,
  PLAN_DEPTH_MAX
} from '@shared/providers/plan/planDepth';
import type { PlanModel, PlanNode } from '@shared/providers/plan/planModel';
import { clickhousePlanModel } from '@shared/providers/plan/planModel.clickhouse';
import { postgresqlPlanModel } from '@shared/providers/plan/planModel.postgresql';
import { sqlitePlanModel } from '@shared/providers/plan/planModel.sqlite';
import type { PostgresqlPlanNode } from '@shared/providers/postgresql/postgresqlPlan';
import { SQLITE_PLAN_ROOT, type SqlitePlanNode } from '@shared/providers/sqlite/sqlitePlan';
import { describe, expect, it } from 'vitest';

/**
 * The deepest level a plan model holds: a plan of 10,000 levels, as the parsers allow, goes
 * through every engine's adapter with no stack overflow, and one "More steps" node says how many
 * steps it does not draw.
 */

const DEEP = 10_000;

/** A chain of `levels` nodes under a root, each made by `make`. */
function chainOf<T extends { children: T[] }>(levels: number, make: (children: T[]) => T): T {
  let node = make([]);
  for (let i = 0; i < levels; i++) node = make([node]);
  return node;
}

/** The deepest node of a model and its level. */
function deepest(model: PlanModel): { node: PlanNode; level: number } {
  let node = model.root;
  let level = 0;
  while (node.children[0]) {
    node = node.children[0];
    level++;
  }
  return { node, level };
}

describe('capPlanDepth', () => {
  it('keeps a plan that is not too deep as it is, and cuts a deeper one with its count', () => {
    const shallow = chainOf<{ nodeType: string; children: { nodeType: string; children: [] }[] }>(
      3,
      (children) => ({ nodeType: 'x', children: children as never })
    );
    expect(capPlanDepth(shallow, () => ({ nodeType: MORE_STEPS, children: [] })).root).toBe(
      shallow
    );
    type Raw = { nodeType: string; children: Raw[] };
    const deep = chainOf<Raw>(DEEP, (children) => ({ nodeType: 'x', children }));
    const { root, hidden } = capPlanDepth<Raw>(deep, () => ({
      nodeType: MORE_STEPS,
      children: []
    }));
    let node = root;
    let level = 0;
    while (node.children[0]) {
      node = node.children[0];
      level++;
    }
    expect(level).toBe(PLAN_DEPTH_MAX + 1);
    expect(node.nodeType).toBe(MORE_STEPS);
    expect(hidden(node)).toBe(DEEP - PLAN_DEPTH_MAX);
  });
});

describe("every engine's adapter holds a plan of 10,000 levels", () => {
  const expectCut = (model: PlanModel, levelOfRoot = 0) => {
    const { node, level } = deepest(model);
    expect(level).toBe(PLAN_DEPTH_MAX + 1 + levelOfRoot);
    expect(node.kind).toBe(MORE_STEPS);
    expect(node.description).toBe(moreStepsText(DEEP - PLAN_DEPTH_MAX));
  };

  it('PostgreSQL', () => {
    const plan = chainOf<PostgresqlPlanNode>(DEEP, (children) => ({
      nodeType: 'Result',
      rows: 1,
      totalCost: 1,
      actualRows: 1,
      actualLoops: 1,
      actualTotalTime: 1,
      children
    }));
    expectCut(postgresqlPlanModel(plan));
  });

  it('ClickHouse', () => {
    const plan = chainOf<ClickhousePlanNode>(DEEP, (children) => ({
      nodeType: 'Expression',
      indexes: [],
      children
    }));
    expectCut(clickhousePlanModel(plan));
  });

  it('SQLite', () => {
    const plan: SqlitePlanNode = {
      nodeType: SQLITE_PLAN_ROOT,
      children: [
        chainOf<SqlitePlanNode>(DEEP - 1, (children) => ({ nodeType: 'SCAN t', children }))
      ]
    };
    expectCut(sqlitePlanModel(plan));
  });
});
