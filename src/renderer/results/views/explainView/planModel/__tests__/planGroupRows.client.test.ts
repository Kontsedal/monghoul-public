/**
 * The group rows of the plan view: two groups of one family and two shapes, a finding inside a
 * member, a filter on the group's own words, no groups in a compare, and the most-time step taken
 * from the plan's own steps.
 */
import {
  groupedRoots,
  groupingOf,
  isGroupId
} from '@renderer/results/views/explainView/planModel/planGroups';
import { mostStepOf } from '@renderer/results/views/explainView/planModel/planStrip';
import { visiblePlanRows } from '@renderer/results/views/explainView/planModel/planTable';
import {
  type TimeLayout,
  timeLayout
} from '@renderer/results/views/explainView/planModel/planTime';
import { foldTimeGroups } from '@renderer/results/views/explainView/planModel/planTimeFold';
import { planModelNodes } from '@shared/providers/plan/planMath';
import type { PlanNode } from '@shared/providers/plan/planModel';
import { model, node } from '@tests/helpers/client/planFixtures';
import { describe, expect, it } from 'vitest';

const scan = (i: number, or: boolean, ms = 0.01) =>
  node(
    'Bitmap Heap Scan',
    { totalMs: ms, loops: 1 },
    or
      ? [
          node('BitmapOr', { totalMs: ms / 10, loops: 1 }, [
            node('Bitmap Index Scan', { totalMs: 0, loops: 1 }, [], { index: `a${i}` }),
            node('Bitmap Index Scan', { totalMs: 0, loops: 1 }, [], { index: `b${i}` })
          ])
        ]
      : [node('Bitmap Index Scan', { totalMs: ms / 10, loops: 1 }, [], { index: `p${i}_idx` })],
    { relation: `analytics.events_p${String(i).padStart(2, '0')}` }
  );

describe('two groups of one family and two shapes', () => {
  it('gives each group its own id, so neither overwrites the other', () => {
    const plan = model(
      node(
        'Append',
        { totalMs: 1 },
        Array.from({ length: 8 }, (_, i) => scan(i + 1, i >= 4))
      )
    );
    const { roots, groups } = groupedRoots([plan.root], () => false);
    const shown = roots[0]?.children.map((child) => child.id) ?? [];
    expect(shown).toHaveLength(2);
    expect(new Set(shown).size).toBe(2);
    expect(groups.size).toBe(2);
    for (const id of shown) expect(groups.get(id)?.members).toHaveLength(4);
  });
});

describe('a finding inside a member', () => {
  it('keeps the member out when a step under it is kept', () => {
    const plan = model(
      node(
        'Append',
        { totalMs: 1 },
        Array.from({ length: 5 }, (_, i) => scan(i + 1, false))
      )
    );
    // The Bitmap Index Scan of the first member has a finding.
    const { roots } = groupedRoots([plan.root], (n) => n.id === '0.0.0');
    const ids = roots[0]?.children.map((child) => child.id) ?? [];
    expect(ids[0]).toBe('0.0');
    expect(ids.filter(isGroupId)).toHaveLength(1);
  });
});

describe('a filter on the words of a closed group', () => {
  it('opens the group when a member matches, though the group matches too', () => {
    const plan = model(
      node(
        'Append',
        { totalMs: 1 },
        Array.from({ length: 5 }, (_, i) => scan(i + 1, false))
      )
    );
    const { roots, groups } = groupedRoots([plan.root], () => false);
    const groupId = [...groups.keys()][0] ?? '';
    const rows = visiblePlanRows(roots, new Set([groupId]), 'Bitmap Heap Scan');
    const members = rows.filter((row) => row.parentId === groupId);
    expect(members.length).toBe(5);
    expect(members.every((row) => row.match)).toBe(true);
  });
});

describe('no groups while a compare is on', () => {
  it('leaves the trees as they are in a compare', () => {
    const plan = model(
      node(
        'Append',
        { totalMs: 1 },
        Array.from({ length: 5 }, (_, i) => scan(i + 1, false))
      )
    );
    const off = groupingOf([plan.root], () => false, true);
    expect(off.groups.size).toBe(0);
    expect(off.roots[0]).toBe(plan.root);
    expect(groupingOf([plan.root], () => false, false).groups.size).toBe(1);
  });
});

describe('the most-time step', () => {
  it('names the costliest step of the plan, never a group of small steps', () => {
    const plan = model(
      node(
        'Append',
        { totalMs: 106 },
        Array.from({ length: 8 }, (_, i) => scan(i + 1, false, 7))
      )
    );
    const { roots } = groupedRoots([plan.root], () => false);
    const nodes: PlanNode[] = roots.flatMap(planModelNodes);
    expect(nodes.some((n) => isGroupId(n.id))).toBe(true);
    expect(mostStepOf(nodes, 'time')?.id).toBe('0');
  });
});

describe('a folded group in the Time view', () => {
  it('draws the members of a group the caller holds open, such as one with a filter match', () => {
    const plan = model(
      node(
        'Append',
        { totalMs: 100 },
        Array.from({ length: 6 }, (_, i) => scan(i + 1, false))
      )
    );
    const { groups } = groupedRoots([plan.root], () => false);
    const id = [...groups.keys()][0] ?? '';
    const layout = timeLayout(plan) as TimeLayout;
    expect(foldTimeGroups(layout, groups, 0.5).bands[0]?.bars.some((b) => b.id === id)).toBe(true);
    const open = foldTimeGroups(layout, groups, 0.5, new Set([id]));
    expect(open.bands[0]?.bars.some((b) => b.id === id)).toBe(false);
    expect(open.bands[0]?.bars.some((b) => b.id === '0.2')).toBe(true);
  });
});

describe('a fold keeps the bars it does not change', () => {
  it('gives the same bar objects for the steps outside the groups', () => {
    const plan = model(
      node('Append', { totalMs: 100 }, [
        node('Seq Scan', { totalMs: 60 }, [], { relation: 'analytics.accounts' }),
        ...Array.from({ length: 6 }, (_, i) => scan(i + 1, false))
      ])
    );
    const { groups } = groupedRoots([plan.root], (n) => n.id === '0.0');
    const layout = timeLayout(plan) as TimeLayout;
    const a = foldTimeGroups(layout, groups, 0.5);
    const b = foldTimeGroups(layout, groups, 0.5, new Set());
    const kept = (l: TimeLayout) => l.bands[0]?.bars.find((bar) => bar.id === '0.0');
    expect(kept(a)).toBe(kept(b));
    expect(kept(a)).toBe(layout.bands[0]?.bars.find((bar) => bar.id === '0.0'));
  });
});
