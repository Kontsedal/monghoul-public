import {
  buildChartData,
  chartOptionInputOf
} from '@renderer/results/views/chartView/chartData/chartData';
import {
  autoBinCount,
  edgeLabel,
  histogramChartData,
  niceEdges
} from '@renderer/results/views/chartView/chartData/chartHistogram';
import {
  selectQuantile,
  sortedQuantile
} from '@renderer/results/views/chartView/chartData/chartQuantiles';
import { buildChartOption } from '@renderer/results/views/chartView/chartOption/buildChartOption';
import type { ChartTheme } from '@renderer/results/views/chartView/chartOption/chartTheme';
import type { ChartConfig } from '@shared/types';
import { describe, expect, it } from 'vitest';

/** The histogram (2.3.0 chart rework). */

const THEME = {
  foreground: '#e1e4e8',
  foregroundSecondary: '#8b929e',
  background: '#18181c',
  backgroundSecondary: '#1f1f25',
  border: '#32323c',
  primary: '#00D474',
  isDark: true,
  chartColors: ['#00D474', '#6366f1']
} as ChartTheme;

const config = (over: Partial<ChartConfig> = {}): ChartConfig => ({
  chartType: 'histogram',
  xAxisField: 'v',
  aggregation: 'count',
  ...over
});
const rowsOf = (values: unknown[]) => values.map((v) => ({ v }));
const total = (data: ReturnType<typeof histogramChartData>) =>
  (data.bins ?? []).reduce((n, b) => n + b.count, 0);

describe('quantiles', () => {
  it('interpolates between order statistics (type 7)', () => {
    const sorted = [1, 2, 3, 4];
    expect(sortedQuantile(sorted, 0.25)).toBe(1.75);
    expect(sortedQuantile(sorted, 0.5)).toBe(2.5);
    expect(sortedQuantile(sorted, 1)).toBe(4);
    expect(sortedQuantile([7], 0.75)).toBe(7);
    expect(sortedQuantile([], 0.5)).toBeNaN();
  });

  it('gives the same quantile by selection as by sorting', () => {
    let seed = 3;
    const values = Array.from({ length: 1001 }, () => {
      seed = (seed * 16807) % 2147483647;
      return Math.round(seed % 500);
    });
    const sorted = [...values].sort((a, b) => a - b);
    for (const p of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
      expect(selectQuantile(Float64Array.from(values), values.length, p)).toBeCloseTo(
        sortedQuantile(sorted, p)
      );
    }
  });
});

describe('the bin count and the edges', () => {
  it('follows Freedman–Diaconis, falls back to Sturges for an IQR of 0, and holds to 5–50', () => {
    // 2 × 10 / ∛1000 = 2, so a range of 40 makes 20 bins.
    expect(autoBinCount(1000, 10, 40)).toBe(20);
    // ⌈log₂ 1000⌉ + 1 = 11.
    expect(autoBinCount(1000, 0, 40)).toBe(11);
    expect(autoBinCount(1000, 0.001, 1000)).toBe(50);
    expect(autoBinCount(8, 100, 1)).toBe(5);
  });

  it('takes a step of 1, 2 or 5 × 10^k that covers the range', () => {
    expect(niceEdges(3, 97, 10, { min: 5, max: 50 }, false)).toEqual({
      lo: 0,
      step: 10,
      count: 10
    });
    expect(niceEdges(0.12, 0.93, 8, { min: 5, max: 50 }, false)).toEqual({
      lo: 0.1,
      step: 0.1,
      count: 9
    });
    // Whole values never get a step under 1, and the maximum gets a bin of its own.
    expect(niceEdges(1, 5, 20, { min: 2, max: 200 }, true)).toEqual({ lo: 1, step: 1, count: 5 });
  });
});

describe('histogram chart data', () => {
  it('counts the values per bin, [lo, hi) with the last holding its upper edge', () => {
    const data = histogramChartData(rowsOf([0, 5, 10, 10, 19.5, 20]), 'v', 4);
    expect(data.bins).toEqual([
      { lo: 0, hi: 5, count: 1 },
      { lo: 5, hi: 10, count: 1 },
      { lo: 10, hi: 15, count: 2 },
      { lo: 15, hi: 20, count: 2 }
    ]);
    expect(data.labels).toEqual(['0 – 5', '5 – 10', '10 – 15', '15 – 20']);
    expect(data.series).toEqual([{ name: 'v', values: [1, 1, 2, 2], measureIndex: 0 }]);
  });

  it('puts a value on a decimal edge into the bin it opens', () => {
    const data = histogramChartData(rowsOf([0, 0.1, 0.2, 0.3, 0.7, 1]), 'v', 10);
    expect(data.bins?.[3]).toEqual({ lo: 0.3, hi: 0.4, count: 1 });
    expect(data.bins?.[7]).toEqual({ lo: 0.7, hi: 0.8, count: 1 });
    expect(data.bins?.at(-1)).toEqual({ lo: 0.9, hi: 1, count: 1 });
    expect(total(data)).toBe(6);
  });

  it('reads wrappers and numeric text, and counts the values that are not numbers', () => {
    const rows = [
      { v: { $numberDecimal: '2.5' } },
      { v: { $numberLong: '4' } },
      { v: '3' },
      { v: 'n/a' },
      { v: null },
      {}
    ];
    const kinds = new Map([['v', { numericText: true as const }]]);
    const data = histogramChartData(rows, 'v', undefined, kinds);
    expect(total(data)).toBe(3);
    expect(data.notes).toEqual([{ code: 'values-skipped', facts: { field: 'v', skipped: 1 } }]);
    expect(total(histogramChartData(rows, 'v', undefined))).toBe(2);
  });

  it('makes one bin of a field with one value, and none of a field with no number', () => {
    expect(histogramChartData(rowsOf([7, 7, 7]), 'v', undefined).bins).toEqual([
      { lo: 7, hi: 7, count: 3 }
    ]);
    expect(histogramChartData(rowsOf(['a']), 'v', undefined)).toEqual({
      labels: [],
      series: [],
      bins: [],
      notes: [{ code: 'values-skipped', facts: { field: 'v', skipped: 1 } }]
    });
  });

  it('holds an asked bin count to 2 to 200', () => {
    const rows = rowsOf(Array.from({ length: 1000 }, (_, i) => i));
    expect(histogramChartData(rows, 'v', 1).bins?.length).toBeGreaterThanOrEqual(2);
    expect(histogramChartData(rows, 'v', 1000).bins?.length).toBeLessThanOrEqual(200);
    expect(histogramChartData(rows, 'v', 20).bins?.length).toBe(20);
  });

  it('ends, with no bins and a note, when the range does not fit a double', () => {
    // max - min is Infinity here. The step search once looped for ever on it.
    for (const bins of [5, undefined]) {
      const data = histogramChartData(rowsOf([-1e308, 1e308]), 'v', bins);
      expect(data.bins).toEqual([]);
      expect(data.labels).toEqual([]);
      expect(data.notes).toEqual([{ code: 'range-unsupported', facts: { field: 'v' } }]);
    }
    const drawn = buildChartData(rowsOf([-1e308, 1e308]), config({ bins: 5 }));
    expect(drawn.notes?.[0]?.code).toBe('range-unsupported');
  });

  it('bins a range near the top of a double, where 5 × 10^k overflows', () => {
    const data = histogramChartData(rowsOf([0, 1e308]), 'v', 5);
    expect(total(data)).toBe(2);
    for (const bin of data.bins ?? []) {
      expect(Number.isFinite(bin.lo)).toBe(true);
      expect(Number.isFinite(bin.hi)).toBe(true);
    }
  });

  it('keeps the step search to finite steps', () => {
    const edges = niceEdges(0, 1e308, 5, { min: 2, max: 200 }, false);
    expect(Number.isFinite(edges.step)).toBe(true);
    expect(edges.count).toBeLessThanOrEqual(200);
  });

  it('keeps the edges of tiny values exact, and writes them in scientific notation', () => {
    const data = buildChartData(rowsOf([1e-22, 2e-22, 3e-22]), config({ bins: 3 }));
    const bins = data.bins ?? [];
    expect(bins.length).toBeGreaterThanOrEqual(2);
    for (const bin of bins) expect(bin.hi).toBeGreaterThan(bin.lo);
    expect(total(data)).toBe(3);
    // The same bins as 0.1, 0.2 and 0.3 get, at 1e-21 of their size.
    expect(bins).toEqual([
      { lo: 0, hi: 2e-22, count: 1 },
      { lo: 2e-22, hi: 4e-22, count: 2 }
    ]);
    expect(data.labels).toEqual(['0 – 2e-22', '2e-22 – 4e-22']);
    expect(data.labels.join()).not.toContain('0 – 0');
  });

  it('writes the edges of a step past 1e15 in scientific notation', () => {
    const data = histogramChartData(rowsOf([0, 1e17, 3e17]), 'v', 3);
    expect(total(data)).toBe(3);
    expect(data.labels[0]).toMatch(/^0 – \de\+17$/);
    expect(edgeLabel(1e-22, 0)).toBe('1e-22');
    expect(edgeLabel(0.30000000000000004, 0.1)).toBe((0.3).toLocaleString());
  });

  it('draws from buildChartData with no Y field', () => {
    const data = buildChartData(rowsOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), config());
    expect(total(data)).toBe(10);
  });

  it('bins 500,000 rows in linear time, with no spread of the values', () => {
    let seed = 11;
    const rows = Array.from({ length: 500_000 }, () => {
      seed = (seed * 48271) % 2147483647;
      return { v: (seed % 100_000) / 7 };
    });
    const started = performance.now();
    const data = histogramChartData(rows, 'v', undefined);
    const elapsed = performance.now() - started;
    expect(total(data)).toBe(500_000);
    expect(data.bins?.length).toBeGreaterThanOrEqual(5);
    expect(data.bins?.length).toBeLessThanOrEqual(50);
    // Measured at about 45 ms; the bound only catches a quadratic step.
    expect(elapsed).toBeLessThan(3000);
    console.info(`histogram of 500,000 rows: ${Math.round(elapsed)} ms`);
  });
});

describe('histogram chart option', () => {
  const ROWS = rowsOf([0, 5, 10, 10, 19.5, 20]);
  const optionOf = (over: Partial<ChartConfig> = {}, isSmall = false) => {
    const c = config({ bins: 4, ...over });
    return buildChartOption(
      chartOptionInputOf(c, buildChartData(ROWS, c), THEME, { isSmall })
    ) as any;
  };

  it('draws touching bars from edge to edge on a value axis with the edges as ticks', () => {
    const option = optionOf();
    expect(option.xAxis).toMatchObject({ type: 'value', min: 0, max: 20, interval: 5 });
    const [series] = option.series;
    expect(series.type).toBe('custom');
    expect(series.data).toEqual([
      [0, 5, 1],
      [5, 10, 1],
      [10, 15, 2],
      [15, 20, 2]
    ]);
    const api = {
      value: (i: number) => series.data[2][i],
      coord: ([x, y]: [number, number]) => [x * 10, 100 - y * 10] as [number, number]
    };
    expect(series.renderItem({}, api).shape).toEqual({ x: 100, y: 80, width: 50, height: 20 });
    expect(option.legend).toBeUndefined();
  });

  it('says the bin and its row count in the tooltip', () => {
    const option = optionOf();
    expect(option.tooltip.formatter({ dataIndex: 2 })).toBe('v<br/>10 – 15: <b>2 rows</b>');
    expect(option.tooltip.formatter({ dataIndex: 0 })).toBe('v<br/>0 – 5: <b>1 row</b>');
  });

  it('labels each bar with its count when labels are on', () => {
    const api = (row: number[]) => ({
      value: (i: number) => row[i] as number,
      coord: ([x, y]: [number, number]) => [x, y] as [number, number]
    });
    const on = optionOf({ showLabels: true }).series[0];
    expect(on.renderItem({}, api([0, 5, 2])).textContent.style.text).toBe('2');
    expect(on.renderItem({}, api([0, 5, 0])).textContent).toBeUndefined();
    expect(optionOf().series[0].renderItem({}, api([0, 5, 2])).textContent).toBeUndefined();
  });

  it('draws fewer ticks on a small panel, each on an edge', () => {
    const c = config({ bins: 20 });
    const rows = rowsOf(Array.from({ length: 100 }, (_, i) => i));
    const small = buildChartOption(
      chartOptionInputOf(c, buildChartData(rows, c), THEME, { isSmall: true })
    ) as any;
    expect(small.xAxis.interval).toBe(20);
  });
});
