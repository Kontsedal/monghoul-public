/**
 * Every action a rule of the four engines writes, over the captured plans: an action
 * with a statement draws a button, so its label is a short verb phrase with no full stop, and the
 * explaining sentence is `why`, text above the statement.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseClickhousePlan } from '@shared/providers/clickhouse/clickhousePlan';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import { clickhousePlanModel } from '@shared/providers/plan/planModel.clickhouse';
import { postgresqlPlanModel } from '@shared/providers/plan/planModel.postgresql';
import { sqlitePlanModel } from '@shared/providers/plan/planModel.sqlite';
import type { PostgresqlPlanNode } from '@shared/providers/postgresql/postgresqlPlan';
import { SQLITE_PLAN_ROOT, type SqlitePlanNode } from '@shared/providers/sqlite/sqlitePlan';
import { mongodbModel } from '@tests/helpers/client/mongodbFixtures';
import { capturedModel, capturedText } from '@tests/helpers/client/planFixtures';
import { describe, expect, it } from 'vitest';

/** The longest label a button takes in the step panel's 340 px. */
const LABEL_MAX = 28;

const names = (dir: string, ext: string) =>
  readdirSync(join(process.cwd(), dir))
    .filter((file) => file.endsWith(ext))
    .map((file) => file.slice(0, -ext.length));

/** The findings of every captured plan of the four engines, and the cases no capture holds. */
function allFindings(): Array<[string, PlanFinding]> {
  const out: Array<[string, PlanFinding]> = [];
  const add = (where: string, findings: readonly PlanFinding[] | undefined) => {
    for (const finding of findings ?? []) out.push([where, finding]);
  };
  for (const name of names('tests/fixtures/mongodbExplains', '.json')) {
    add(name, mongodbModel(name).findings);
  }
  for (const name of names('tests/fixtures/postgresql/plans', '.json')) {
    // A capture the reader cannot read as an ANALYZE has no findings to walk.
    if (!capturedText(name).includes('"Plan"')) continue;
    try {
      add(name, capturedModel(name).findings);
    } catch {
      // Not a plan this reader takes.
    }
  }
  for (const file of readdirSync(join(process.cwd(), 'tests/fixtures/clickhouse/explain'))) {
    const plan = parseClickhousePlan(
      readFileSync(join(process.cwd(), 'tests/fixtures/clickhouse/explain', file), 'utf8')
    );
    if (plan) add(file, clickhousePlanModel(plan).findings);
  }
  // SQLite: an automatic index, a temporary B-tree, a correlated subquery and a join with no
  // statistics, the lines SQLite 3.53 gave for a probe.
  const step = (nodeType: string, children: SqlitePlanNode[] = []): SqlitePlanNode => ({
    nodeType,
    children
  });
  add(
    'sqlite',
    sqlitePlanModel({
      ...step(SQLITE_PLAN_ROOT, [
        step('SCAN o'),
        step('SEARCH c USING AUTOMATIC COVERING INDEX (id=?)'),
        step('USE TEMP B-TREE FOR ORDER BY'),
        step('CORRELATED SCALAR SUBQUERY 1', [step('SCAN orders')])
      ])
    }).findings
  );
  // PostgreSQL's Incremental Sort under a Limit.
  const scan: PostgresqlPlanNode = {
    nodeType: 'Index Scan',
    relation: 'orders',
    schema: 'sales',
    index: 'orders_ordered_at_idx',
    children: []
  };
  add(
    'incremental',
    postgresqlPlanModel(
      {
        nodeType: 'Limit',
        rows: 10,
        children: [
          {
            nodeType: 'Incremental Sort',
            rows: 10,
            relation: undefined,
            sortKey: ['ordered_at DESC', 'total'],
            presortedKey: ['ordered_at'],
            children: [scan]
          } as PostgresqlPlanNode
        ]
      },
      'SELECT * FROM sales.orders ORDER BY ordered_at DESC, total LIMIT 10'
    ).findings
  );
  return out;
}

describe("a statement's button", () => {
  const findings = allFindings();

  it('walks findings with statements', () => {
    expect(findings.some(([, f]) => f.actions.some((action) => action.sql))).toBe(true);
  });

  it('is a short verb phrase with no full stop, and the sentence is text', () => {
    for (const [where, finding] of findings) {
      for (const action of finding.actions) {
        if (!action.sql) continue;
        const label = `${where} ${finding.ruleId}: ${action.label}`;
        expect([label, action.label.length <= LABEL_MAX]).toEqual([label, true]);
        expect([label, action.label.endsWith('.')]).toEqual([label, false]);
        expect([label, action.label.startsWith('Copy ')]).toEqual([label, true]);
      }
    }
  });
});
