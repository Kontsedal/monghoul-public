import { ChartDisplay } from '@renderer/results/views/chartView/components/chartDisplay';
import { profileResult } from '@shared/chart/chartProfile';
import type { ChartConfig } from '@shared/types';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type React from 'react';
import { MdDownload, MdFileDownload } from 'react-icons/md';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getDataURL: vi.fn(() => 'data:image/png;base64,QUJD'),
  setOption: vi.fn(),
  resize: vi.fn(),
  instance: null as unknown,
  save: vi.fn(
    async (_fileType: string, _defaultName: string) =>
      ({ path: 'C:/charts/out.png', grant: 'g-write' }) as { path: string; grant: string } | null
  ),
  writeBinaryFile: vi.fn(async () => undefined),
  toastError: vi.fn(),
  buildChartOption: vi.fn((input: { title?: string }) => ({ series: [], titled: input.title })),
  aggregateChartData: vi.fn(() => ({
    labels: ['a', 'b'],
    series: [{ name: 'total', values: [3, 4] }]
  })),
  scatterChartData: vi.fn(() => ({
    labels: [] as string[],
    series: [{ name: 'total', values: [], points: [[1, 3]] }]
  })),
  observed: [] as Element[],
  disconnected: 0,
  triggerResize: (() => {}) as () => void,
  echartsThrows: false
}));

// A class component, so the parent's `ref` resolves to something with `getEchartsInstance`.
vi.mock('echarts-for-react', async () => {
  const react = await import('react');
  return {
    default: class MockECharts extends react.Component {
      getEchartsInstance() {
        return mocks.instance;
      }
      render() {
        if (mocks.echartsThrows) throw new Error('echarts blew up');
        return react.createElement('div', { 'data-testid': 'echarts' });
      }
    }
  };
});

vi.mock('@renderer/theme/context', () => ({
  useTheme: () => ({ currentTheme: { id: 'midnight-ocean' } })
}));

vi.mock('@renderer/components/toast', () => ({
  useToast: () => ({ error: mocks.toastError, success: vi.fn(), info: vi.fn() })
}));

vi.mock('@renderer/platform/client', () => ({
  trpcClient: { system: { writeBinaryFile: { mutate: mocks.writeBinaryFile } } }
}));

// The host's save dialog answers the picked path with its grant.
vi.mock('@renderer/platform/services/dialogService', () => ({
  dialogService: { saveFileGrant: mocks.save }
}));

vi.mock('@renderer/results/views/chartView/chartOption/buildChartOption', () => ({
  buildChartOption: mocks.buildChartOption
}));

vi.mock('@renderer/results/views/chartView/chartOption/chartTheme', () => ({
  getChartTheme: () => ({ background: '#0b1622', foregroundTertiary: '#999' })
}));

vi.mock('@renderer/results/views/chartView/helpers', async (original) => ({
  ...(await original<object>()),
  aggregateChartData: mocks.aggregateChartData,
  scatterChartData: mocks.scatterChartData
}));

const config = (over: Partial<ChartConfig> = {}): ChartConfig =>
  ({
    chartType: 'bar',
    xAxisField: 'status',
    yAxisField: 'total',
    aggregation: 'sum',
    title: 'Orders by status',
    ...over
  }) as ChartConfig;

const ROUNDED = {
  fields: ['total'],
  note: 'The chart rounds "total": it holds Decimal128 values, which a chart draws as approximate numbers.'
};

const renderChart = (over: Partial<React.ComponentProps<typeof ChartDisplay>> = {}) => {
  const onEdit = vi.fn();
  const view = render(
    <ChartDisplay
      data={[{ status: 'a', total: 3 }]}
      config={config()}
      rounding={null}
      onEdit={onEdit}
      {...over}
    />
  );
  return { ...view, onEdit };
};

describe('ChartDisplay: the work a new config repeats', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    globalThis.ResizeObserver = class {
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
  });

  it('does not aggregate again for a config that differs only in its look', () => {
    const props = { data: [{ status: 'a', total: 3 }], rounding: null, onEdit: vi.fn() };
    const view = render(<ChartDisplay {...props} config={config()} />);
    const calls = mocks.aggregateChartData.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    view.rerender(
      <ChartDisplay {...props} config={config({ title: 'Other', showLegend: false })} />
    );
    expect(mocks.aggregateChartData.mock.calls.length).toBe(calls);
    view.rerender(<ChartDisplay {...props} config={config({ aggregation: 'avg' })} />);
    expect(mocks.aggregateChartData.mock.calls.length).toBe(calls + 1);
  });
});

describe('ChartDisplay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.instance = {
      getDataURL: mocks.getDataURL,
      resize: mocks.resize,
      setOption: mocks.setOption
    };
    mocks.getDataURL.mockReturnValue('data:image/png;base64,QUJD');
    mocks.save.mockResolvedValue({ path: 'C:/charts/out.png', grant: 'g-write' });
    mocks.aggregateChartData.mockReturnValue({
      labels: ['a', 'b'],
      series: [{ name: 'total', values: [3, 4] }]
    });
    mocks.observed = [];
    mocks.disconnected = 0;
    class MockResizeObserver {
      constructor(cb: () => void) {
        mocks.triggerResize = cb;
      }
      observe(el: Element) {
        mocks.observed.push(el);
      }
      disconnect() {
        mocks.disconnected++;
      }
      unobserve() {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);
  });

  /**
   * The chart rule: no silent rounding of a Long or a Decimal128. The controller reads the rule
   * (`chartView.controller.client.test.ts`); the display names the rounded fields on one line, with the
   * full note behind Details, so the rounding is never silent and a narrow chart keeps its height.
   */
  it('names what the chart rounds on one line, with the note behind Details', () => {
    renderChart({ rounding: ROUNDED });

    expect(screen.getByTestId('echarts')).toBeInTheDocument();
    const note = screen.getByTestId('chart-rounded');
    expect(note).toHaveTextContent('The chart rounds "total". Details');
    expect(note).toHaveTextContent('which a chart draws as approximate numbers');
  });

  it('heads the chart with its title and one line in words', () => {
    renderChart();
    expect(screen.getByTestId('chart-title')).toHaveTextContent('Orders by status');
    expect(screen.getByTestId('chart-summary')).toHaveTextContent(
      'Sum of total · by status · 2 values · 7 in total'
    );
    expect(screen.getByTestId('chart-summary')).toHaveAttribute(
      'title',
      'Sum of total · by status · 2 values · 7 in total'
    );
  });

  it('makes a title from the fields when the chart has none, and draws none on the chart', () => {
    renderChart({ config: config({ title: undefined }) });
    expect(screen.getByTestId('chart-title')).toHaveTextContent('Sum of total by status');
    // The header holds the title, so the chart on screen draws no second one.
    renderChart();
    expect(mocks.buildChartOption.mock.calls.at(-1)?.[0]).toMatchObject({ title: undefined });
  });

  it('joins several measures into one value phrase, with no total', () => {
    renderChart({ config: config({ yAxisField: undefined, yAxisFields: ['total', 'count'] }) });
    expect(screen.getByTestId('chart-summary')).toHaveTextContent(
      'Sum of total and count · by status · 2 values'
    );
  });

  it('says "top N of M" when the limit cut the categories, from the profile', () => {
    const profile = profileResult(['a', 'b', 'c', 'd'].map((status, i) => ({ status, total: i })));
    renderChart({ config: config({ dataLimit: 2 }), profile });
    expect(screen.getByTestId('chart-summary')).toHaveTextContent('top 2 of 4');
  });

  it('hands the field kinds to the aggregation, so it reads epoch dates and numeric text', () => {
    const fieldKinds = new Map([['total', { numericText: true as const }]]);
    renderChart({ fieldKinds });
    expect(mocks.aggregateChartData.mock.calls[0]?.at(-1)).toBe(fieldKinds);
  });

  it('hands the option builder the date interval only when the X field is the one bucketed', () => {
    const dateAggregation = { field: 'status', interval: 'week' } as const;
    renderChart({ config: config({ dateAggregation }) });
    expect(mocks.buildChartOption.mock.calls.at(-1)).toEqual([
      expect.objectContaining({ dateInterval: 'week' })
    ]);
    renderChart({ config: config({ dateAggregation: { ...dateAggregation, field: 'other' } }) });
    expect(mocks.buildChartOption.mock.calls.at(-1)).toEqual([
      expect.objectContaining({ dateInterval: undefined })
    ]);
  });

  it('draws a scatter from the points of the rows, not from the aggregation', () => {
    const fieldKinds = new Map([['size', { numericText: true as const }]]);
    renderChart({ config: config({ chartType: 'scatter', xAxisField: 'size' }), fieldKinds });

    expect(mocks.scatterChartData).toHaveBeenCalledWith(
      [{ status: 'a', total: 3 }],
      'size',
      ['total'],
      undefined,
      fieldKinds
    );
    expect(mocks.aggregateChartData).not.toHaveBeenCalled();
    const [{ chartType, chartData }] = mocks.buildChartOption.mock.calls[0] as unknown as [
      { chartType: string; chartData: unknown }
    ];
    expect(chartType).toBe('scatter');
    expect(chartData).toBe(mocks.scatterChartData.mock.results[0]!.value);
    // A scatter has no categories, so the header counts its points.
    expect(screen.getByTestId('chart-summary')).toHaveTextContent('1 point');
  });

  it('shows no total where adding the values means nothing', () => {
    renderChart({ config: config({ aggregation: 'avg' }) });
    expect(screen.getByTestId('chart-summary')).toHaveTextContent(
      'Average of total · by status · 2 values'
    );
    expect(screen.getByTestId('chart-summary').textContent).not.toContain('in total');
  });

  it('skips aggregation entirely when no measure is configured', () => {
    renderChart({ config: config({ yAxisField: undefined }) });

    expect(mocks.aggregateChartData).not.toHaveBeenCalled();
    expect(screen.getByTestId('chart-summary')).toHaveTextContent('0 values');
  });

  it('names the one series a pie draws when the config has more', () => {
    mocks.aggregateChartData.mockReturnValue({
      labels: ['a', 'b'],
      series: [
        { name: 'total', values: [3, 4] },
        { name: 'count', values: [1, 2] }
      ]
    });
    renderChart({
      config: config({ chartType: 'pie', yAxisField: undefined, yAxisFields: ['total', 'count'] })
    });
    expect(screen.getByTestId('chart-pie-series')).toHaveTextContent(
      'A pie draws one series. It shows "total" and leaves out 1 more.'
    );
  });

  it('adds no pie note when the pie has one series', () => {
    renderChart({ config: config({ chartType: 'pie' }) });
    expect(screen.queryByTestId('chart-pie-series')).toBeNull();
  });

  it('prints no aggregation word when the values are drawn as they are', () => {
    renderChart({ config: config({ aggregation: 'none' }) });
    expect(screen.getByTestId('chart-summary')).toHaveTextContent('total · by status · 2 values');
    expect(screen.getByTestId('chart-summary').textContent).not.toContain('Sum');
  });

  it("names its image export apart from the result header's Export of the data", () => {
    renderChart();
    expect(screen.getByText('Export chart')).toBeInTheDocument();
    expect(screen.queryByText('Export')).toBeNull();
  });

  it('drops the button labels when the panel is narrow, and keeps the line', () => {
    renderChart({ isSmall: true });

    expect(screen.queryByText('Export chart')).toBeNull();
    expect(screen.queryByText('Edit')).toBeNull();
    // The buttons are still there, icon-only.
    expect(screen.getByTitle('Export chart as high-resolution PNG')).toBeInTheDocument();
    expect(screen.getByTitle('Edit chart')).toBeInTheDocument();
    expect(screen.getByTestId('chart-summary')).toBeInTheDocument();
  });

  it("draws its image export with another icon than the result header's data export", () => {
    // In a narrow panel both are icon-only, one above the other, so the icon is what tells them apart.
    renderChart({ isSmall: true });
    const chart = screen.getByTitle('Export chart as high-resolution PNG').querySelector('svg');
    const download = render(<MdFileDownload />).container.querySelector('svg');
    const plain = render(<MdDownload />).container.querySelector('svg');
    expect(chart?.innerHTML).not.toBe(download?.innerHTML);
    expect(chart?.innerHTML).not.toBe(plain?.innerHTML);
  });

  it('opens the editor', () => {
    const { onEdit } = renderChart();

    fireEvent.click(screen.getByTestId('chart-edit'));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('hands the option builder the active theme, so a theme switch rebuilds it', () => {
    renderChart();
    expect(mocks.buildChartOption).toHaveBeenCalledWith({
      theme: { background: '#0b1622', foregroundTertiary: '#999' },
      chartType: 'bar',
      chartData: expect.objectContaining({ labels: ['a', 'b'] }),
      title: undefined,
      stacked: undefined,
      seriesColors: undefined,
      isSmall: false,
      showLegend: undefined,
      showLabels: undefined,
      dualAxis: undefined,
      showTrendLine: undefined,
      dateInterval: undefined
    });
  });

  it('resizes the chart when its container does, and stops watching on unmount', () => {
    const { unmount } = renderChart();

    expect(mocks.observed).toHaveLength(1);
    act(() => mocks.triggerResize());
    expect(mocks.resize).toHaveBeenCalledTimes(1);

    unmount();
    expect(mocks.disconnected).toBe(1);
  });

  describe('saving the image', () => {
    const save = async () => {
      await act(async () => {
        fireEvent.click(screen.getByTitle('Export chart as high-resolution PNG'));
      });
    };

    it('renders at high resolution on the chart background and writes the file', async () => {
      renderChart();
      await save();

      expect(mocks.getDataURL).toHaveBeenCalledWith({
        type: 'png',
        pixelRatio: 4,
        backgroundColor: '#0b1622'
      });
      expect(mocks.writeBinaryFile).toHaveBeenCalledWith({
        grant: 'g-write',
        base64: 'QUJD'
      });
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it('draws the title and the rounding note into the image, then puts the screen back', async () => {
      renderChart({ rounding: ROUNDED });
      await save();

      const [image, screenAgain] = mocks.setOption.mock.calls as unknown as [
        [Record<string, unknown>, boolean],
        [Record<string, unknown>, boolean]
      ];
      expect(image[0]).toMatchObject({ titled: 'Orders by status', animation: false });
      expect(image[0]['graphic']).toEqual([
        expect.objectContaining({ style: expect.objectContaining({ text: ROUNDED.note }) })
      ]);
      expect(screenAgain[0]).toMatchObject({ titled: undefined, animation: false });
      expect(screenAgain[1]).toBe(true);
    });

    it('suggests a filename from the chart title and today’s date', async () => {
      renderChart();
      await save();

      // The PNG type appends `.png`.
      const [fileType, suggested] = mocks.save.mock.calls[0] as [string, string];
      expect(fileType).toBe('png');
      expect(suggested).toMatch(/^chart-orders-by-status-\d{4}-\d{2}-\d{2}$/);
    });

    it('names the file after the title made from the fields when the chart is untitled', async () => {
      renderChart({ config: config({ title: undefined }) });
      await save();

      const [, suggested] = mocks.save.mock.calls[0] as [string, string];
      expect(suggested).toMatch(/^chart-sum-of-total-by-status-/);
    });

    it('does nothing at all when the user cancels the dialog', async () => {
      mocks.save.mockResolvedValue(null);
      renderChart();
      await save();

      expect(mocks.writeBinaryFile).not.toHaveBeenCalled();
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it('gives up quietly when the chart produced no image', async () => {
      mocks.getDataURL.mockReturnValue('data:,');
      renderChart();
      await save();

      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it('reports a real write failure rather than looking like a cancel', async () => {
      mocks.writeBinaryFile.mockRejectedValue(new Error('disk full'));
      renderChart();
      await save();

      expect(mocks.toastError).toHaveBeenCalledWith('Failed to save chart image', {
        detail: 'disk full'
      });
    });

    it('still reports a failure that carried no message', async () => {
      mocks.writeBinaryFile.mockRejectedValue('nope');
      renderChart();
      await save();

      expect(mocks.toastError).toHaveBeenCalledWith('Failed to save chart image', {
        detail: 'Unknown error'
      });
    });

    it('does nothing when the chart instance is not up yet', async () => {
      mocks.instance = null;
      renderChart();
      await save();

      expect(mocks.save).not.toHaveBeenCalled();
      expect(mocks.toastError).not.toHaveBeenCalled();
    });
  });

  it('offers a way back to the editor when the chart fails to draw', () => {
    mocks.echartsThrows = true;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { onEdit } = renderChart();

    expect(screen.getByText('Chart rendering failed')).toBeInTheDocument();
    expect(screen.queryByTestId('echarts')).toBeNull();
    // The header survives, so Edit is reachable two ways.
    expect(screen.getByTestId('chart-edit')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit chart' }));
    expect(onEdit).toHaveBeenCalled();
    mocks.echartsThrows = false;
  });

  /**
   * The option and the aggregation are built in this component's own body, above the JSX, so the
   * `ErrorBoundary` around `<ReactECharts>` is not an ancestor of either call. A config that makes
   * `buildChartOption` throw must not take the whole result panel down: both calls are caught where
   * they are made, and the fallback shows.
   */
  it('shows the fallback when building the option fails', () => {
    mocks.buildChartOption.mockImplementation(() => {
      throw new Error('bad option');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const { onEdit } = renderChart();

    expect(screen.getByText('Chart rendering failed')).toBeInTheDocument();
    expect(screen.queryByTestId('echarts')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Edit chart' }));
    expect(onEdit).toHaveBeenCalled();
  });

  it('shows the fallback when aggregating the data fails', () => {
    mocks.aggregateChartData.mockImplementation(() => {
      throw new Error('bad data');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    renderChart();

    expect(screen.getByText('Chart rendering failed')).toBeInTheDocument();
    expect(screen.queryByTestId('echarts')).toBeNull();
  });

  it('reads zero in the summary rather than the last good numbers', () => {
    mocks.buildChartOption.mockImplementation(() => {
      throw new Error('bad option');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    renderChart();

    // The header's line stays and says there is nothing. The mocked aggregation gives `2 values`
    // when the build succeeds.
    expect(screen.getByTestId('chart-summary')).toHaveTextContent('0 values');
  });
});
