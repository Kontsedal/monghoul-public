import type { LineSeriesOption, ScatterSeriesOption } from 'echarts';
import type { AggregatedChartData } from '../types';

/**
 * The series of a scatter chart: the points, and a dashed trend line per series when it is on.
 * `buildChartOption` draws the axes around them, and `hasNumericX` tells it which X axis to draw.
 *
 * A scatter of a numeric X carries one point per row (`scatterChartData`). With no points it
 * plots the aggregated categories, one point per label.
 */
export const scatterSeries = (
  chartData: AggregatedChartData,
  colors: string[],
  isSmall?: boolean,
  showTrendLine?: boolean
): { hasNumericX: boolean; series: (ScatterSeriesOption | LineSeriesOption)[] } => {
  const { labels, series } = chartData;
  const rowPoints = series.some((s) => s.points);
  const numericLabels = labels.map(Number);
  const hasNumericX = rowPoints || numericLabels.every((n) => !Number.isNaN(n));
  const pointsOf = (s: (typeof series)[number]): [number, number | null][] =>
    s.points ??
    (hasNumericX
      ? labels.map((_, i) => [numericLabels[i]!, s.values[i] ?? null])
      : s.values.map((v, i) => [i, v]));

  /*
   * Past 2,000 points ECharts' large mode draws a series as one path, not one shape per
   * point. The series colour and the item tooltip stay. A point no longer grows on hover,
   * and a point of 4px or more has no shadow. ECharts applies it to a series of more than
   * `largeThreshold` (2,000) points only.
   */
  const large = series.reduce((n, s) => n + pointsOf(s).length, 0) > 2000;

  const points = series.map((s, idx) => ({
    type: 'scatter' as const,
    name: s.name,
    symbolSize: isSmall ? 8 : 10,
    large,
    data: pointsOf(s),
    itemStyle: {
      color: s.color || colors[idx % colors.length],
      shadowBlur: 6,
      shadowColor: `${colors[idx % colors.length]}40`
    }
  }));

  // Linear regression trend lines
  const trendSeries: LineSeriesOption[] = [];
  if (showTrendLine) {
    for (let idx = 0; idx < series.length; idx++) {
      // Fitted on the points the chart draws, so with rows it is fitted on every row.
      const fitted = pointsOf(series[idx]!).filter(
        (p): p is [number, number] => p[1] !== null && !Number.isNaN(p[1])
      );
      // A categorical X draws its trend across every label index.
      const xVals = labels.map((_, i) => i);
      if (fitted.length < 2) continue;
      // Loops and not `Math.min(...xs)`: a spread passes every point as an argument, and a
      // scatter has one point per row, so a large result throws a RangeError.
      const n = fitted.length;
      let sumX = 0;
      let sumY = 0;
      let xMin = Number.POSITIVE_INFINITY;
      let xMax = Number.NEGATIVE_INFINITY;
      for (const [x, y] of fitted) {
        sumX += x;
        sumY += y;
        if (x < xMin) xMin = x;
        if (x > xMax) xMax = x;
      }
      // The fit is taken about the means. The raw sums of x² and xy lose their low digits on
      // a large result, and the slope then drifts.
      const meanX = sumX / n;
      const meanY = sumY / n;
      let sxx = 0;
      let sxy = 0;
      for (const [x, y] of fitted) {
        sxx += (x - meanX) * (x - meanX);
        sxy += (x - meanX) * (y - meanY);
      }
      if (Math.abs(sxx) < 1e-10) continue;
      const m = sxy / sxx;
      const b = meanY - m * meanX;
      trendSeries.push({
        type: 'line',
        name: series.length > 1 ? `${series[idx]!.name} trend` : 'Trend',
        data: hasNumericX
          ? [
              [xMin, m * xMin + b],
              [xMax, m * xMax + b]
            ]
          : xVals.map((x) => [x, m * x + b]),
        symbolSize: 0,
        showSymbol: false,
        itemStyle: {
          color: series[idx]!.color || colors[idx % colors.length]
        },
        lineStyle: { type: 'dashed', width: 2, opacity: 0.7 },
        tooltip: { show: false }
      });
    }
  }

  return { hasNumericX, series: [...points, ...trendSeries] };
};
