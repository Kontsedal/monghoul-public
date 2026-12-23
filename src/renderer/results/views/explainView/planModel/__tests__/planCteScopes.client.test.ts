/**
 * Two subqueries each define a CTE `x` with readers of their own. A reader's
 * tooltip names the scan that ran its own scope's CTE, never the other scope's.
 */
import {
  cteReaderNote,
  type TimeLayout,
  timeLayout
} from '@renderer/results/views/explainView/planModel/planTime';
import { postgresqlPlanModel } from '@shared/providers/plan/planModel.postgresql';
import { readPostgresqlPlan } from '@shared/providers/postgresql/postgresqlPlan';
import { planResult } from '@tests/helpers/client/planFixtures';
import { describe, expect, it } from 'vitest';

const scope = (alias: string, owner: string, reader: string) => ({
  'Node Type': 'Subquery Scan',
  'Parent Relationship': 'Member',
  Alias: alias,
  'Actual Total Time': 5,
  'Actual Rows': 1,
  'Actual Loops': 1,
  Plans: [
    {
      'Node Type': 'Nested Loop',
      'Parent Relationship': 'Subquery',
      'Actual Total Time': 5,
      'Actual Rows': 1,
      'Actual Loops': 1,
      Plans: [
        {
          'Node Type': 'Seq Scan',
          'Parent Relationship': 'InitPlan',
          'Subplan Name': 'CTE x',
          'Relation Name': 't',
          Alias: 't',
          'Actual Total Time': 3,
          'Actual Rows': 1,
          'Actual Loops': 1
        },
        {
          'Node Type': 'CTE Scan',
          'Parent Relationship': 'Outer',
          'CTE Name': 'x',
          Alias: owner,
          'Actual Total Time': 4,
          'Actual Rows': 1,
          'Actual Loops': 1
        },
        {
          'Node Type': 'CTE Scan',
          'Parent Relationship': 'Inner',
          'CTE Name': 'x',
          Alias: reader,
          'Actual Total Time': 0.1,
          'Actual Rows': 1,
          'Actual Loops': 1
        }
      ]
    }
  ]
});

const PLAN = JSON.stringify([
  {
    Plan: {
      'Node Type': 'Append',
      'Actual Total Time': 10,
      'Actual Rows': 2,
      'Actual Loops': 1,
      Plans: [scope('s1', 'a', 'b'), scope('s2', 'c', 'd')]
    },
    'Execution Time': 10
  }
]);

describe('the CTE notes of two scopes', () => {
  it("names the scan that ran the reader's own scope's CTE", () => {
    const plan = readPostgresqlPlan(planResult(PLAN));
    if (!plan) throw new Error('no plan');
    const layout = timeLayout(postgresqlPlanModel(plan)) as TimeLayout;
    const bars = layout.bands.flatMap((band) => band.bars);
    const note = (alias: string) =>
      cteReaderNote(bars.find((bar) => bar.node.alias === alias) as (typeof bars)[number], bars);
    expect(note('a')).toBeUndefined();
    expect(note('c')).toBeUndefined();
    expect(note('b')).toMatch(/CTE Scan a ran it/);
    expect(note('d')).toMatch(/CTE Scan c ran it/);
  });
});
