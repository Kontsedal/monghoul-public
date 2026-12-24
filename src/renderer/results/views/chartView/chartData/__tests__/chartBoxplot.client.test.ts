import { boxOf, MAX_OUTLIERS } from '@renderer/results/views/chartView/chartData/chartBoxplot';
import {
  buildChartData,
  chartOptionInputOf
} from '@renderer/results/views/chartView/chartData/chartData';
import { buildChartOption } from '@renderer/results/views/chartView/chartOption/buildChartOption';
import { boxTooltip } from '@renderer/results/views/chartView/chartOption/chartBoxplotOption';
import type { ChartTheme } from '@renderer/results/views/chartView/chartOption/chartTheme';
import type { ChartConfig } from '@shared/types';
import { describe, expect, it } from 'vitest';

/** The box plot (2.3.0 chart rework). */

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
  chartType: 'boxplot',
  xAxisField: 'g',
  yAxisFields: ['v'],
  aggregation: 'none',
  ...over
});

const sorted = (values: number[]) => Float64Array.from(values).sort();

describe('one box', () => {
  it('takes the quartiles by type 7 interpolation, and whiskers within 1.5 × IQR', () => {
    const box = boxOf('a', sorted([1, 2, 3, 4, 5, 6, 7, 8, 100]));
    // Q1 at position 2 and Q3 at position 6 of 0..8.
    expect(box.stats).toEqual({
      min: 1,
      q1: 3,
      median: 5,
      q3: 7,
      max: 100,
      lowWhisker: 1,
      highWhisker: 8
    });
    expect(box.outliers).toEqual([100]);
    expect(box.count).toBe(9);
  });

  it('interpolates between two order statistics', () => {
    const box = boxOf('a', sorted([1, 2, 3, 4, 5, 6]));
    expect(box.stats).toMatchObject({ q1: 2.25, median: 3.5, q3: 4.75 });
  });

  it('draws fewer than 5 values as points with no box', () => {
    const box = boxOf('a', sorted([3, 1, 2, 4]));
    expect(box.stats).toBeUndefined();
    expect(box.values).toEqual([1, 2, 3, 4]);
  });

  it('keeps the 200 most extreme outliers on both sides', () => {
    const values = [
      ...Array.from({ length: 1000 }, (_, i) => 100 + (i % 10)),
      ...Array.from({ length: 150 }, (_, i) => -1000 - i),
      ...Array.from({ length: 150 }, (_, i) => 2000 + i * 2)
    ];
    const box = boxOf('a', sorted(values));
    expect(box.outliersTotal).toBe(300);
    expect(box.outliers).toHaveLength(MAX_OUTLIERS);
    // The 150 high outliers are the further from the median, so all of them stay.
    expect(box.outliers.filter((v) => v >= 2000)).toHaveLength(150);
    expect(box.outliers[0]).toBe(-1149);
    expect(Math.max(...box.outliers.filter((v) => v < 0))).toBe(-1100);
  });
});

describe('box plot chart data', () => {
  const rows = [
    ...[1, 2, 3, 4, 5].map((v) => ({ g: 'b', v })),
    ...[10, 20, 30, 40, 50, 60].map((v) => ({ g: 'a', v: { $numberDecimal: String(v) } })),
    { g: 'c', v: 1 },
    { g: 'c', v: 'x' },
    { g: null, v: 9 },
    { v: 9 }
  ];

  it('makes one box per category, in axis order', () => {
    const data = buildChartData(rows, config());
    expect(data.labels).toEqual(['a', 'b', 'c']);
    expect(data.boxes?.map((b) => [b.name, b.count])).toEqual([
      ['a', 6],
      ['b', 5],
      ['c', 1]
    ]);
    expect(data.boxes?.[1]?.stats?.median).toBe(3);
    expect(data.notes).toEqual([{ code: 'few-values', facts: { categories: ['c'], min: 5 } }]);
  });

  it('makes one box of every row, named after the value field, with no X field', () => {
    const data = buildChartData(rows, config({ xAxisField: '' }));
    expect(data.labels).toEqual(['v']);
    expect(data.boxes?.[0]?.count).toBe(14);
  });

  it('keeps the 50 categories with the most values, and notes the cut', () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      Array.from({ length: i + 1 }, (_, j) => ({ g: `k${String(i).padStart(2, '0')}`, v: j }))
    ).flat();
    const data = buildChartData(many, config());
    expect(data.labels).toHaveLength(50);
    expect(data.labels[0]).toBe('k10');
    expect(data.notes).toContainEqual({
      code: 'categories-cut',
      facts: { axis: 'x', shown: 50, total: 60 }
    });
  });

  it('notes a cut of the outliers', () => {
    const many = [
      ...Array.from({ length: 1000 }, (_, i) => ({ g: 'a', v: i % 10 })),
      ...Array.from({ length: 300 }, (_, i) => ({ g: 'a', v: 1000 + i }))
    ];
    expect(buildChartData(many, config()).notes).toEqual([
      { code: 'outliers-cut', facts: { shown: 200, total: 300 } }
    ]);
  });

  it('boxes 500,000 rows', () => {
    let seed = 5;
    const big = Array.from({ length: 500_000 }, (_, i) => {
      seed = (seed * 48271) % 2147483647;
      return { g: `r${i % 12}`, v: seed % 10_000 };
    });
    const started = performance.now();
    const data = buildChartData(big, config());
    const elapsed = performance.now() - started;
    expect(data.boxes).toHaveLength(12);
    expect(data.boxes?.reduce((n, b) => n + b.count, 0)).toBe(500_000);
    // Measured at about 100 ms; the bound only catches a quadratic step.
    expect(elapsed).toBeLessThan(5000);
    console.info(`box plot of 500,000 rows: ${Math.round(elapsed)} ms`);
  });
});

describe('box plot chart option', () => {
  const rows = [
    ...[1, 2, 3, 4, 5, 6, 7, 8, 100].map((v) => ({ g: 'a', v })),
    { g: 'b', v: 4 },
    { g: 'b', v: 6 }
  ];
  const option = buildChartOption(
    chartOptionInputOf(config(), buildChartData(rows, config()), THEME)
  ) as any;

  it('draws a box per category from its whiskers and quartiles', () => {
    const [boxes, outliers, values] = option.series;
    expect(boxes.type).toBe('boxplot');
    expect(boxes.data).toEqual([[1, 3, 5, 7, 8], []]);
    expect(boxes.itemStyle.borderColor).toBe('#00D474');
    expect(outliers).toMatchObject({ type: 'scatter', name: 'Outliers', data: [[0, 100]] });
    expect(values).toMatchObject({
      type: 'scatter',
      name: 'Values',
      data: [
        [1, 4],
        [1, 6]
      ]
    });
    expect(option.xAxis.data).toEqual(['a', 'b']);
    expect(option.yAxis.scale).toBe(true);
  });

  it('names the five numbers and the count in the tooltip', () => {
    expect(option.series[0].tooltip.formatter({ dataIndex: 0 })).toBe(
      boxTooltip(buildChartData(rows, config()).boxes![0]!)
    );
    const text = option.series[0].tooltip.formatter({ dataIndex: 0 });
    expect(text).toContain('<b>a</b> (9 values)');
    for (const part of ['Max: <b>100</b>', 'Upper whisker: <b>8</b>', 'Q3: <b>7</b>']) {
      expect(text).toContain(part);
    }
    expect(text).toContain('Median: <b>5</b>');
    expect(text).toContain('Q1: <b>3</b>');
    expect(text).toContain('Min: <b>1</b>');
    expect(text).not.toContain('Lower whisker');
    expect(option.series[1].tooltip.formatter({ value: [0, 100] })).toBe('a: <b>100</b>');
  });
});
