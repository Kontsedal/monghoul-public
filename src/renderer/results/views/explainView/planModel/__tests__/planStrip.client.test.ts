import { modeShort, tableNodesOf } from '@renderer/results/views/explainView/planModel/planFormat';
import {
  planFindingsOf,
  planVerdictOf,
  verdictOf
} from '@renderer/results/views/explainView/planModel/planStrip';
import { quietCount, quietShare } from '@renderer/results/views/explainView/planModel/planTable';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import type { PlanModel, PlanSummary } from '@shared/providers/plan/planModel';
import { mongodbModel } from '@tests/helpers/client/mongodbFixtures';
import { model, node } from '@tests/helpers/client/planFixtures';
import { describe, expect, it } from 'vitest';

/** The findings strip: the model's findings, a warning first. */

const JOIN = model(
  node('Sort', { totalMs: 10, loops: 1 }, [
    node('Seq Scan', { totalMs: 6, loops: 1 }, [], { relation: 'sales.orders' }),
    node('Sort', { totalMs: 1, loops: 1 }, [
      node('Seq Scan', { totalMs: 0.5, loops: 1 }, [], { relation: 'sales.customers' })
    ])
  ])
);

/** A finding of the plan model with a weight. */
const finding = (title: string, type: PlanFinding['type'], weight: number): PlanFinding => ({
  ruleId: `test.${title}`,
  type,
  title,
  text: title,
  weight,
  actions: []
});

describe('planFindingsOf', () => {
  it('puts a warning first, then the larger weight, and keeps the order of a tie', () => {
    const findings = [
      finding('Seq Scan on sales.customers', 'info', 0.05),
      finding('Seq Scan on sales.orders', 'warning', 0.6),
      finding('Sort', 'info', 0.4),
      finding('Sort again', 'info', 0.05),
      finding('Uses an index', 'success', 0)
    ];
    expect(planFindingsOf({ ...JOIN, findings }).map((f) => f.title)).toEqual([
      'Seq Scan on sales.orders',
      'Sort',
      // A tie at 5% each: the given order holds.
      'Seq Scan on sales.customers',
      'Sort again',
      'Uses an index'
    ]);
  });

  it('a plan with no findings has none', () => {
    expect(planFindingsOf({ ...JOIN, findings: [] })).toEqual([]);
    expect(planFindingsOf(JOIN)).toEqual([]);
  });
});

describe('the verdict', () => {
  const ran = { engine: 'postgresql', mode: 'analyze', options: [], extras: [] } as PlanSummary;
  const planned = { ...ran, mode: 'estimate' } as PlanSummary;
  const sqlite = { ...ran, engine: 'sqlite' } as PlanSummary;

  it('counts the problems; with none it says no problem was found', () => {
    expect(verdictOf([finding('a', 'warning', 1)], ran)).toBe('1 problem');
    expect(verdictOf([finding('a', 'warning', 1), finding('b', 'warning', 1)], ran)).toBe(
      '2 problems'
    );
    expect(verdictOf([finding('a', 'info', 1), finding('b', 'info', 1)], ran)).toBe(
      'No problem found.'
    );
    expect(verdictOf([finding('a', 'success', 0)], ran)).toBe('No problem found.');
    expect(verdictOf([], ran)).toBe('No problem found.');
  });

  it('says a plan that ran nothing is a plan only', () => {
    const words = 'Plan only: nothing ran, so nothing is measured.';
    expect(verdictOf([], planned)).toBe(words);
    expect(verdictOf([], sqlite)).toBe(words);
    expect(verdictOf([finding('a', 'warning', 1)], planned)).toBe('1 problem');
  });
});

describe('the verdict line', () => {
  const aggregation = mongodbModel('agg-group-exec.7');
  const nodesOf = (m: PlanModel) => tableNodesOf(m);

  it('names the step with the most time when no warning, with its time and share', () => {
    const verdict = planVerdictOf(planFindingsOf(JOIN), JOIN.summary, nodesOf(JOIN), 'time');
    // The most-time sentence first, the clean answer last.
    expect(verdict.lead).toBe('No problem found.');
    expect(verdict.leadLast).toBe(true);
    expect(verdict.check).toBe(true);
    expect(verdict.most).toEqual({
      id: '0.0',
      label: 'Most time',
      name: 'Seq Scan on sales.orders',
      tail: '6.00 ms, 60%'
    });
    expect(verdict.shown).toEqual([]);
  });

  it('says "Most cost" with the share only when nothing ran', () => {
    const cost = model(
      node('Hash Join', { costTotal: 10 }, [
        node('Seq Scan', { costTotal: 6 }, [], { relation: 'orders' }),
        node('Hash', { costTotal: 2 })
      ])
    );
    const planned = { ...cost, summary: { ...cost.summary, mode: 'estimate' as const } };
    const verdict = planVerdictOf([], planned.summary, nodesOf(planned), 'cost');
    expect(verdict.most).toMatchObject({
      label: 'Most cost',
      name: 'Seq Scan on orders',
      tail: '60%'
    });
  });

  it('has no most-time sentence for one step or no measure, and the line is as before', () => {
    const one = model(node('Seq Scan', { totalMs: 5 }, [], { relation: 'orders' }));
    const note = finding('a', 'info', 1);
    const verdict = planVerdictOf([note], one.summary, nodesOf(one), 'time');
    expect(verdict.most).toBeUndefined();
    expect(verdict.shown).toEqual([note]);
    expect(planVerdictOf([], one.summary, nodesOf(one), 'none').most).toBeUndefined();
  });

  it('puts the warning first, and counts what the control opens one time', () => {
    const warn = finding('w', 'warning', 1);
    const notes = [finding('a', 'info', 1), finding('b', 'info', 1)];
    const good = finding('g', 'success', 0);
    const verdict = planVerdictOf([warn, ...notes, good], JOIN.summary, nodesOf(JOIN), 'time');
    expect(verdict.lead).toBe('1 problem');
    expect(verdict.most).toBeUndefined();
    expect(verdict.shown).toEqual([warn]);
    expect(verdict.restWords).toBe('2 notes and 1 good sign');
    const quiet = planVerdictOf([...notes, good], JOIN.summary, nodesOf(JOIN), 'time');
    // The good sign stays in the list behind the count: the most-time sentence takes the line.
    expect(quiet.shown).toEqual([]);
    expect(quiet.rest).toHaveLength(3);
    expect(quiet.restWords).toBe('2 notes and 1 good sign');
    expect(
      planVerdictOf([warn, finding('w2', 'warning', 1)], JOIN.summary, nodesOf(JOIN), 'time')
        .restWords
    ).toBe('1 more problem');
  });

  it('keeps the line as before on a capture whose steps measured 0 ms (MongoDB 7.0)', () => {
    const verdict = planVerdictOf(
      planFindingsOf(aggregation),
      aggregation.summary,
      nodesOf(aggregation),
      'time'
    );
    expect(verdict.most).toBeUndefined();
    expect(verdict.shown).toHaveLength(1);
    expect(verdict.restWords).toBe('1 more note and 1 good sign');
  });
});

describe('the quiet numbers', () => {
  it('quiets a share under 1% and a count of 0, and no other', () => {
    expect(quietShare(0.004)).toBe(true);
    expect(quietShare(0.0099)).toBe(true);
    expect(quietShare(0.01)).toBe(false);
    expect(quietShare(undefined)).toBe(false);
    expect(quietCount(0)).toBe(true);
    expect(quietCount(1)).toBe(false);
    expect(quietCount(undefined)).toBe(false);
  });
});

describe('MongoDB at queryPlanner', () => {
  it('says execution statistics were not requested, never that nothing ran', () => {
    const planned = mongodbModel('find-rejected-planner.7');
    expect(planned.summary.mode).toBe('estimate');
    expect(modeShort(planned.summary)).toBe('Execution statistics were not requested');
    expect(verdictOf([], planned.summary)).toBe(
      'Plan only: execution statistics were not requested.'
    );
    expect(`${modeShort(planned.summary)} ${verdictOf([], planned.summary)}`).not.toMatch(
      /nothing ran/i
    );
  });

  it('keeps "nothing ran" where nothing ran: PostgreSQL plain EXPLAIN and SQLite', () => {
    const pg: PlanSummary = { engine: 'postgresql', mode: 'estimate', options: [], extras: [] };
    const sqlite: PlanSummary = { engine: 'sqlite', mode: 'estimate', options: [], extras: [] };
    expect(modeShort(pg)).toBe('Planned only, nothing ran');
    expect(modeShort(sqlite)).toBe('Planned only, nothing ran');
    expect(verdictOf([], pg)).toMatch(/nothing ran/);
  });
});

describe('the good signs the access line says', () => {
  it('drops the good sign a chip says, by its rule and step', () => {
    const one = model(node('Seq Scan', { totalMs: 0 }, [], { relation: 'orders' }));
    const good = { ...finding('g', 'success', 0), nodeId: '0' };
    const note = finding('a', 'info', 1);
    const verdict = planVerdictOf(
      [good, note],
      one.summary,
      tableNodesOf(one),
      'time',
      undefined,
      new Set(['test.g|0'])
    );
    expect(verdict.shown).toEqual([note]);
    expect(verdict.rest).toEqual([]);
    expect(
      planVerdictOf(
        [good],
        one.summary,
        tableNodesOf(one),
        'time',
        undefined,
        new Set(['test.g|0'])
      ).shown
    ).toEqual([]);
  });
});
