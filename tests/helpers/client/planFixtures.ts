/**
 * Plans for the plan view's tests: the captured PostgreSQL plans read as the view reads a result,
 * and a builder of small hand-made plan models.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { postgresqlExplainDocument } from '@renderer/results/views/explainView/planModel/explainView.postgresql';
import { derivePlanMetrics } from '@shared/providers/plan/planMath';
import type {
  PlanEngine,
  PlanMetrics,
  PlanModel,
  PlanNode
} from '@shared/providers/plan/planModel';
import { postgresqlPlanModel } from '@shared/providers/plan/planModel.postgresql';
import {
  type PostgresqlPlanNode,
  readPostgresqlPlan
} from '@shared/providers/postgresql/postgresqlPlan';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import type { SqlResult } from '@shared/providers/sql/sqlResult';

export const ANALYZE: SqlExplainRequest = { mode: 'analyze', options: ['ANALYZE', 'BUFFERS'] };

/** A result whose one JSON cell is `text`, as Explain answers it. */
export function planResult(text: string, explain: SqlExplainRequest | null = ANALYZE): SqlResult {
  return {
    version: 1,
    providerId: 'postgresql',
    operationId: 'op',
    requestDigest: 'd',
    status: 'success',
    executedAt: '2026-11-30T00:00:00.000Z',
    executionTimeMs: 40,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    command: 'EXPLAIN',
    ...(explain ? { explain } : {}),
    payload: {
      kind: 'tabular',
      columns: [
        {
          id: 'c0',
          ordinal: 0,
          name: 'QUERY PLAN',
          typeOid: 114,
          typeName: 'json',
          format: 'postgres-text',
          category: 'json'
        }
      ],
      rows: [[text]],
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

/** The text of a captured plan. */
export const capturedText = (name: string): string =>
  readFileSync(join(process.cwd(), 'tests/fixtures/postgresql/plans', `${name}.json`), 'utf8');

/** A captured plan as the reader gives it. */
export function capturedPlan(name: string, explain: SqlExplainRequest | null = ANALYZE) {
  const plan = readPostgresqlPlan(planResult(capturedText(name), explain));
  if (!plan) throw new Error(`no plan in ${name}`);
  return plan;
}

/** A captured plan's model. */
export const capturedModel = (name: string, explain: SqlExplainRequest | null = ANALYZE) =>
  postgresqlPlanModel(capturedPlan(name, explain));

/** The Explain view's document of a plan, as the provider plan gives it. */
export const documentOf = (plan: PostgresqlPlanNode): Record<string, unknown> =>
  postgresqlExplainDocument(plan);

/** A hand-made node: its kind, its metrics and its children, ids from its place. */
export function node(
  kind: string,
  metrics: PlanMetrics = {},
  children: PlanNode[] = [],
  extra: Partial<PlanNode> = {}
): PlanNode {
  return {
    id: '',
    kind,
    children,
    metrics,
    conditions: [],
    extras: [],
    approximate: false,
    ...extra
  };
}

/** Gives each node its path id, `0`, `0.1`, `0.1.0`, as the adapters do. */
function withIds(root: PlanNode, id = '0'): PlanNode {
  return { ...root, id, children: root.children.map((child, i) => withIds(child, `${id}.${i}`)) };
}

/** A hand-made model with its derived numbers. */
export function model(root: PlanNode, engine: PlanEngine = 'postgresql'): PlanModel {
  return {
    summary: { engine, mode: 'analyze', options: ['ANALYZE'], extras: [] },
    root: derivePlanMetrics(withIds(root))
  };
}
