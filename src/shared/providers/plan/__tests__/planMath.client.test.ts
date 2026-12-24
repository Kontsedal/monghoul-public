import {
  derivePlanMetrics,
  misestimateOf,
  overLoops,
  planModelNodes,
  rowsRemovedOf,
  selfOf
} from '@shared/providers/plan/planMath';
import type { PlanMetrics, PlanNode } from '@shared/providers/plan/planModel';
import { describe, expect, it } from 'vitest';

/** The derived numbers of a plan model: self time, share, cost share, the misestimate. */

const node = (id: string, metrics: PlanMetrics, children: PlanNode[] = []): PlanNode => ({
  id,
  kind: 'Node',
  children,
  metrics,
  conditions: [],
  extras: [],
  approximate: false
});

const byId = (root: PlanNode) => new Map(planModelNodes(root).map((n) => [n.id, n]));

describe('the small parts', () => {
  it('a self value is the total less its parts, never below 0', () => {
    expect(selfOf(10, [3, 2])).toBe(5);
    expect(selfOf(1, [3])).toBe(0);
    expect(selfOf(4, [])).toBe(4);
  });

  it('the misestimate is per loop, each count at least 1, with its direction', () => {
    expect(misestimateOf(10, 480)).toEqual({ factor: 48, direction: 'under' });
    expect(misestimateOf(480, 10)).toEqual({ factor: 48, direction: 'over' });
    expect(misestimateOf(0, 1)).toEqual({ factor: 1, direction: 'exact' });
    expect(misestimateOf(1, 0.05)).toEqual({ factor: 1, direction: 'exact' });
    expect(misestimateOf(20829, 16663.33).direction).toBe('over');
  });

  it('counts of one loop go over all loops', () => {
    expect(overLoops(3, 1000)).toBe(3000);
    expect(overLoops(3, undefined)).toBe(3);
    expect(overLoops(undefined, 4)).toBeUndefined();
    expect(rowsRemovedOf([246, undefined, 4], 2)).toBe(500);
    expect(rowsRemovedOf([undefined], 2)).toBeUndefined();
  });
});

describe('derivePlanMetrics', () => {
  it('gives each node its self time and its share of the sum of the self times', () => {
    const root = node('0', { totalMs: 10 }, [
      node('0.0', { totalMs: 6 }, [node('0.0.0', { totalMs: 4 })]),
      node('0.1', { totalMs: 1 })
    ]);
    const nodes = byId(derivePlanMetrics(root));
    expect([...nodes.values()].map((n) => [n.id, n.metrics.selfMs])).toEqual([
      ['0', 3],
      ['0.0', 2],
      ['0.0.0', 4],
      ['0.1', 1]
    ]);
    expect(nodes.get('0.0.0')?.metrics.share).toBeCloseTo(0.4);
    const shares = [...nodes.values()].map((n) => n.metrics.share ?? 0);
    expect(shares.reduce((sum, share) => sum + share, 0)).toBeCloseTo(1);
    // The tree is copied: the input keeps no derived number.
    expect(root.metrics.selfMs).toBeUndefined();
  });

  it('subtracts a node whose time another node holds from that node, not from its parent', () => {
    // A CTE under the join, whose time is in the CTE Scan's.
    const root = node('0', { totalMs: 13 }, [
      { ...node('0.0', { totalMs: 12 }), timeOwner: '0.1' },
      node('0.1', { totalMs: 12.5 })
    ]);
    const nodes = byId(derivePlanMetrics(root));
    expect(nodes.get('0')?.metrics.selfMs).toBeCloseTo(0.5);
    expect(nodes.get('0.1')?.metrics.selfMs).toBeCloseTo(0.5);
    expect(nodes.get('0.0')?.metrics.selfMs).toBe(12);
  });

  it('a node never takes less time than its parts: a rounded loop time marks it approximate', () => {
    // A Memoize of 60,000 loops at 0.000 ms over an Index Scan of 2,000 loops at 0.001 ms.
    const root = node('0', { totalMs: 15 }, [
      node('0.0', { totalMs: 2.5 }),
      node('0.1', { totalMs: 0 }, [node('0.1.0', { totalMs: 2 })])
    ]);
    const nodes = byId(derivePlanMetrics(root));
    expect(nodes.get('0.1')).toMatchObject({ metrics: { selfMs: 0 }, approximate: true });
    expect(nodes.get('0')).toMatchObject({ metrics: { selfMs: 10.5 }, approximate: false });
  });

  it('with no time, gives the self cost and its share of the root cost', () => {
    const root = node('0', { costTotal: 100 }, [
      node('0.0', { costTotal: 80 }, [node('0.0.0', { costTotal: 30 })])
    ]);
    const nodes = byId(derivePlanMetrics(root));
    expect([...nodes.values()].map((n) => [n.metrics.costSelf, n.metrics.costShare])).toEqual([
      [20, 0.2],
      [50, 0.5],
      [30, 0.3]
    ]);
    // A plan with time keeps its cost but gives no cost share.
    const timed = byId(derivePlanMetrics(node('0', { totalMs: 1, costTotal: 100 })));
    expect(timed.get('0')?.metrics).toMatchObject({ costSelf: 100 });
    expect(timed.get('0')?.metrics.costShare).toBeUndefined();
  });

  it('gives the misestimate of a node that ran, and none of a node that never ran', () => {
    const root = node('0', { rowsEstimated: 2000, rowsActual: 48_000, loops: 1 }, [
      node('0.0', { rowsEstimated: 30, rowsActual: 0, loops: 0 })
    ]);
    const nodes = byId(derivePlanMetrics(root));
    expect(nodes.get('0')?.metrics.misestimate).toEqual({ factor: 24, direction: 'under' });
    expect(nodes.get('0.0')?.metrics.misestimate).toBeUndefined();
  });
});

describe('the cost share under a Limit', () => {
  it('shares the sum of the self costs, and a node whose input costs more is approximate', () => {
    // A Limit passes up 50 of its Sort's 500: the Sort and the scan cost more than the root.
    const root = derivePlanMetrics(
      node('0', { costTotal: 50 }, [
        node('0.0', { costTotal: 500 }, [node('0.0.0', { costTotal: 300 })])
      ])
    );
    const nodes = byId(root);
    expect(nodes.get('0')?.metrics.costSelf).toBe(0);
    expect(nodes.get('0.0')?.metrics.costShare).toBeCloseTo(0.4, 6);
    expect(nodes.get('0.0.0')?.metrics.costShare).toBeCloseTo(0.6, 6);
    const shares = planModelNodes(root).reduce((sum, n) => sum + (n.metrics.costShare ?? 0), 0);
    expect(shares).toBeCloseTo(1, 6);
    expect(nodes.get('0')?.approximate).toBe(true);
    expect(nodes.get('0.0')?.approximate).toBe(false);
  });
});
