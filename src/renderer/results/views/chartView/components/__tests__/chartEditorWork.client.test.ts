import { computed, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { themeService } from '@renderer/platform/services';
import * as chartData from '@renderer/results/views/chartView/chartData/chartData';
import { chartFieldKinds, chartFieldList } from '@renderer/results/views/chartView/chartFields';
import * as rounding from '@renderer/results/views/chartView/chartRoundingNote';
import { chartEditorController } from '@renderer/results/views/chartView/components/chartEditor.controller';
import { profileResult } from '@shared/chart/chartProfile';
import { recommendCharts } from '@shared/chart/chartRecommend';
import type { ChartConfig } from '@shared/types';
import { describe, expect, it, vi } from 'vitest';

/**
 * What the chart editor works out again on a change. A change of the look (the title, the legend,
 * the labels, the width of a single number) draws the chart again from the data it has. Only a
 * change of what the data reads aggregates the rows again, and only a change of the fields the
 * rounding rule reads scans them again.
 */

vi.mock('@renderer/results/views/chartView/chartData/chartData', async (original) => {
  const module = await original<typeof chartData>();
  return { ...module, buildChartData: vi.fn(module.buildChartData) };
});
vi.mock('@renderer/results/views/chartView/chartRoundingNote', async (original) => {
  const module = await original<typeof rounding>();
  return { ...module, chartRounding: vi.fn(module.chartRounding) };
});

const ROWS = Array.from({ length: 30 }, (_, i) => ({
  day: { $date: new Date(Date.UTC(2026, 7, 1 + i)).toISOString() },
  orders: 100 + ((i * 37) % 90),
  channel: ['organic', 'paid', 'email'][i % 3]
}));

function setup(initialConfig: ChartConfig) {
  const rows = signal(ROWS);
  const profile = computed(() => profileResult(rows.value));
  const fieldKinds = computed(() => chartFieldKinds(chartFieldList(profile.value)));
  const recommendations = computed(() => recommendCharts(profile.value).recommendations);
  return createTestController(chartEditorController, {
    deps: { theme: themeService },
    props: {
      rows: rows as never,
      profile,
      fieldKinds,
      recommendations,
      isSmall: signal(false),
      initialConfig,
      save: vi.fn(),
      cancel: undefined
    }
  });
}

const dataCalls = () => vi.mocked(chartData.buildChartData).mock.calls.length;
const scanCalls = () => vi.mocked(rounding.chartRounding).mock.calls.length;

describe('chartEditorController — the work a change repeats', () => {
  it('draws a title, a legend, labels and a width again with no new aggregation or scan', () => {
    const c = setup({
      chartType: 'kpi',
      xAxisField: '',
      yAxisFields: ['orders'],
      aggregation: 'sum'
    });
    const { api } = c;
    expect(api.chart.value?.ok).toBe(true);
    expect(api.rounding.value).toBeNull();
    const data = dataCalls();
    const scans = scanCalls();

    api.setTitle('Orders');
    expect(api.chart.value?.ok).toBe(true);
    api.setTitle('Orders in August');
    api.setShowLegend(false);
    api.setShowLabels(true);
    api.setChartWidth(1600);
    expect(api.chart.value?.ok).toBe(true);
    expect(api.rounding.value).toBeNull();

    expect(dataCalls()).toBe(data);
    expect(scanCalls()).toBe(scans);
    c.dispose();
  });

  it('aggregates again when a key the data reads changes', () => {
    const c = setup({
      chartType: 'bar',
      xAxisField: 'channel',
      yAxisFields: ['orders'],
      aggregation: 'sum'
    });
    const { api } = c;
    expect(api.chart.value?.ok).toBe(true);
    const data = dataCalls();
    api.setTitle('Orders');
    expect(api.chart.value?.ok).toBe(true);
    expect(dataCalls()).toBe(data);
    api.setAggregation('avg');
    expect(api.chart.value?.ok).toBe(true);
    expect(dataCalls()).toBe(data + 1);
    c.dispose();
  });
});
