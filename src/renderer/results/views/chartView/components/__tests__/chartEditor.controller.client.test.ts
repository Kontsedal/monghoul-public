/**
 * The chart editor (2.3.0 chart rework): the draft's seed, a suggestion and its one Undo, a re-run,
 * validity, the saved config, the chart it draws and the warnings it shows.
 *
 * The editor reads the result through the signals its parent hands it, so a test makes those
 * signals and writes them as a re-run would. All fixtures are module constants (the OOM
 * identity rule).
 */
import { computed, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { themeService } from '@renderer/platform/services';
import { ROW_COUNT } from '@renderer/results/views/chartView/chartDraft';
import { chartFieldKinds, chartFieldList } from '@renderer/results/views/chartView/chartFields';
import { chartEditorController } from '@renderer/results/views/chartView/components/chartEditor.controller';
import { profileResult } from '@shared/chart/chartProfile';
import { recommendCharts } from '@shared/chart/chartRecommend';
import type { ChartConfig } from '@shared/types';
import { describe, expect, it, vi } from 'vitest';

const CHANNELS = ['organic', 'paid', 'email'];
/** 30 days of orders and revenue by channel. */
const ROWS = Array.from({ length: 30 }, (_, i) => ({
  day: { $date: new Date(Date.UTC(2026, 7, 1 + i)).toISOString() },
  orders: 100 + ((i * 37) % 90),
  revenue: 8000 + ((i * 53) % 900) * 10,
  channel: CHANNELS[i % 3]
}));
/** A re-run with other fields: status counts. */
const OTHER_ROWS = Array.from({ length: 12 }, (_, i) => ({
  status: ['shipped', 'pending', 'lost'][i % 3],
  amount: 10 + i
}));
/** Rows with no field a chart can read. */
const NOTHING = [{ tags: ['a'] }, { tags: ['b', 'c'] }];
const DECIMAL_ROWS = [
  { status: 'a', total: { $numberDecimal: '284.90' } },
  { status: 'b', total: { $numberDecimal: '12.10' } }
];

const SAVED: ChartConfig = {
  chartType: 'bar',
  xAxisField: 'channel',
  yAxisField: 'orders',
  aggregation: 'sum',
  presetId: 'category-breakdown',
  title: 'Orders by channel'
};

function setup(
  options: { rows?: unknown[]; initialConfig?: ChartConfig; cancel?: () => void } = {}
) {
  const rows = signal(options.rows ?? ROWS);
  const profile = computed(() => profileResult(rows.value));
  const fieldKinds = computed(() => chartFieldKinds(chartFieldList(profile.value)));
  const recommendations = computed(() => recommendCharts(profile.value).recommendations);
  const save = vi.fn();
  const c = createTestController(chartEditorController, {
    deps: { theme: themeService },
    props: {
      rows: rows as never,
      profile,
      fieldKinds,
      recommendations,
      isSmall: signal(false),
      initialConfig: options.initialConfig,
      save,
      cancel: options.cancel
    }
  });
  return { c, api: c.api, rows, recommendations, save };
}

describe('chartEditorController — the draft', () => {
  it('draws the first suggestion at once on a fresh result, unsaved', () => {
    const { api, recommendations, save, c } = setup();
    const first = recommendations.peek()[0]!;
    expect(api.config.value).toEqual(first.config);
    expect(api.appliedIndex.value).toBe(0);
    expect(api.invalid.value).toBeNull();
    expect(api.unsaved.value).toBe(true);
    expect(api.hasSavedChart).toBe(false);
    expect(api.onCancel).toBeUndefined();
    const chart = api.chart.value;
    expect(chart?.ok).toBe(true);
    expect(save).not.toHaveBeenCalled();
    c.dispose();
  });

  it('opens empty, saying what to pick first, when nothing is suggested', () => {
    const { api, c } = setup({ rows: NOTHING });
    expect(api.recommendations.value).toEqual([]);
    expect(api.draft.value.xAxisField).toBe('');
    expect(api.invalid.value).toBe('Pick a field for X');
    expect(api.chart.value).toBeNull();
    expect(api.warnings.value).toEqual([{ code: 'array-field', facts: { field: 'tags' } }]);
    c.dispose();
  });

  it('opens over a saved chart with that chart as the draft, legacy keys read', () => {
    const cancel = vi.fn();
    const { api, c } = setup({ initialConfig: SAVED, cancel });
    expect(api.draft.value).toEqual({
      chartType: 'bar',
      xAxisField: 'channel',
      yAxisFields: ['orders'],
      aggregation: 'sum',
      title: 'Orders by channel'
    });
    expect(api.hasSavedChart).toBe(true);
    // The saved chart drops its preset id; the editor does not write one.
    expect(api.unsaved.value).toBe(false);
    api.onCancel?.();
    expect(cancel).toHaveBeenCalledOnce();
    c.dispose();
  });

  it('opens a chart type it has no control for, and draws it', () => {
    const legacy: ChartConfig = { ...SAVED, chartType: 'stackedBar', groupByFields: ['channel'] };
    const { api, c } = setup({ initialConfig: legacy });
    expect(api.draft.value.chartType).toBe('stackedBar');
    expect(api.chart.value?.ok).toBe(true);
    api.setChartType('bar');
    expect(api.config.value.chartType).toBe('bar');
    c.dispose();
  });
});

describe('chartEditorController — suggestions and Undo', () => {
  it('applies a suggestion with no Undo when it replaces another suggestion', () => {
    const { api, recommendations, c } = setup();
    expect(recommendations.peek().length).toBeGreaterThan(1);
    api.applySuggestion(1);
    expect(api.appliedIndex.value).toBe(1);
    expect(api.config.value).toEqual(recommendations.peek()[1]!.config);
    expect(api.undoAvailable.value).toBe(false);
    c.dispose();
  });

  it('keeps the draft of the user for one Undo, and drops it on the next change', () => {
    const { api, c } = setup();
    api.setTitle('Mine');
    const mine = api.draft.peek();
    expect(api.appliedIndex.value).toBeNull();
    api.applySuggestion(1);
    expect(api.undoAvailable.value).toBe(true);
    api.undo();
    expect(api.draft.value).toBe(mine);
    expect(api.undoAvailable.value).toBe(false);
    api.applySuggestion(1);
    api.setChartType('area');
    expect(api.undoAvailable.value).toBe(false);
    c.dispose();
  });

  it('ignores a suggestion index past the list', () => {
    const { api, c } = setup();
    const before = api.draft.peek();
    api.applySuggestion(9);
    expect(api.draft.value).toBe(before);
    c.dispose();
  });
});

describe('chartEditorController — a re-run', () => {
  it('gives an untouched suggestion the new first suggestion', () => {
    const { api, rows, recommendations, c } = setup();
    rows.set(OTHER_ROWS);
    expect(api.config.value).toEqual(recommendations.peek()[0]!.config);
    expect(api.config.value.xAxisField).toBe('status');
    rows.set(NOTHING);
    expect(api.invalid.value).toBe('Pick a field for X');
    c.dispose();
  });

  it('keeps a draft the user touched, and finds which suggestion it is', () => {
    const { api, rows, c } = setup();
    api.applySuggestion(1);
    const chosen = api.draft.peek();
    rows.set([...ROWS]);
    expect(api.draft.value).toBe(chosen);
    expect(api.appliedIndex.value).toBe(1);
    rows.set(OTHER_ROWS);
    expect(api.draft.value).toBe(chosen);
    expect(api.appliedIndex.value).toBeNull();
    c.dispose();
  });

  it('keeps the draft of a saved chart', () => {
    const { api, rows, c } = setup({ initialConfig: SAVED });
    const draft = api.draft.peek();
    rows.set(OTHER_ROWS);
    expect(api.draft.value).toBe(draft);
    c.dispose();
  });
});

describe('chartEditorController — the controls', () => {
  it('stores Row count as a count of X and saves that config', () => {
    const { api, save, c } = setup({ initialConfig: SAVED });
    api.setValue(0, ROW_COUNT);
    expect(api.rowCount.value).toBe(true);
    api.setX('day');
    expect(api.isDateX.value).toBe(true);
    api.onSave();
    expect(save).toHaveBeenCalledWith({
      chartType: 'bar',
      xAxisField: 'day',
      yAxisFields: ['day'],
      aggregation: 'count',
      title: 'Orders by channel',
      dateAggregation: { field: 'day', interval: 'day' }
    });
    c.dispose();
  });

  it('refuses to save an incomplete draft', () => {
    const { api, save, c } = setup({ rows: NOTHING });
    api.onSave();
    api.setX('tags');
    expect(api.invalid.value).toBe('Pick a value for Y');
    api.onSave();
    expect(save).not.toHaveBeenCalled();
    c.dispose();
  });

  it('carries every option of More options into the saved config', () => {
    const { api, save, c } = setup({ initialConfig: SAVED });
    api.addValue();
    api.setValue(1, 'revenue');
    api.setDualAxis(true);
    api.setRightAxis(0, true);
    api.addSplit();
    api.setSplit(0, 'channel');
    api.setSort('asc');
    api.setSortField('label');
    api.setLimit(5);
    api.setStacked(true);
    api.setShowLegend(false);
    api.setShowLabels(true);
    api.setAggregation('avg');
    api.setTitle('');
    api.setOptionsOpen(true);
    expect(api.optionsOpen.value).toBe(true);
    api.onSave();
    expect(save).toHaveBeenCalledWith({
      chartType: 'bar',
      xAxisField: 'channel',
      yAxisFields: ['orders', 'revenue'],
      aggregation: 'avg',
      groupByFields: ['channel'],
      stacked: true,
      dualAxis: { rightAxisIndices: [0, 1] },
      sortBy: { field: 'label', direction: 'asc' },
      dataLimit: 5,
      showLegend: false,
      showLabels: true
    });
    c.dispose();
  });

  it('removes a value and a split, and changes the interval of a date X', () => {
    const { api, c } = setup({ initialConfig: SAVED });
    api.addValue();
    api.setValue(1, 'revenue');
    api.removeValue(0);
    expect(api.config.value.yAxisFields).toEqual(['revenue']);
    api.addSplit();
    api.removeSplit(0);
    expect(api.config.value.groupByFields).toBeUndefined();
    api.setX('day');
    api.setInterval('week');
    expect(api.config.value.dateAggregation).toEqual({ field: 'day', interval: 'week' });
    api.setInterval(null);
    expect(api.config.value.dateAggregation).toBeUndefined();
    api.setChartType('scatter');
    api.setShowTrendLine(true);
    expect(api.config.value.showTrendLine).toBe(true);
    c.dispose();
  });

  it('notes what the draft rounds, and nothing while it cannot draw', () => {
    const decimal: ChartConfig = {
      chartType: 'bar',
      xAxisField: 'status',
      yAxisFields: ['total'],
      aggregation: 'sum'
    };
    const { api, c } = setup({ rows: DECIMAL_ROWS, initialConfig: decimal });
    expect(api.rounding.value?.fields).toEqual(['total']);
    expect(api.rounding.value?.note).toContain('The chart rounds "total"');
    api.removeValue(0);
    expect(api.rounding.value).toBeNull();
    c.dispose();
  });
});

describe('chartEditorController — the 2.3.0 kinds', () => {
  it('reads the kind of the draft, and ranks the X of a histogram as values', () => {
    const { api, c } = setup({ initialConfig: SAVED });
    expect(api.kind.value.id).toBe('bar');
    expect(api.xOptions.value[0]?.group).not.toBe('Numbers');
    api.setChartType('histogram');
    expect(api.kind.value.id).toBe('histogram');
    expect(api.xOptions.value[0]?.group).toBe('Numbers');
    // The value moved to the histogram's X.
    expect(api.config.value).toMatchObject({ chartType: 'histogram', xAxisField: 'orders' });
    c.dispose();
  });

  it('sets the rows of a heatmap, its weekday mode, a value as a line, the bins and the percent', () => {
    const { api, c } = setup({ initialConfig: SAVED });
    api.setChartType('heatmap');
    expect(api.invalid.value).toBe('Pick a field for the rows');
    api.setYCategory('channel');
    api.setX('day');
    api.setWeekdayHour();
    expect(api.config.value).toMatchObject({ heatmapMode: 'weekday-hour' });
    expect(api.config.value.yCategoryField).toBeUndefined();
    api.setChartType('bar');
    api.setX('channel');
    api.setValue(0, 'orders');
    api.addValue();
    api.setValue(1, 'revenue');
    api.setSeriesType(1, 'line');
    api.addSplit();
    api.setSplit(0, 'day');
    api.setStacked(true);
    api.setPercent(true);
    expect(api.config.value).toMatchObject({
      seriesTypes: ['bar', 'line'],
      stacked: true,
      stackMode: 'percent'
    });
    api.setChartType('histogram');
    api.setBins(20);
    expect(api.config.value.bins).toBe(20);
    c.dispose();
  });

  it('folds the narrow strip after a suggestion, and keeps it open while the draft lacks a slot', () => {
    const { api, c } = setup();
    expect(api.stripShown.value).toBe(false);
    api.setStripOpen(true);
    expect(api.stripShown.value).toBe(true);
    api.applySuggestion(1);
    expect(api.stripShown.value).toBe(false);
    api.setX('');
    expect(api.stripShown.value).toBe(true);
    c.dispose();
  });

  it('offers categories first for the rows of a heatmap', () => {
    const { api, c } = setup();
    expect(api.yCategoryOptions.value[0]?.group).toBe('Categories');
    c.dispose();
  });
});

describe('chartEditorController — the width of a single number', () => {
  it('draws the exact figure where the chart area has room for it', () => {
    const big = Array.from({ length: 4 }, (_, i) => ({ day: ROWS[i]!.day, orders: 98_765 + i }));
    const kpi: ChartConfig = {
      chartType: 'kpi',
      xAxisField: '',
      yAxisFields: ['orders', 'orders', 'orders', 'orders'],
      aggregation: 'sum'
    };
    const { api, c } = setup({ rows: big, initialConfig: kpi });
    const figure = () => {
      const chart = api.chart.value;
      if (!chart?.ok) throw new Error('no chart');
      return String((chart.option as any).series[0].label.formatter).split('\n')[0];
    };
    // Four numbers in the 520px estimate have no room for "395,066".
    expect(figure()).toBe('{v|395.1K}');
    api.setChartWidth(1600);
    expect(figure()).toBe('{v|395,066}');
    c.dispose();
  });
});
