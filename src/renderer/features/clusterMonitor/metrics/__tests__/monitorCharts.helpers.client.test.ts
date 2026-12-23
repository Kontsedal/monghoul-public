import {
  appendChartPoint,
  chartableRates
} from '@renderer/features/clusterMonitor/clusterMonitor.helpers';
import {
  chartRange,
  nearestPoint,
  niceCeil,
  niceCeilBytes,
  seriesPath,
  windowPoints
} from '@renderer/features/clusterMonitor/metrics/monitorCharts.helpers';
import type {
  MonitorChartPoint,
  MonitorChartSpec
} from '@renderer/features/clusterMonitor/monitorModel';
import { describe, expect, it } from 'vitest';

const at = (
  t: number,
  values: Record<string, number | null>,
  limit?: number
): MonitorChartPoint => ({
  t,
  values,
  ...(limit !== undefined ? { limits: { c: { value: limit, label: 'Limit' } } } : {})
});

const spec = (range?: MonitorChartSpec['range']): MonitorChartSpec => ({
  key: 'c',
  title: 'C',
  unit: 'per sec',
  format: String,
  series: [
    { key: 'a', label: 'A' },
    { key: 'b', label: 'B' }
  ],
  ...(range ? { range } : {})
});

describe('the overview charts maths', () => {
  it('rounds the axis top to 1, 2, 2.5 or 5 times a power of ten', () => {
    expect([0, 0.3, 7, 12, 21, 240, 260, 999].map(niceCeil)).toEqual([
      1, 0.5, 10, 20, 25, 250, 500, 1000
    ]);
  });

  it('keeps the points of the window that ends at the last point', () => {
    const points = [at(0, {}), at(60_000, {}), at(100_000, {}), at(120_000, {})];
    expect(windowPoints(points, 60_000).map((p) => p.t)).toEqual([60_000, 100_000, 120_000]);
    expect(windowPoints([], 60_000)).toEqual([]);
  });

  it('takes the axis from zero to a round top over the values and the limit line', () => {
    const points = [at(0, { a: 12, b: 3 }), at(5_000, { a: 18, b: null }, 40)];
    expect(chartRange(spec(), points)).toEqual({ low: 0, high: 50 });
    expect(chartRange(spec('percent'), points)).toEqual({ low: 0, high: 100 });
    // `fit` hugs a ratio that lives near one value, so 99.1 and 99.4 do not draw flat.
    const fit = chartRange(spec('fit'), [at(0, { a: 99.1 }), at(5_000, { a: 99.4 })]);
    expect(fit.low).toBeCloseTo(99.07);
    expect(fit.high).toBeCloseTo(99.43);
  });

  it('places points by time and breaks the line at a null and after a gap', () => {
    const range = { low: 0, high: 10 };
    // Every 5 s, then a 60 s gap: two runs.
    const points = [
      at(0, { a: 0 }),
      at(5_000, { a: 5 }),
      at(10_000, { a: 10 }),
      at(70_000, { a: 5 })
    ];
    // The point after the gap is a run of one, drawn as a dot.
    expect(seriesPath(points, 'a', 70_000, range, 700, 100)).toBe(
      'M0.0 100.0 L50.0 50.0 L100.0 0.0 M700.0 50.0 l0.01 0'
    );
    // A null value starts a new run at the next value.
    const holed = [at(0, { a: 1 }), at(5_000, { a: null }), at(10_000, { a: 1 })];
    expect(seriesPath(holed, 'a', 10_000, range, 100, 100)).toBe(
      'M0.0 90.0 l0.01 0 M100.0 90.0 l0.01 0'
    );
  });

  it('keeps a slow cadence one line: every step 2.6 s at a 1 s interval', () => {
    const range = { low: 0, high: 10 };
    const slow = [0, 2_600, 5_200, 7_800, 10_400].map((t) => ({
      ...at(t, { a: 5 }),
      interval: 1_000
    }));
    expect(seriesPath(slow, 'a', 10_400, range, 100, 10).match(/M/g)).toHaveLength(1);
  });

  it('reads a step against the poll interval of the samples beside it', () => {
    const range = { low: 0, high: 10 };
    const p = (t: number, interval: number) => ({ ...at(t, { a: 5 }), interval });
    // From 1 s to 60 s polls: one line.
    const changed = [p(0, 1_000), p(1_000, 1_000), p(61_000, 60_000), p(121_000, 60_000)];
    expect(seriesPath(changed, 'a', 121_000, range, 100, 10).match(/M/g)).toHaveLength(1);
    // A 60 s pause at 1 s polls: two runs, even with only three points.
    const paused = [p(0, 1_000), p(1_000, 1_000), p(61_000, 1_000)];
    expect(seriesPath(paused, 'a', 61_000, range, 100, 10).match(/M/g)).toHaveLength(2);
  });

  it('rounds a byte axis in powers of 1024', () => {
    expect(niceCeilBytes(3.1 * 1024 * 1024)).toBe(4 * 1024 * 1024);
    expect(niceCeilBytes(900)).toBe(1024);
    const bytes = { ...spec(), bytes: true };
    expect(chartRange(bytes, [at(0, { a: 2.3 * 1024 ** 3 })]).high).toBe(4 * 1024 ** 3);
  });

  it('keeps a fit axis at a span of at least minSpan and under its ceiling', () => {
    const hit = { ...spec('fit'), ceiling: 100, minSpan: 1 };
    const r = chartRange(hit, [at(0, { a: 99.8 }), at(5_000, { a: 99.6 })]);
    expect(r.high).toBe(100);
    expect(r.high - r.low).toBeGreaterThanOrEqual(1);
    // The warning line is inside the axis.
    const withLine = chartRange(hit, [at(0, { a: 99.8 }, 99)]);
    expect(withLine.low).toBeLessThan(99);
  });

  it('finds the point nearest to a fraction of the window', () => {
    const points = [at(0, {}), at(30_000, {}), at(60_000, {})];
    expect(nearestPoint(points, 60_000, 0.4)).toBe(1);
    expect(nearestPoint(points, 60_000, 1)).toBe(2);
    expect(nearestPoint([], 60_000, 0.5)).toBe(-1);
  });

  it('gives MongoDB charts no rates without a valid interval', () => {
    const sample = (t: number, command: number) => ({
      timestamp: t,
      data: { counters: { command } } as never
    });
    const rates = { command: 5 };
    expect(chartableRates(['command'], [sample(0, 10)], rates)).toBeNull();
    expect(chartableRates(['command'], [sample(0, 10), sample(5_000, 35)], rates)).toBe(rates);
    // A counter that went down is a restart: no point, never a dip to 0.
    expect(chartableRates(['command'], [sample(0, 10), sample(5_000, 2)], rates)).toBeNull();
  });

  it('keeps 15 minutes and at most 900 points of chart history', () => {
    let points: MonitorChartPoint[] = [];
    for (let t = 0; t <= 20 * 60_000; t += 1_000) points = appendChartPoint(points, at(t, {}));
    expect(points).toHaveLength(900);
    expect(points[points.length - 1]!.t).toBe(20 * 60_000);
    const sparse = appendChartPoint([at(0, {}), at(600_000, {})], at(1_000_000, {}));
    expect(sparse.map((p) => p.t)).toEqual([600_000, 1_000_000]);
  });
});
