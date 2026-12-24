/**
 * Repeated sibling steps as one row: partitions fold into a group, kept members stay out, and the
 * group's numbers are its members' sums.
 */
import {
  familyOf,
  GROUP_MIN,
  groupedRoots,
  isGroupId
} from '@renderer/results/views/explainView/planModel/planGroups';
import { timeLayout } from '@renderer/results/views/explainView/planModel/planTime';
import { foldTimeGroups } from '@renderer/results/views/explainView/planModel/planTimeFold';
import { planModelNodes } from '@shared/providers/plan/planMath';
import type { PlanNode } from '@shared/providers/plan/planModel';
import { model, node } from '@tests/helpers/client/planFixtures';
import { describe, expect, it } from 'vitest';

const partition = (i: number, ms: number) =>
  node(
    'Bitmap Heap Scan',
    { totalMs: ms, rowsActual: ms > 1 ? 100 : 0, loops: 1 },
    [node('Bitmap Index Scan', { totalMs: ms / 10, loops: 1 }, [], { index: `p${i}_idx` })],
    { relation: `analytics.events_p${String(i).padStart(2, '0')}` }
  );

const LARGE = model(
  node(
    'Append',
    { totalMs: 70 },
    Array.from({ length: 16 }, (_, i) => partition(i + 1, i < 2 ? 30 : 0.01))
  )
);

describe('the groups', () => {
  it('folds the idle partitions into one row, and keeps the hot ones out', () => {
    const roots = [LARGE.root];
    const { roots: grouped, groups } = groupedRoots(roots, (n) => ['0.0', '0.1'].includes(n.id));
    const append = grouped[0];
    expect(append?.children.map((child) => child.id)).toEqual([
      '0.0',
      '0.1',
      'group:0:Bitmap Heap Scan:analytics.events'
    ]);
    const group = groups.get('group:0:Bitmap Heap Scan:analytics.events');
    expect(group?.members).toHaveLength(14);
    expect(group?.node.relation).toBe('14 partitions of analytics.events');
    expect(group?.node.metrics.totalMs).toBeCloseTo(0.14, 6);
    expect(group?.node.metrics.rowsActual).toBe(0);
    expect(group?.node.children.map((child) => child.id)).toEqual(
      Array.from({ length: 14 }, (_, i) => `0.${i + 2}`)
    );
    expect(isGroupId(group?.node.id)).toBe(true);
  });

  it(`does not fold fewer than ${GROUP_MIN}, nor steps of other shapes or families`, () => {
    const few = model(
      node(
        'Append',
        { totalMs: 3 },
        [1, 2, 3].map((i) => partition(i, 1))
      )
    );
    expect(groupedRoots([few.root], () => false).groups.size).toBe(0);
    const mixed = model(
      node('Append', { totalMs: 5 }, [
        ...[1, 2, 3].map((i) => partition(i, 1)),
        node('Bitmap Heap Scan', { totalMs: 1 }, [], { relation: 'analytics.events_p04' }),
        partition(5, 1).children[0] as PlanNode
      ])
    );
    expect(groupedRoots([mixed.root], () => false).groups.size).toBe(0);
    expect(familyOf('analytics.events_p01')).toBe('analytics.events');
    expect(familyOf('sales_2024_01')).toBe('sales');
    expect(familyOf('orders')).toBe('orders');
  });

  it('property: every node is reachable, no node is in two groups, sums are the members sums', () => {
    let seed = 11;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let run = 0; run < 200; run += 1) {
      const count = 2 + Math.floor(rand() * 12);
      const tables = ['t', 'u'];
      const m = model(
        node(
          'Append',
          { totalMs: 50 },
          Array.from({ length: count }, (_, i) =>
            rand() < 0.8
              ? partition(i + 1, rand() < 0.3 ? 5 : 0.01)
              : node('Seq Scan', { totalMs: 1 }, [], {
                  relation: `${tables[i % 2]}_p${i}`
                })
          )
        )
      );
      const original = planModelNodes(m.root).map((each) => each.id);
      const keep = (each: PlanNode) => rand() < 0.2 && each.kind !== 'Append';
      const { roots, groups } = groupedRoots([m.root], keep);
      const reached = roots
        .flatMap((root) => planModelNodes(root))
        .map((each) => each.id)
        .filter((id) => !isGroupId(id));
      expect(reached.sort()).toEqual([...original].sort());
      const seen = new Set<string>();
      for (const group of groups.values()) {
        for (const member of group.members) {
          expect(seen.has(member.id)).toBe(false);
          seen.add(member.id);
        }
        const sum = group.members.reduce(
          (total, member) => total + (member.metrics.totalMs ?? 0),
          0
        );
        expect(group.node.metrics.totalMs).toBeCloseTo(sum, 9);
        expect(group.members.length).toBeGreaterThanOrEqual(GROUP_MIN);
      }
    }
  });
});

describe('the groups in the Time view', () => {
  it('draws a group as one bar when each member is under 4 px, else the members', () => {
    const layout = timeLayout(LARGE);
    if (!layout) throw new Error('no layout');
    const { groups } = groupedRoots([LARGE.root], (n) => ['0.0', '0.1'].includes(n.id));
    // At 1,000 px each idle partition is 0.14 px: one bar.
    const folded = foldTimeGroups(layout, groups, 4 / 1000);
    const bars = folded.bands[0]?.bars ?? [];
    const group = bars.find((bar) => isGroupId(bar.id));
    // The folded group says what it holds.
    expect(group?.label).toBe('14 partitions');
    expect(bars.some((bar) => bar.id === '0.5')).toBe(false);
    expect(bars.some((bar) => bar.id === '0.5.0')).toBe(false);
    expect(bars.find((bar) => bar.id === '0')?.childIds).toEqual(['0.0', '0.1', group?.id]);
    // At a width where a member is 4 px or more, the members stay.
    const wide = foldTimeGroups(layout, groups, 0.0001);
    expect(wide.bands[0]?.bars.some((bar) => isGroupId(bar.id))).toBe(false);
  });
});
