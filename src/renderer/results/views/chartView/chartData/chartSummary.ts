import type { ChartConfig } from '@shared/types';
import type { AggregatedChartData } from '../types';

/**
 * The total the chart header shows, or `null` when a total means nothing.
 *
 * The total shows only where the sum of the drawn values means something: a sum or a count of
 * one measure. A sum of averages, of minimums or of two different measures is a number with no
 * meaning, so those charts show no total. A pie draws its first series only, so its total is of
 * that series. A scatter draws points and has no total, and neither do the histogram, the box
 * plot, the heatmap, the single number or a 100% stack.
 */
export const chartTotal = (
  chartData: AggregatedChartData,
  config: Pick<ChartConfig, 'chartType' | 'aggregation'>,
  measureCount: number
): number | null => {
  if (chartData.series.some((s) => s.points)) return null;
  // A histogram counts its rows, a box plot and a heatmap draw cells and boxes, and a single
  // number is its own total: the header words their shape instead (`chartHeaderLine`).
  if (chartData.bins || chartData.boxes || chartData.heatmap || chartData.kpis) return null;
  // Shares of 100% add to 100 per label, which is no total of the values.
  if (chartData.percent) return null;
  const additive = config.aggregation === 'sum' || config.aggregation === 'count';
  if (!additive || measureCount !== 1) return null;
  const drawn = config.chartType === 'pie' ? chartData.series.slice(0, 1) : chartData.series;
  return drawn.reduce((sum, s) => sum + s.values.reduce<number>((a, b) => a + (b ?? 0), 0), 0);
};

/**
 * The note a pie shows when its data has more than one series, or `null`. A pie draws the first
 * series only. The editor offers one value field and no split for a pie, but a config that
 * `chart_set` stored can still name more.
 */
export const pieSeriesNote = (
  chartData: AggregatedChartData,
  chartType: ChartConfig['chartType']
): string | null => {
  const [drawn, ...left] = chartData.series;
  if (chartType !== 'pie' || !drawn || left.length === 0) return null;
  return `A pie draws one series. It shows "${drawn.name}" and leaves out ${left.length} more.`;
};
