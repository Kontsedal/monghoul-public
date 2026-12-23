/**
 * The colour roles of the plan view: heat by a step's own share, bad and good from the
 * findings and the rules' constants, a compare's change past its threshold, and the readout.
 */
import {
  CHANGE_MIN_MS,
  changeToneOf,
  HOT_SHARE,
  heatOf,
  MISESTIMATE_SECOND,
  panelWordsBad,
  READOUT_RULES,
  readoutToneOf,
  stepColorsOf,
  verdictToneOf,
  WARM_SHARE
} from '@renderer/results/views/explainView/planModel/planColor';
import { comparePlans } from '@renderer/results/views/explainView/planModel/planCompare';
import {
  planReadout,
  tableNodesOf
} from '@renderer/results/views/explainView/planModel/planFormat';
import { keyRowsOf } from '@renderer/results/views/explainView/planModel/planPanel';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import { mongodbModel } from '@tests/helpers/client/mongodbFixtures';
import { capturedModel, model, node } from '@tests/helpers/client/planFixtures';
import { describe, expect, it } from 'vitest';

const finding = (ruleId: string, type: PlanFinding['type'], nodeId?: string): PlanFinding => ({
  ruleId,
  type,
  ...(nodeId === undefined ? {} : { nodeId }),
  title: ruleId,
  text: '',
  weight: 0,
  actions: []
});

describe('heat', () => {
  it('is neutral under 10%, warm from 10% and hot from 50% of the plan', () => {
    expect([WARM_SHARE, HOT_SHARE]).toEqual([0.1, 0.5]);
    expect(heatOf(undefined)).toBe('cool');
    expect(heatOf(0.099)).toBe('cool');
    expect(heatOf(0.1)).toBe('warm');
    expect(heatOf(0.499)).toBe('warm');
    expect(heatOf(0.5)).toBe('hot');
  });

  it("takes a step's own share, not its branch's", () => {
    const m = model(
      node('Hash Join', { totalMs: 10 }, [
        node('Seq Scan', { totalMs: 6 }),
        node('Hash', { totalMs: 3 }, [node('Seq Scan', { totalMs: 2 })])
      ])
    );
    const colors = stepColorsOf(tableNodesOf(m), []);
    // The join's own 1 ms of 10 is 10%; the scan's 6 ms is 60%; the hash's own 1 ms is 10%.
    expect(colors.get('0')?.heat).toBe('warm');
    expect(colors.get('0.0')?.heat).toBe('hot');
    expect(colors.get('0.1')?.heat).toBe('warm');
    expect(colors.get('0.1.0')?.heat).toBe('warm');
  });

  it('heats the step that holds the time also in a plan of one or two steps', () => {
    // The heat is a neutral ramp now, no alarm colour: a collection scan's 100% bar is hot.
    const two = model(node('Limit', { totalMs: 10 }, [node('Seq Scan', { totalMs: 9 })]));
    expect([...stepColorsOf(tableNodesOf(two), []).values()].map((c) => c.heat)).toEqual([
      'warm',
      'hot'
    ]);
    const one = model(node('COLLSCAN', { totalMs: 2390 }), 'mongodb');
    expect(stepColorsOf(tableNodesOf(one), []).get('0')?.heat).toBe('hot');
  });
});

describe('bad and good, from the findings', () => {
  const m = model(
    node('Nested Loop', { totalMs: 10 }, [
      node('Seq Scan', { totalMs: 5 }, [], { relation: 'orders' }),
      node('Index Scan', { totalMs: 4 }, [], { relation: 'users', index: 'users_pkey' })
    ])
  );
  const nodes = tableNodesOf(m);

  it("tints a full scan's name only where its rule's warning sits", () => {
    expect(stepColorsOf(nodes, [finding('pg.filtered-scan', 'warning', '0.0')]).get('0.0')).toEqual(
      {
        heat: 'hot',
        name: 'bad',
        examined: 'bad'
      }
    );
    // A note of the same rule is no problem: the name stays neutral.
    expect(stepColorsOf(nodes, [finding('sq.full-scan', 'info', '0.0')]).get('0.0')?.name).toBe(
      undefined
    );
    // A warning of another rule draws its mark, not a tinted name.
    expect(stepColorsOf(nodes, [finding('pg.inner-loop', 'warning', '0.0')]).get('0.0')).toEqual({
      heat: 'hot'
    });
  });

  it('tints a step that wrote to disk', () => {
    expect(stepColorsOf(nodes, [finding('pg.spill', 'warning', '0')]).get('0')?.name).toBe('bad');
    expect(stepColorsOf(nodes, [finding('mg.disk-spill', 'warning', '0')]).get('0')?.name).toBe(
      'bad'
    );
  });

  it('greens no index name: green is the better of a compare and a direct index chip only', () => {
    const colors = stepColorsOf(nodes, [finding('pg.uses-index', 'success', '0.1')]);
    expect(Object.keys(colors.get('0.1') ?? {})).not.toContain('index');
  });

  it("gives a misestimate two levels, from the rule's factor and ten times it", () => {
    expect(MISESTIMATE_SECOND).toBe(100);
    const at = (factor: number) =>
      model(
        node('Hash Join', { totalMs: 10 }, [
          node('Seq Scan', {
            totalMs: 5,
            rowsActual: factor,
            rowsEstimated: 1,
            misestimate: { factor, direction: 'under' }
          })
        ])
      );
    const level = (factor: number, rule = 'pg.misestimate') =>
      stepColorsOf(tableNodesOf(at(factor)), [finding(rule, 'warning', '0.0')]).get('0.0')
        ?.misestimate;
    expect(level(12)).toBe(1);
    expect(level(100)).toBe(2);
    // No rule fired on the step: no colour, whatever the factor.
    expect(level(500, 'pg.inner-loop')).toBe(undefined);
  });

  it('says the verdict: bad with a problem, good with a good sign alone', () => {
    expect(verdictToneOf([finding('x', 'warning'), finding('y', 'success')])).toBe('bad');
    expect(verdictToneOf([finding('y', 'success'), finding('z', 'info')])).toBe('good');
    expect(verdictToneOf([finding('z', 'info')])).toBe(undefined);
  });
});

describe('a compare', () => {
  it(`colours a change of 25% or more, and a time also by ${CHANGE_MIN_MS} ms or more`, () => {
    expect(changeToneOf(10.4, 2.31, 'ms')).toBe('good');
    expect(changeToneOf(2.31, 10.4, 'ms')).toBe('bad');
    expect(changeToneOf(10, 8.5, 'ms')).toBe(undefined);
    expect(changeToneOf(0.02, 0.04, 'ms')).toBe(undefined);
    expect(changeToneOf(100, 125, 'count')).toBe('bad');
    expect(changeToneOf(100, 124, 'count')).toBe(undefined);
    expect(changeToneOf(0, 0, 'count')).toBe(undefined);
    expect(changeToneOf(undefined, 4, 'ms')).toBe(undefined);
  });

  it("colours each step's measure against the older plan's", () => {
    const before = model(
      node('Hash Join', { totalMs: 10 }, [node('Seq Scan', { totalMs: 9 }, [], { relation: 'a' })])
    );
    const after = model(
      node('Hash Join', { totalMs: 3 }, [node('Seq Scan', { totalMs: 2 }, [], { relation: 'a' })])
    );
    const compare = comparePlans(before, after);
    const colors = stepColorsOf(tableNodesOf(after), [], compare, 'time');
    expect(colors.get('0.0')?.change).toBe('good');
    // The join's own time went from 1 ms to 1 ms.
    expect(colors.get('0')?.change).toBe(undefined);
  });

  it('has no heat while a compare is on: the change colours are the message', () => {
    const steps = (ms: number) =>
      model(
        node('Hash Join', { totalMs: ms }, [
          node('Seq Scan', { totalMs: ms * 0.6 }, [], { relation: 'a' }),
          node('Hash', { totalMs: ms * 0.3 }, [node('Seq Scan', { totalMs: ms * 0.2 })])
        ])
      );
    const after = steps(10);
    const nodes = tableNodesOf(after);
    expect(stepColorsOf(nodes, []).get('0.0')?.heat).toBe('hot');
    const compared = stepColorsOf(nodes, [], comparePlans(steps(40), after), 'time');
    expect([...compared.values()].map((c) => c.heat)).toEqual(['cool', 'cool', 'cool', 'cool']);
    expect(compared.get('0.0')?.change).toBe('good');
  });

  it("colours the readout's time by the change, and keeps the older value apart", () => {
    const before = capturedModel('pg18-cte');
    const after = {
      ...before,
      summary: { ...before.summary, executionMs: (before.summary.executionMs ?? 1) * 3 }
    };
    const item = comparePlans(before, after).readout.find((i) => i.label === 'Execution');
    expect(item?.previous).toBeDefined();
    expect(item?.value).toBe(`${item?.previous} → ${item?.current}`);
    expect(item && readoutToneOf(item, [])).toBe('bad');
  });
});

describe('the readout', () => {
  /** A readout of each key a rule is about: MongoDB's Docs examined, ClickHouse's Rows read. */
  const clickhouse = model(node('ReadFromMergeTree', { totalMs: 5 }), 'clickhouse');
  const readouts = [
    ...planReadout(mongodbModel('find-collscan-exec.7')),
    ...planReadout({
      ...clickhouse,
      summary: {
        ...clickhouse.summary,
        executionMs: 5,
        extras: [{ group: 'Run', label: 'Rows read', value: 27650 }]
      }
    })
  ];

  it('gives every number a rule is about its key, and the bad tone for each of its rules', () => {
    for (const [key, rules] of Object.entries(READOUT_RULES)) {
      const item = readouts.find((each) => each.key === key);
      expect(item, `no readout item has the key ${key}`).toBeDefined();
      for (const rule of rules) {
        expect(item && readoutToneOf(item, [finding(rule, 'warning')]), `${key} ${rule}`).toBe(
          'bad'
        );
      }
    }
  });

  it("keys the colour by the item's key, not its words", () => {
    const item = readouts.find((each) => each.key === 'docsExamined');
    const renamed = { ...(item ?? { label: '', value: '', tooltip: '' }), label: 'Documents read' };
    expect(readoutToneOf(renamed, [finding('mg.collscan', 'warning')])).toBe('bad');
    const { key: _key, ...unkeyed } = renamed;
    expect(readoutToneOf(unkeyed, [finding('mg.collscan', 'warning')])).toBe(undefined);
  });

  it("colours a panel row's words by the row's key", () => {
    const scan = node('Seq Scan', {
      totalMs: 5,
      rowsRead: 2400,
      rowsActual: 10,
      rowsEstimated: 1000,
      misestimate: { factor: 100, direction: 'over' }
    });
    const rows = keyRowsOf(scan, 'postgresql');
    const read = rows.find((row) => row.key === 'examined');
    const estimate = rows.find((row) => row.key === 'estimate');
    expect(read && estimate).toBeTruthy();
    const colors = { heat: 'cool' as const, examined: 'bad' as const, misestimate: 2 as const };
    expect(read && panelWordsBad(read, colors)).toBe(true);
    expect(estimate && panelWordsBad(estimate, colors)).toBe(true);
    expect(read && panelWordsBad(read, { heat: 'cool' })).toBe(false);
  });

  it('colours Docs examined where a rule found the waste, and nothing else', () => {
    const readout = planReadout(mongodbModel('find-collscan-exec.7'));
    const tones = (findings: PlanFinding[]) =>
      readout.flatMap((item) => {
        const tone = readoutToneOf(item, findings);
        return tone ? [[item.label, tone]] : [];
      });
    // The capture's scan kept most of what it read: a note, so no colour.
    expect(tones([finding('mg.collscan', 'info', '0')])).toEqual([]);
    expect(tones([finding('mg.collscan', 'warning', '0')])).toEqual([['Docs examined', 'bad']]);
  });
});
