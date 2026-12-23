/**
 * The Time view's geometry: spans, scaling, timeOwner, the made root of a MongoDB
 * aggregate, the shard bands, zoom and the label tiers.
 */

import { stepColorsOf } from '@renderer/results/views/explainView/planModel/planColor';
import {
  barHeightOf,
  barLabel,
  barTextOf,
  cteReaderNote,
  ownRegionOf,
  SMALL_PLAN_BARS,
  type TimeBar,
  type TimeLayout,
  timeLayout,
  timeTicks,
  timeWidthLine,
  WHOLE_PIPELINE
} from '@renderer/results/views/explainView/planModel/planTime';
import { foldTimeChains } from '@renderer/results/views/explainView/planModel/planTimeFold';
import { planModelNodes } from '@shared/providers/plan/planMath';
import type { PlanModel, PlanNode } from '@shared/providers/plan/planModel';
import { mongodbModel } from '@tests/helpers/client/mongodbFixtures';
import { capturedModel, model, node } from '@tests/helpers/client/planFixtures';
import { describe, expect, it } from 'vitest';

const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
const barsOf = (m: PlanModel, zoom: string | null = null) => {
  const layout = timeLayout(m, zoom);
  if (!layout) throw new Error('no layout');
  return layout;
};

describe('the spans', () => {
  it('gives the root the full width and each child its share, in plan order', () => {
    const m = model(
      node('Hash Join', { totalMs: 10 }, [
        node('Seq Scan', { totalMs: 6 }),
        node('Hash', { totalMs: 2 }, [node('Seq Scan', { totalMs: 1.5 })])
      ])
    );
    const { bands, measure, full } = barsOf(m);
    expect(measure).toBe('time');
    expect(full).toBe(10);
    const [root, scan, hash, inner] = bands[0]?.bars ?? [];
    expect([root?.x0, root?.x1]).toEqual([0, 1]);
    // The own part is at the left, 0 to 0.2, and the steps under it follow.
    expect(near(scan?.x0 ?? -1, 0.2) && near(scan?.x1 ?? -1, 0.8)).toBe(true);
    expect(near(hash?.x0 ?? -1, 0.8) && near(hash?.x1 ?? -1, 1)).toBe(true);
    expect(inner?.depth).toBe(2);
    expect(near(inner?.x0 ?? -1, 0.85) && near(inner?.x1 ?? -1, 1)).toBe(true);
    expect(bands[0]?.rows).toBe(3);
  });

  it('scales children that sum over their parent to fit inside it, and marks them approximate', () => {
    const m = model(
      node('Gather', { totalMs: 10 }, [
        node('Seq Scan', { totalMs: 8 }),
        node('Seq Scan', { totalMs: 8 })
      ])
    );
    const [, a, b] = barsOf(m).bands[0]?.bars ?? [];
    expect(near(a?.x1 ?? -1, 0.5) && near(b?.x1 ?? -1, 1)).toBe(true);
    expect(a?.approximate && b?.approximate).toBe(true);
  });

  it("places a CTE under the CTE Scan that holds its time (PostgreSQL 18's capture)", () => {
    const layout = barsOf(capturedModel('pg18-cte'));
    const bars = layout.bands[0]?.bars ?? [];
    const cte = bars.find((bar) => bar.id === '0.0');
    expect(cte?.parentId).toBe('0.2');
    const owner = bars.find((bar) => bar.id === '0.2');
    expect(
      (cte?.x0 ?? -1) >= (owner?.x0 ?? 0) - 1e-9 && (cte?.x1 ?? 2) <= (owner?.x1 ?? 0) + 1e-9
    ).toBe(true);
  });

  it('uses the planner cost when nothing ran', () => {
    const m = model(node('Sort', { costTotal: 100 }, [node('Seq Scan', { costTotal: 40 })]));
    const layout = barsOf({ ...m, summary: { ...m.summary, mode: 'estimate' } });
    expect(layout.measure).toBe('cost');
    // The own part, 60 of 100, first; the scan, 40, after it.
    const scan = layout.bands[0]?.bars[1];
    expect(near(scan?.x0 ?? -1, 0.6) && near(scan?.x1 ?? -1, 1)).toBe(true);
  });

  it('has no layout for a plan with neither time nor cost', () => {
    expect(timeLayout(model(node('SCAN', {})))).toBeUndefined();
  });
});

describe('a MongoDB aggregate', () => {
  it('makes the pipeline the root, with its stages side by side, each as wide as its own time', () => {
    const m = model(
      node('Pipeline', {}, [
        node('$cursor', { totalMs: 40 }, [node('IXSCAN', { totalMs: 20 })]),
        // The model gives a stage its own time; here a stage's own time is its total.
        node('$group', { totalMs: 30 }),
        node('$sort', { totalMs: 10 })
      ]),
      'mongodb'
    );
    const layout = barsOf({ ...m, summary: { ...m.summary, executionMs: 80 } });
    const [root, cursor, ixscan, group, sort] = layout.bands[0]?.bars ?? [];
    expect(root?.label).toBe(WHOLE_PIPELINE);
    expect(layout.full).toBe(80);
    expect(near(cursor?.x1 ?? -1, 0.5)).toBe(true);
    expect(ixscan?.parentId).toBe('0.0');
    expect(near(group?.x0 ?? -1, 0.5) && near(group?.x1 ?? -1, 0.875)).toBe(true);
    expect(near(sort?.x1 ?? -1, 1)).toBe(true);
  });

  it('draws each shard as its own band on one scale, and names the merge rows', () => {
    const m = mongodbModel('agg-sharded-group-exec.8');
    const layout = barsOf(m);
    expect(layout.bands.map((band) => band.label)).toEqual(['sh8a', 'sh8b']);
    // Each shard reports 3 ms elapsed: both bands are the full width, and the
    // stage estimates (1 ms and 2 ms) scale inside them.
    expect(layout.bands.map((band) => band.bars[0]?.x1)).toEqual([1, 1]);
    expect(layout.unmeasured).toEqual(['$mergeCursors', '$group', '$sort']);
  });
});

describe('zoom', () => {
  it('gives the step the full width, its ancestors above it, and a path', () => {
    const m = model(
      node('Hash Join', { totalMs: 10 }, [
        node('Seq Scan', { totalMs: 6 }),
        node('Hash', { totalMs: 2 }, [node('Seq Scan', { totalMs: 1.5 })])
      ])
    );
    const layout = barsOf(m, '0.1');
    expect(layout.path.map((bar) => bar.id)).toEqual(['0', '0.1']);
    const [root, hash, inner] = layout.bands[0]?.bars ?? [];
    expect([root?.x0, root?.x1, hash?.x0, hash?.x1]).toEqual([0, 1, 0, 1]);
    expect(hash?.depth).toBe(1);
    // The Hash's own part, 0.5 of 2, at the left; the scan after it.
    expect(near(inner?.x0 ?? -1, 0.25) && near(inner?.x1 ?? -1, 1)).toBe(true);
    expect(layout.full).toBe(2);
  });
});

describe('the label tiers', () => {
  it('shows the name, then the self time, then the share, as they fit, and never cuts', () => {
    expect(barLabel(400, 'Seq Scan', '4.61 ms', '46%')).toBe('Seq Scan 4.61 ms 46%');
    // A label is the name with both numbers, or the name, never two of three.
    expect(barLabel(130, 'Seq Scan', '4.61 ms', '46%')).toBe('Seq Scan');
    expect(barLabel(70, 'Seq Scan', '4.61 ms', '46%')).toBe('Seq Scan');
    expect(barLabel(30, 'Seq Scan', '4.61 ms', '46%')).toBeUndefined();
  });
});

describe('cost', () => {
  it('lays out 500 nodes quickly', () => {
    const wide = node(
      'Append',
      { totalMs: 500 },
      Array.from({ length: 499 }, (_, i) => node('Seq Scan', { totalMs: 1 + (i % 3) * 0.001 }))
    );
    const m = model(wide);
    const start = performance.now();
    for (let i = 0; i < 20; i++) timeLayout(m);
    const each = (performance.now() - start) / 20;
    expect(barsOf(m).bands[0]?.bars.length).toBe(500);
    // A frame is 16 ms; the layout takes a small part of it.
    expect(each).toBeLessThan(8);
  });
});

describe('the time axis', () => {
  it('gives 0, round steps and the end, three to five ticks', () => {
    const labels = (full: number, measure: 'time' | 'cost' = 'time') =>
      timeTicks(full, measure).map((tick) => tick.label);
    expect(labels(712)).toEqual(['0', '200 ms', '400 ms', '600 ms', '712 ms']);
    expect(labels(1000)).toEqual(['0', '250 ms', '500 ms', '750 ms', '1,000 ms']);
    expect(labels(1.5)).toEqual(['0', '0.5 ms', '1 ms', '1.5 ms']);
    expect(labels(4612, 'cost')).toEqual(['0', '1,000', '2,000', '3,000', '4,612']);
    expect(labels(103)).toEqual(['0', '25 ms', '50 ms', '75 ms', '103 ms']);
    for (const full of [0.07, 3, 13.7, 99, 250, 2418, 51234]) {
      const ticks = timeTicks(full, 'time');
      expect(ticks.length).toBeGreaterThanOrEqual(3);
      expect(ticks.length).toBeLessThanOrEqual(5);
      // No round tick sits nearer the end than 15% of the width.
      expect(ticks.at(-2)?.at ?? 0).toBeLessThanOrEqual(0.85);
    }
    expect(timeTicks(0, 'time')).toEqual([]);
  });

  it('draws the bars of a small plan 28 px tall', () => {
    expect(barHeightOf(SMALL_PLAN_BARS)).toBe(28);
    expect(barHeightOf(SMALL_PLAN_BARS + 1)).toBe(24);
  });
});

describe('the spans of nested steps', () => {
  const spanOf = (layout: TimeLayout, id: string) => {
    const bar = layout.bands.flatMap((band) => band.bars).find((each) => each.id === id);
    if (!bar) throw new Error(`no bar ${id}`);
    return bar;
  };

  it('a parent that rounds to 0 ms takes the measured work under it, about only', () => {
    const layout = barsOf(capturedModel('pg18-nestloop'));
    const memoize = spanOf(layout, '0.1');
    const index = spanOf(layout, '0.1.0');
    expect(memoize.node.kind).toBe('Memoize');
    expect(memoize.x1 - memoize.x0).toBeGreaterThan(0.1);
    expect(index.x1 - index.x0).toBeGreaterThan(0.1);
    expect(memoize.approximate).toBe(true);
  });

  it('a scaled child scales the steps under it, so its own part keeps its gap', () => {
    const cost = (costTotal: number) => ({ costTotal });
    const m = model(
      node('Limit', cost(10), [node('Nested Loop', cost(100), [node('Seq Scan', cost(50))])])
    );
    const layout = barsOf(m);
    const loop = spanOf(layout, '0.0');
    const scan = spanOf(layout, '0.0.0');
    expect([loop.x0, loop.x1]).toEqual([0, 1]);
    // The scan is half the loop's cost, so half the loop's span.
    expect(near(scan.x1 - scan.x0, 0.5)).toBe(true);
    expect(scan.approximate).toBe(true);
  });

  it('steps with no measure stay inside the parent and take no width', () => {
    const m = model(
      node('Append', { totalMs: 10 }, [
        node('Seq Scan', { totalMs: 10 }),
        node('Seq Scan', { totalMs: 0, loops: 0 }),
        node('Seq Scan', { totalMs: 0, loops: 0 })
      ])
    );
    const layout = barsOf(m);
    const marks = ['0.1', '0.2'].map((id) => spanOf(layout, id));
    for (const mark of marks) {
      expect(mark.marker).toBe(true);
      expect(mark.x0).toBeGreaterThanOrEqual(0);
      expect(mark.x1).toBeLessThanOrEqual(1);
    }
    expect(marks.map((mark) => mark.markerIndex)).toEqual([0, 1]);
    expect(marks.every((mark) => mark.markerCount === 2)).toBe(true);
  });

  it("a shard's band is its elapsed time, and the stages scale inside it", () => {
    const layout = barsOf(mongodbModel('agg-sharded-group-exec.8'));
    // Both shards report 3 ms elapsed: both bands are the full width.
    expect(layout.full).toBe(3);
    expect(layout.bands.map((band) => band.bars[0]?.x1)).toEqual([1, 1]);
    expect(layout.shardTime).toBe('elapsed');
  });

  it('a zoom keeps the path in the childIds, so ArrowDown goes back down', () => {
    const m = model(
      node('Hash Join', { totalMs: 10 }, [
        node('Seq Scan', { totalMs: 6 }),
        node('Hash', { totalMs: 2 }, [node('Seq Scan', { totalMs: 1.5 })])
      ])
    );
    const layout = barsOf(m, '0.1.0');
    const [root, hash, leaf] = layout.bands[0]?.bars ?? [];
    expect(root?.childIds).toEqual(['0.1']);
    expect(hash?.childIds).toEqual(['0.1.0']);
    expect(leaf?.id).toBe('0.1.0');
  });

  it('property: every span is inside its parent, siblings never overlap, no NaN, no negative', () => {
    let seed = 7;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;
    const make = (depth: number, costOnly: boolean): PlanNode => {
      const n = depth > 3 ? 0 : Math.floor(rand() * 4);
      const kids = Array.from({ length: n }, () => make(depth + 1, costOnly));
      const value = pick([0, 0, 0.0004, 1, 2.5, 10, 40, 300]);
      const loops = pick([0, 1, 1, 2, 60000]);
      const metrics = costOnly ? { costTotal: value } : { totalMs: loops === 0 ? 0 : value, loops };
      return node(pick(['Seq Scan', 'Gather', 'Hash', 'Sort', 'Memoize']), metrics, kids, {
        approximate: rand() < 0.2
      });
    };
    // The own part sits at the left, the measured children after it and the markers at the end, in
    // the whole plan and in a zoom.
    const ownChecks = (layout: TimeLayout) => {
      for (const band of layout.bands) {
        const byId = new Map(band.bars.map((bar) => [bar.id, bar]));
        for (const bar of band.bars) {
          const span = bar.x1 - bar.x0;
          const region = ownRegionOf(bar, byId);
          expect(region.start).toBeGreaterThanOrEqual(0);
          expect(region.end).toBeLessThanOrEqual(1 + 1e-9);
          expect(region.start).toBeLessThanOrEqual(region.end + 1e-9);
          if (span <= 0) continue;
          expect(region.start).toBe(0);
          for (const child of bar.childIds.flatMap((id) => byId.get(id) ?? [])) {
            expect(child.x0).toBeGreaterThanOrEqual(bar.x0 + region.end * span - 1e-6);
            expect(child.x1).toBeLessThanOrEqual(bar.x1 + 1e-9);
          }
          const markers = bar.childIds.flatMap((id) => byId.get(id) ?? []).filter((c) => c.marker);
          const measured = bar.childIds
            .flatMap((id) => byId.get(id) ?? [])
            .filter((c) => !c.marker);
          for (const marker of markers) {
            for (const child of measured) expect(marker.x0).toBeGreaterThanOrEqual(child.x1 - 1e-9);
          }
          const share = bar.node.metrics.share ?? 0;
          const leaf = bar.childIds.length === 0;
          const px = span * 2000;
          const text = barTextOf(px, region, {
            name: bar.node.kind,
            self: '1.00 ms',
            share: '10%',
            shareValue: share,
            leaf,
            hot: share >= 0.5
          });
          // Numbers only on a leaf or an own part of 10% or more, and never past a hot own part.
          if (text?.includes(' ms')) expect(leaf || share >= 0.1).toBe(true);
          if (text && share >= 0.5 && !leaf && region.start > 0 && region.start < region.end) {
            expect(text.length * 6.3 + 12).toBeLessThanOrEqual(px * region.start + 1e-6);
          }
        }
      }
    };
    for (let run = 0; run < 400; run += 1) {
      const m = model(
        node('Limit', run % 2 ? { costTotal: 50 } : { totalMs: 5 }, [make(0, run % 2 === 1)])
      );
      const layout = timeLayout(m);
      if (!layout) continue;
      ownChecks(layout);
      const some = pick(layout.bands[0]?.bars ?? []);
      const zoomed = some ? timeLayout(m, some.id) : undefined;
      if (zoomed) ownChecks(zoomed);
      for (const band of layout.bands) {
        const byId = new Map(band.bars.map((bar) => [bar.id, bar]));
        for (const bar of band.bars) {
          expect(Number.isFinite(bar.x0) && Number.isFinite(bar.x1)).toBe(true);
          expect(bar.x0).toBeGreaterThanOrEqual(0);
          expect(bar.x1).toBeGreaterThanOrEqual(bar.x0);
          expect(bar.x1).toBeLessThanOrEqual(1 + 1e-9);
          const parent = bar.parentId ? byId.get(bar.parentId) : undefined;
          if (parent) {
            expect(bar.x0).toBeGreaterThanOrEqual(parent.x0 - 1e-9);
            expect(bar.x1).toBeLessThanOrEqual(parent.x1 + 1e-9);
          }
        }
        for (const bar of band.bars) {
          const kids = bar.childIds.flatMap((id) => byId.get(id) ?? []);
          for (const a of kids) {
            for (const b of kids) {
              if (a === b) continue;
              // Two siblings share no positive length.
              expect(Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)).toBeLessThanOrEqual(1e-9);
            }
          }
        }
      }
    }
  });
});

describe('the width line', () => {
  it('a run that timed no step says its steps were not timed, not that nothing ran', () => {
    const run = capturedModel('pg17-filtered-timing-off');
    const layout = barsOf(run);
    expect(layout.measure).toBe('cost');
    expect(timeWidthLine(layout, undefined, run.summary)).toBe(
      "Width is the planner's cost. The steps were not timed."
    );
    const costed = model(
      node('Hash Join', { costTotal: 10 }, [node('Seq Scan', { costTotal: 6 })])
    );
    const planned = { ...costed, summary: { ...costed.summary, mode: 'estimate' as const } };
    expect(timeWidthLine(barsOf(planned), undefined, planned.summary)).toBe(
      "Width is the planner's cost. Nothing ran."
    );
  });

  it('shards with elapsed times say the longest; stage estimates say they are estimates', () => {
    const sharded = mongodbModel('agg-sharded-group-exec.8');
    expect(timeWidthLine(barsOf(sharded), undefined, sharded.summary)).toBe(
      'Width is time. The shards ran at the same time; the full width is the longest, ~3.00 ms.'
    );
    const estimated = model(
      node('$mergeCursors', {}, [
        node('Shard a', { totalMs: 2 }, [node('IXSCAN', { totalMs: 2 })]),
        node('Shard b', { totalMs: 1 }, [node('IXSCAN', { totalMs: 1 })])
      ]),
      'mongodb'
    );
    const layout = barsOf(estimated);
    expect(layout.shardTime).toBe('estimated');
    const line = timeWidthLine(layout, undefined, estimated.summary);
    expect(line).toBe(
      "Width is the estimated time of each shard's stages. The full width is 2.00 ms."
    );
    expect(line).not.toMatch(/longest/);
  });
});

describe('a CTE read by two scans', () => {
  // PostgreSQL 18, ANALYZE: CTE c (an Aggregate over a Seq Scan) is read by an InitPlan's CTE
  // Scan first in plan order, which took 0.001 ms, and by the join's CTE Scan, which ran the CTE
  // and took 1.842 ms. Heat and width must read one quantity on one scale.
  const m = capturedModel('pg18-cte-two-readers');
  const layout = barsOf(m);
  const bars = layout.bands.flatMap((band) => band.bars);
  const byId = new Map(bars.map((bar) => [bar.id, bar]));
  const ownWidth = (bar: TimeBar) => {
    const region = ownRegionOf(bar, byId);
    return (region.end - region.start) * (bar.x1 - bar.x0);
  };

  it("draws each bar's own part as its self time, on the full width's scale", () => {
    for (const bar of bars) {
      const self = bar.node.metrics.selfMs ?? 0;
      expect(Math.abs(ownWidth(bar) * layout.full - self), bar.node.kind).toBeLessThan(
        0.02 * layout.full
      );
    }
  });

  it('never draws a hot step narrower than a warm one', () => {
    const colors = stepColorsOf(planModelNodes(m.root), m.findings ?? []);
    const own = (heat: string) =>
      bars.filter((bar) => colors.get(bar.id)?.heat === heat).map(ownWidth);
    const hot = own('hot');
    const warm = own('warm');
    if (hot.length > 0 && warm.length > 0) {
      expect(Math.min(...hot)).toBeGreaterThanOrEqual(Math.max(...warm) - 0.01);
    }
  });

  it('puts the CTE under the scan that ran it, as wide as its time', () => {
    const cte = bars.find(
      (bar) => bar.node.kind === 'Aggregate' && bar.depth > 1 && bar.childIds.length > 0
    );
    const owner = cte?.parentId ? byId.get(cte.parentId) : undefined;
    expect(owner?.node.kind).toBe('CTE Scan');
    expect(owner?.node.metrics.totalMs).toBeCloseTo(1.842, 3);
  });
});

describe('the other readers of a CTE', () => {
  it('say in their tooltip that the scan that ran the CTE holds its time', () => {
    const layout = barsOf(capturedModel('pg18-cte-two-readers'));
    const bars = layout.bands.flatMap((band) => band.bars);
    const scans = bars.filter((bar) => bar.node.kind === 'CTE Scan');
    expect(scans).toHaveLength(3);
    const notes = scans.map((bar) => cteReaderNote(bar, bars));
    expect(notes.filter((note) => note === undefined)).toHaveLength(1);
    for (const note of notes.filter((each) => each !== undefined)) {
      expect(note).toMatch(
        /^Reads the stored rows of CTE c\. The CTE Scan \w+ ran it and holds its time\.$/
      );
    }
  });
});

describe('barTextOf: one label rule', () => {
  const own = (start: number, end = 1) => ({ start, end });
  const base = { name: 'Hash Join', self: '11.0 ms', share: '11%', shareValue: 0.11 };

  it('gives the name with its numbers when the own part is 10% of the plan or more', () => {
    expect(barTextOf(400, own(0.9), { ...base, leaf: false, hot: false })).toBe(
      'Hash Join 11.0 ms 11%'
    );
  });

  it('gives the name only when the own part is under 10% and the bar is no leaf', () => {
    const small = { ...base, self: '0.02 ms', share: '1%', shareValue: 0.01 };
    expect(barTextOf(1500, own(0.99), { ...small, leaf: false, hot: false })).toBe('Hash Join');
  });

  it('gives a leaf its numbers whatever its share, when they fit', () => {
    const leaf = { name: 'Seq Scan', self: '0.4 ms', share: '2%', shareValue: 0.02 };
    expect(barTextOf(400, own(0), { ...leaf, leaf: true, hot: false })).toBe('Seq Scan 0.4 ms 2%');
    expect(barTextOf(80, own(0), { ...leaf, leaf: true, hot: false })).toBe('Seq Scan');
  });

  it('keeps a label on a hot own part inside it, which is at the left', () => {
    const hot = { name: 'Aggregate', self: '1.2 ms', share: '50%', shareValue: 0.5 };
    // 200 px, the own part 0 to 60%: 120 px hold the name and the share, not the time.
    expect(barTextOf(200, own(0, 0.6), { ...hot, leaf: false, hot: true })).toBe('Aggregate 50%');
    // 100 px, the own part 0 to 40%: 40 px hold no name.
    expect(barTextOf(100, own(0, 0.4), { ...hot, leaf: false, hot: true })).toBeUndefined();
  });

  it('a top-level label fits in its own part, by the tiers', () => {
    const join = {
      name: 'Hash Join',
      self: '3.94 ms',
      share: '52%',
      shareValue: 0.52,
      leaf: false
    };
    const fits = (text: string | undefined, px: number) =>
      text === undefined || text.length * 6.3 + 12 <= px;
    // 300 px with the own part 0 to 25%: 75 px hold the name only.
    const top = barTextOf(300, own(0, 0.25), { ...join, hot: true });
    expect(top).toBe('Hash Join');
    expect(fits(top, 75)).toBe(true);
    // 0 to 20%: 60 px hold nothing, never a label past the fill.
    expect(barTextOf(300, own(0, 0.2), { ...join, hot: true })).toBeUndefined();
    // Quiet and warm may run onto the bar's own track, never past the bar's end.
    const warm = barTextOf(300, own(0, 0.2), { ...join, hot: false });
    expect(warm).toBe('Hash Join 3.94 ms 52%');
    expect(fits(warm, 300)).toBe(true);
    expect(barTextOf(60, own(0, 0.2), { ...join, hot: false })).toBeUndefined();
  });

  it('a leaf too narrow for its time keeps its share, at 260 px of plan', () => {
    // The 260 px scene: "Seq Scan" (a leaf, 46%) is about 107 px wide, and showed its name only
    // while the wider Hash Join showed its numbers. The share cannot read as a total.
    const seq = { name: 'Seq Scan', self: '4.61 ms', share: '46%', shareValue: 0.46 };
    expect(barTextOf(107, own(0), { ...seq, leaf: true, hot: false })).toBe('Seq Scan 46%');
  });

  it('drops the label when the whole bar is too narrow', () => {
    expect(barTextOf(20, own(0.5), { ...base, leaf: false, hot: false })).toBeUndefined();
  });

  it('gives the whole pipeline its total, as the view passes a made root as a leaf', () => {
    expect(
      barTextOf(800, own(0.1), { name: 'Whole pipeline', self: '712 ms', leaf: true, hot: false })
    ).toBe('Whole pipeline 712 ms');
  });
});

describe('ownRegionOf: the part of a bar with no step under it', () => {
  it('ends before a trailing marker, so a never-ran child does not erase the own time', () => {
    const m = model(
      node('Append', { totalMs: 100, loops: 1 }, [
        node('Seq Scan', { totalMs: 10, loops: 1 }),
        node('Seq Scan', { totalMs: 0, loops: 0 })
      ])
    );
    const layout = timeLayout(m) as TimeLayout;
    const bars = layout.bands[0]?.bars ?? [];
    const byId = new Map(bars.map((bar) => [bar.id, bar]));
    const region = ownRegionOf(bars[0] as TimeBar, byId);
    // The own part is at the left and ends where the measured child starts.
    expect(region.start).toBe(0);
    expect(region.end).toBeCloseTo(0.9, 2);
    expect(region.end - region.start).toBeGreaterThan(0.85);
  });
});

describe('the names of siblings and the folded chains', () => {
  it('gives two sibling bars of one name their relation', () => {
    const m = model(
      node('Append', { totalMs: 10 }, [
        node('Bitmap Heap Scan', { totalMs: 5 }, [], { relation: 'analytics.events_p01' }),
        node('Bitmap Heap Scan', { totalMs: 4 }, [], { relation: 'analytics.events_p02' }),
        node('Seq Scan', { totalMs: 1 }, [], { relation: 'analytics.accounts' })
      ])
    );
    const labels = (barsOf(m).bands[0]?.bars ?? []).map((bar) => bar.label);
    expect(labels).toEqual([
      'Append',
      'Bitmap Heap Scan events_p01',
      'Bitmap Heap Scan events_p02',
      'Seq Scan'
    ]);
  });

  it('folds a chain of steps one step wide with no own time into one bar, and opens it', () => {
    const m = model(
      node('Expression', { totalMs: 10 }, [
        node('Expression', { totalMs: 10 }, [
          node('Expression', { totalMs: 10 }, [node('ReadFromMergeTree', { totalMs: 10 })])
        ])
      ]),
      'clickhouse'
    );
    const layout = barsOf(m);
    const folded = foldTimeChains(layout);
    const bars = folded.bands[0]?.bars ?? [];
    expect(bars.map((bar) => bar.label)).toEqual(['3 steps', 'ReadFromMergeTree']);
    expect(bars[0]?.id).toBe('0');
    expect(bars[0]?.chain).toEqual(['0', '0.0', '0.0.0']);
    expect(bars[0]?.childIds).toEqual(['0.0.0.0']);
    expect(bars[1]?.parentId).toBe('0');
    expect(bars[1]?.depth).toBe(1);
    expect(folded.bands[0]?.rows).toBe(2);
    // Open, the chain draws its steps again.
    expect(foldTimeChains(layout, new Set(['0'])).bands[0]?.bars).toHaveLength(4);
  });

  it('folds no single step and no step with its own time', () => {
    const m = model(
      node('Expression', { totalMs: 10 }, [
        node('Expression', { totalMs: 6 }, [node('ReadFromMergeTree', { totalMs: 6 })])
      ]),
      'clickhouse'
    );
    expect(foldTimeChains(barsOf(m)).bands[0]?.bars).toHaveLength(3);
  });
});

describe('the default width line moves into the legend', () => {
  it('says nothing over the bars for a plain time plan', () => {
    const m = model(node('Hash Join', { totalMs: 10 }, [node('Seq Scan', { totalMs: 6 })]));
    expect(timeWidthLine(barsOf(m), undefined, m.summary)).toBeUndefined();
  });
});
