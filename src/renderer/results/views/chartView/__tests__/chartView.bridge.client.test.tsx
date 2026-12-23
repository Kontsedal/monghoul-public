/**
 * A **bridge** test: the real `ChartView` rendered through the real `useChartViewBridge`,
 * `createAppRoot` and `useSession`. The full memo-dep enumeration lives in `chartView.bridge.ts`;
 * this file owns the reactivity gates.
 *
 * The two ECharts-bearing children (`ChartDisplay` and the editor) are stubbed, so the file tests
 * ChartView's own logic: which child renders, and the transitions between them. The editor stub
 * drives the real editor member it is handed: its Save and Cancel are the member's own `onSave`
 * and `onCancel`.
 *
 * Gates:
 * - **Push seam `data`**: an empty to non-empty data push swaps the empty state for the editor.
 *   Red with the `setData` layout push deleted.
 * - **Push seam `chartConfig` and the external reset**: an external config push CLOSES the editor
 *   mid-edit (editor to display). Red with the `setChartConfig` push deleted.
 * - **Push seam `onConfigSave`**: an editor save calls the pushed hub command AND updates
 *   localConfig. Red with the `setOnConfigSave` push deleted (localConfig still updates, the hub
 *   is never told).
 * - **Solo mover `isEditing`**: Edit opens the editor and Cancel closes it, with nothing else
 *   moving. Red with `isEditing` dropped.
 */

import type { ChartRounding } from '@renderer/results/views/chartView/chartRoundingNote';
import type { ChartEditorApi } from '@renderer/results/views/chartView/components/chartEditor.controller';
import type { ChartConfig } from '@shared/types';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/results/views/chartView/components/chartDisplay', () => ({
  ChartDisplay: ({
    config,
    rounding,
    onEdit
  }: {
    config: ChartConfig;
    rounding: ChartRounding | null;
    onEdit: () => void;
  }) => (
    <button
      type="button"
      data-testid="chart-display"
      data-title={config.title}
      data-rounding-note={rounding?.note ?? ''}
      onClick={onEdit}
    >
      display
    </button>
  )
}));

vi.mock('@renderer/results/views/chartView/components/chartEditor', () => ({
  ChartEditor: ({ api }: { api: ChartEditorApi | null }) =>
    api && (
      <div data-testid="chart-editor">
        <button type="button" data-testid="editor-title" onClick={() => api.setTitle('FromEditor')}>
          title
        </button>
        <button type="button" data-testid="editor-save" onClick={api.onSave}>
          save
        </button>
        {api.onCancel && (
          <button type="button" data-testid="editor-cancel" onClick={api.onCancel}>
            cancel
          </button>
        )}
      </div>
    )
}));

import { chartViewController } from '@renderer/results/views/chartView/chartView.controller';
import { ChartView } from '@renderer/results/views/chartView/index';
import type { ChartViewProps } from '@renderer/results/views/chartView/types';
import { useSession } from '@tests/helpers/client/useSession';

/**
 * The mount point takes its `api` as a prop; in the app `resultViewerController`'s `views`
 * collection owns the member and the hub's view hands it down. This harness stands in for that
 * owner with a session of its own (the `resultViewer.bridge.client.test.tsx` shape), seeding what the
 * collection factory peeks. The gate is the same: a real bridge over a real controller under a
 * real root.
 */
function ChartViewHarness(props: ChartViewProps) {
  const api = useSession(chartViewController, {
    data: props.data,
    chartConfig: props.chartConfig
  });
  return <ChartView api={api} {...props} />;
}

const DATA = [
  { category: 'A', value: 10 },
  { category: 'B', value: 20 }
];
const ADVANCED_CONFIG: ChartConfig = {
  chartType: 'bar',
  xAxisField: 'category',
  yAxisField: 'value',
  aggregation: 'sum',
  title: 'Advanced'
};
const PRESET_CONFIG: ChartConfig = {
  chartType: 'bar',
  xAxisField: 'category',
  yAxisField: 'value',
  aggregation: 'sum',
  title: 'Preset',
  presetId: 'top-n'
};

async function renderChart(props: {
  data: unknown;
  chartConfig?: ChartConfig;
  onConfigSave?: (c: ChartConfig) => void;
}) {
  const harness = testHarness();
  const view = render(<ChartViewHarness {...props} />, { wrapper: harness.wrapper });
  await act(async () => {}); // let useSession's layout effect build the controller + push
  return { view, harness };
}

describe('ChartView bridge — the data push', () => {
  it('swaps the empty state for the editor when data is pushed', async () => {
    // Red with the `setData` layout push deleted: the empty state never gives way.
    const { view } = await renderChart({ data: [] });
    expect(screen.getByText('No data to chart')).toBeInTheDocument();
    expect(screen.queryByTestId('chart-editor')).toBeNull();

    await act(async () => {
      view.rerender(<ChartViewHarness data={DATA} />);
    });
    expect(screen.getByTestId('chart-editor')).toBeInTheDocument();
  });
});

describe('ChartView bridge — the rounding', () => {
  it('hands the display the note of a saved chart it rounds', async () => {
    // Red with the bridge's `rounding` read deleted: the display gets no sentence.
    const decimals = [{ category: 'A', value: { $numberDecimal: '0.1' } }];
    await renderChart({ data: decimals, chartConfig: ADVANCED_CONFIG });
    expect(screen.getByTestId('chart-display').getAttribute('data-rounding-note')).toContain(
      'The chart rounds "value"'
    );
  });
});

describe('ChartView bridge — the chartConfig push + external reset', () => {
  it('closes the editor mid-edit when an external config is pushed', async () => {
    // Start displayed. Edit opens the editor. Push a NEW config (an MCP save): the editor closes
    // (editor to display). Red with the `setChartConfig` push deleted: the editor stays open.
    const { view } = await renderChart({ data: DATA, chartConfig: ADVANCED_CONFIG });
    expect(screen.getByTestId('chart-display')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('chart-display')); // onEdit
    });
    expect(screen.getByTestId('chart-editor')).toBeInTheDocument();

    await act(async () => {
      view.rerender(<ChartViewHarness data={DATA} chartConfig={PRESET_CONFIG} />);
    });
    expect(screen.getByTestId('chart-display')).toHaveAttribute('data-title', 'Preset');
    expect(screen.queryByTestId('chart-editor')).toBeNull();
  });
});

describe('ChartView bridge — the onConfigSave push', () => {
  it('calls the pushed hub command and updates localConfig on save', async () => {
    // No config, so the editor draws its first suggestion. Save: `onConfigSave` fires AND the view
    // switches to the display with the saved config. Red with `setOnConfigSave` deleted:
    // localConfig still updates (the display shows) but the hub command is never called.
    const onConfigSave = vi.fn();
    await renderChart({ data: DATA, onConfigSave });
    expect(screen.getByTestId('chart-editor')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('editor-title'));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('editor-save'));
    });
    expect(onConfigSave).toHaveBeenCalledWith(expect.objectContaining({ title: 'FromEditor' }));
    expect(screen.getByTestId('chart-display')).toHaveAttribute('data-title', 'FromEditor');
  });
});

describe('ChartView bridge — the isEditing solo-mover', () => {
  it('opens the editor on Edit (isEditing moves alone)', async () => {
    // Red with `isEditing` dropped from the memo deps: Edit never opens the editor.
    await renderChart({ data: DATA, chartConfig: PRESET_CONFIG });
    expect(screen.getByTestId('chart-display')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('chart-display')); // onEdit
    });
    expect(screen.getByTestId('chart-editor')).toBeInTheDocument();
    expect(screen.queryByTestId('chart-display')).toBeNull();
  });

  it('closes the editor on Cancel (isEditing moves alone)', async () => {
    // A saved chart, then Edit opens the editor (Cancel exists because a saved chart does). Cancel
    // closes the editor and nothing else moves.
    await renderChart({ data: DATA, chartConfig: ADVANCED_CONFIG });
    await act(async () => {
      fireEvent.click(screen.getByTestId('chart-display'));
    });
    expect(screen.getByTestId('chart-editor')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('editor-cancel'));
    });
    expect(screen.getByTestId('chart-display')).toBeInTheDocument();
    expect(screen.queryByTestId('chart-editor')).toBeNull();
  });
});
