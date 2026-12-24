import { signal } from '@kontsedal/olas-core';
import { ProviderChartView } from '@renderer/features/sqlQuery/resultArea/providerChart';
import type { ProviderChart } from '@renderer/features/sqlQuery/resultArea/providerQuery.chart';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The chart of a PostgreSQL draft: MongoDB's chart view over the draft's documents.
 */

const hoisted = vi.hoisted(() => ({
  props: [] as Array<Record<string, unknown>>
}));
vi.mock('@renderer/results/views/chartView', () => ({
  ChartView: (props: Record<string, unknown>) => {
    hoisted.props.push(props);
    return <div data-testid="chart-view-stub" />;
  }
}));

function fakeChart(): ProviderChart {
  return {
    view: { items: signal([{ api: { id: 'chart-api' } }]) },
    documents: signal([{ n: 1 }]),
    config: signal({ chartType: 'bar', xAxisField: 'n', aggregation: 'count' }),
    saveConfig: vi.fn()
  } as unknown as ProviderChart;
}

describe('the chart of a SQL result', () => {
  it("is MongoDB's chart view with the draft's documents, configuration and save", async () => {
    const chart = fakeChart();
    render(<ProviderChartView chart={chart} isSmall={false} />);
    expect(await screen.findByTestId('chart-view-stub')).toBeInTheDocument();
    expect(hoisted.props.at(-1)).toMatchObject({
      api: { id: 'chart-api' },
      data: [{ n: 1 }],
      chartConfig: { chartType: 'bar', xAxisField: 'n' },
      onConfigSave: chart.saveConfig,
      isSmall: false
    });
  });
});
