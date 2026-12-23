import {
  chartTotal,
  pieSeriesNote
} from '@renderer/results/views/chartView/chartData/chartSummary';
import type { AggregatedChartData } from '@renderer/results/views/chartView/types';
import { describe, expect, it } from 'vitest';

/** One measure split into two groups, with a gap. */
const GROUPED: AggregatedChartData = {
  labels: ['a', 'b'],
  series: [
    { name: 'EU', values: [10, null] },
    { name: 'US', values: [5, 20] }
  ]
};

describe('chartTotal', () => {
  it('totals a sum or a count of one measure across its groups, without the gaps', () => {
    expect(chartTotal(GROUPED, { chartType: 'bar', aggregation: 'sum' }, 1)).toBe(35);
    expect(chartTotal(GROUPED, { chartType: 'bar', aggregation: 'count' }, 1)).toBe(35);
  });

  it('gives no total for an average, a minimum, a maximum or none', () => {
    for (const aggregation of ['avg', 'min', 'max', 'none'] as const) {
      expect(chartTotal(GROUPED, { chartType: 'bar', aggregation }, 1)).toBeNull();
    }
  });

  it('gives no total across two measures', () => {
    expect(chartTotal(GROUPED, { chartType: 'bar', aggregation: 'sum' }, 2)).toBeNull();
  });

  it('totals only the series a pie draws', () => {
    expect(chartTotal(GROUPED, { chartType: 'pie', aggregation: 'sum' }, 1)).toBe(10);
  });

  it('gives no total for the points of a scatter', () => {
    const scatter: AggregatedChartData = {
      labels: [],
      series: [
        {
          name: 'y',
          values: [],
          points: [
            [1, 2],
            [1, 3]
          ]
        }
      ]
    };
    expect(chartTotal(scatter, { chartType: 'scatter', aggregation: 'sum' }, 1)).toBeNull();
  });

  it('names the series a pie draws when it has more than one', () => {
    expect(pieSeriesNote(GROUPED, 'pie')).toBe(
      'A pie draws one series. It shows "EU" and leaves out 1 more.'
    );
    expect(pieSeriesNote(GROUPED, 'bar')).toBeNull();
    expect(
      pieSeriesNote({ labels: ['a'], series: [{ name: 'y', values: [1] }] }, 'pie')
    ).toBeNull();
  });
});
