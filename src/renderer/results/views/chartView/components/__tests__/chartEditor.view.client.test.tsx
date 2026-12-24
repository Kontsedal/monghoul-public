import { computed, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { themeService } from '@renderer/platform/services';
import { chartFieldKinds, chartFieldList } from '@renderer/results/views/chartView/chartFields';
import { chartEditorController } from '@renderer/results/views/chartView/components/chartEditor.controller';
import { profileResult } from '@shared/chart/chartProfile';
import { recommendCharts } from '@shared/chart/chartRecommend';
import type { ChartConfig } from '@shared/types';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// ECharts draws on a canvas, which happy-dom has none of: the chart is a plain box here.
vi.mock('echarts-for-react', async () => {
  const react = await import('react');
  return {
    default: class MockECharts extends react.Component {
      getEchartsInstance() {
        return { resize: () => {} };
      }
      render() {
        return react.createElement('div', { 'data-testid': 'echarts' });
      }
    }
  };
});

import { ChartEditor } from '@renderer/results/views/chartView/components/chartEditor';

/**
 * The chart editor, rendered on its real controller: the suggested charts and Undo, the fields
 * behind the narrow editor's sentence, Save and Cancel, the empty editor that says what to pick,
 * and a warning's own fix.
 */

const CHANNELS = ['organic', 'paid', 'email'];
const ROWS = Array.from({ length: 30 }, (_, i) => ({
  day: { $date: new Date(Date.UTC(2026, 7, 1 + i)).toISOString() },
  orders: 100 + ((i * 37) % 90),
  revenue: 8000 + ((i * 53) % 900) * 10,
  channel: CHANNELS[i % 3]
}));

function mount(options: { rows?: unknown[]; initialConfig?: ChartConfig } = {}) {
  const rows = signal(options.rows ?? ROWS);
  const profile = computed(() => profileResult(rows.value));
  const fieldKinds = computed(() => chartFieldKinds(chartFieldList(profile.value)));
  const recommendations = computed(() => recommendCharts(profile.value).recommendations);
  const save = vi.fn();
  const cancel = vi.fn();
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
      cancel
    }
  });
  render(<ChartEditor api={c.api} />);
  return { api: c.api, save, cancel, recommendations };
}

describe('the chart editor', () => {
  it('draws the first suggestion, and a chip applies another, which Undo cannot take back', async () => {
    const { api, recommendations } = mount();
    expect(await screen.findByTestId('echarts')).toBeInTheDocument();
    const chips = screen.getAllByTestId(/^chart-suggestion-\d+$/);
    expect(chips).toHaveLength(recommendations.peek().length);
    fireEvent.click(chips[1]!);
    expect(api.appliedIndex.peek()).toBe(1);
    expect(api.config.peek()).toEqual(recommendations.peek()[1]!.config);
    expect(screen.queryByTestId('chart-undo')).toBeNull();
  });

  it("a change of the user's own is kept for one Undo after a suggestion", async () => {
    const { api } = mount();
    expect(screen.getByTestId('chart-strip')).toBeInTheDocument();
    api.setTitle('Mine');
    const mine = api.draft.peek();
    fireEvent.click(screen.getAllByTestId(/^chart-suggestion-\d+$/)[1]!);
    fireEvent.click(await screen.findByTestId('chart-undo'));
    expect(api.draft.peek()).toBe(mine);
    expect(screen.queryByTestId('chart-undo')).toBeNull();
  });

  it('Save saves the draft with the query; over a saved chart Cancel goes back to it', () => {
    const saved: ChartConfig = {
      chartType: 'bar',
      xAxisField: 'channel',
      yAxisField: 'orders',
      aggregation: 'sum',
      title: 'Orders by channel'
    };
    const { save, cancel } = mount({ initialConfig: saved });
    fireEvent.click(screen.getByTestId('chart-save'));
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        chartType: 'bar',
        xAxisField: 'channel',
        title: 'Orders by channel'
      })
    );
    fireEvent.click(screen.getByTestId('chart-cancel'));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('rows with no field to chart say what to pick, and Save waits for it', () => {
    mount({ rows: [{ tags: ['a'] }, { tags: ['b', 'c'] }] });
    expect(screen.getByTestId('chart-editor-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('echarts')).toBeNull();
    expect(screen.getByTestId('chart-save')).toBeDisabled();
    expect(screen.queryByTestId('chart-suggestions')).toBeNull();
    // The array field says why it is not offered.
    expect(within(screen.getByTestId('chart-warnings')).getByText(/tags/)).toBeInTheDocument();
  });

  it('a category X with too many values offers its top values', async () => {
    // More than 200 values: a bar per value would not read.
    const many = Array.from({ length: 240 }, (_, i) => ({ sku: `sku-${i}`, sold: i + 1 }));
    const { api } = mount({
      rows: many,
      initialConfig: { chartType: 'bar', xAxisField: 'sku', yAxisField: 'sold', aggregation: 'sum' }
    });
    fireEvent.click(await screen.findByTestId('chart-show-top'));
    await waitFor(() => expect(api.draft.peek().dataLimit).toBe(10));
  });
});
