import { ErrorBoundary } from '@renderer/components/errorBoundary';
import { useToast } from '@renderer/components/toast';
import { ToolbarButton } from '@renderer/components/toolbarButton';
import { trpcClient } from '@renderer/platform/client';
import { dialogService } from '@renderer/platform/services/dialogService';
import { Button } from '@renderer/primitives/form/button';
import {
  buildChartData,
  type ChartDataInput,
  type ChartLookInput,
  chartOptionInputOf,
  dataInputOf,
  lookInputOf
} from '@renderer/results/views/chartView/chartData/chartData';
import {
  chartTotal,
  pieSeriesNote
} from '@renderer/results/views/chartView/chartData/chartSummary';
import { buildChartOption } from '@renderer/results/views/chartView/chartOption/buildChartOption';
import { getChartTheme } from '@renderer/results/views/chartView/chartOption/chartTheme';
import type { ChartRounding } from '@renderer/results/views/chartView/chartRoundingNote';
import { chartHeaderLine, chartTitleWords } from '@renderer/results/views/chartView/chartWords';
import { keepEqualValue } from '@renderer/results/views/chartView/helpers';
import {
  type ChartFieldKinds,
  getYFields,
  type ResultProfile
} from '@renderer/results/views/chartView/types';
import { chartOptionForMotion } from '@renderer/results/views/reducedMotion';
import { useTheme } from '@renderer/theme/context';
import { logger } from '@renderer/utils/logger';
import type { ChartConfig } from '@shared/types';
import ReactECharts from 'echarts-for-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MdEdit, MdImage, MdInfoOutline, MdWarning } from 'react-icons/md';
import { ChartNotes, RoundingLine } from './chartEditorParts';

type ChartSeriesData = ReturnType<typeof buildChartData>;

/** What the header reads when there is nothing to summarise. */
const NO_CHART_DATA: ChartSeriesData = { labels: [], series: [] };

const ChartErrorFallback = ({ onEdit }: { onEdit: () => void }) => (
  <div className="h-full flex items-center justify-center">
    <div className="text-center max-w-xs">
      <MdWarning className="mx-auto mb-2 text-warning" size={36} aria-hidden />
      <h3 className="text-12 font-medium mb-1 text-foreground-secondary">Chart rendering failed</h3>
      {/* `text-12`: the BODY role, not the dense-metadata one. See the note in
          `chartView.view.tsx`'s empty state. */}
      <p className="text-12 mb-3 text-foreground-tertiary">
        The saved chart produced an error. Edit it to pick other fields.
      </p>
      <Button variant="primary" size="sm" onClick={onEdit}>
        Edit chart
      </Button>
    </div>
  </div>
);

/** The ID of the note the saved image of a rounded chart carries. */
const ROUNDING_NOTE_GRAPHIC = 'monghoul-rounding-note';

/** The note of a pie that draws one of its series. */
const PieNote = ({ message }: { message: string }) => (
  <div
    className="flex items-start gap-1.5 px-3 py-1 text-11 shrink-0 border-b border-border text-foreground-tertiary"
    data-testid="chart-pie-series"
    role="note"
  >
    <MdInfoOutline className="shrink-0 mt-0.5" size={12} aria-hidden />
    <span>{message}</span>
  </div>
);

/**
 * The saved chart: a header with its title and one line of what it draws, in words, then the
 * chart. The header holds the title, so the chart on screen draws none; the saved image draws
 * it, because the image leaves the app without the header.
 */
export const ChartDisplay = memo(
  ({
    data,
    config,
    fieldKinds,
    profile,
    rounding,
    onEdit,
    isSmall = false
  }: {
    data: unknown[];
    config: ChartConfig;
    /** The fields the chart reads as epoch dates or as numbers from text. */
    fieldKinds?: ChartFieldKinds;
    /** The result profile: the header's "top 10 of 38" reads the X field's value count. */
    profile?: ResultProfile;
    /** What the chart rounds: one line here, and the full note in its saved image. */
    rounding: ChartRounding | null;
    onEdit: () => void;
    isSmall?: boolean;
  }) => {
    const chartRef = useRef<ReactECharts>(null);
    /** The chart box's width, which a single number reads to fit its figure. */
    const [panelWidth, setPanelWidth] = useState(0);
    const chartContainerRef = useRef<HTMLDivElement>(null);
    const { currentTheme } = useTheme();
    const toast = useToast();

    /**
     * The aggregation and the option build, together, as one result the render can branch on.
     *
     * Both throw on a configuration ECharts cannot express. Running them in this component's OWN
     * body — above the JSX — puts them outside the `ErrorBoundary` around `<ReactECharts>`, so
     * React has nowhere to route the error. Catching here puts the fallback back within reach,
     * and the boundary stays for the render half.
     */
    // The data reads its part of the config and the option its own, each kept while its value
    // stays the same, so a new config object with the same data does not aggregate again.
    const [keepData] = useState(() => keepEqualValue<ChartDataInput>());
    const [keepLook] = useState(() => keepEqualValue<ChartLookInput>());
    const dataInput = keepData(dataInputOf(config));
    const lookInput = keepLook(lookInputOf(config));
    const aggregated = useMemo<ChartSeriesData | null>(() => {
      try {
        return buildChartData(data, dataInput, fieldKinds);
      } catch (error) {
        logger.error('Failed to build the chart', error, { chartType: dataInput.chartType });
        return null;
      }
    }, [data, dataInput, fieldKinds]);

    // A single number shows its exact figure where it fits, so its option reads the panel's
    // width. Every other chart lays itself out, and is not built again on a resize.
    const optionWidth = aggregated?.kpis ? panelWidth : 0;
    const chart = useMemo<
      { ok: true; data: ChartSeriesData; option: unknown } | { ok: false }
    >(() => {
      if (aggregated === null) return { ok: false };
      try {
        return {
          ok: true,
          data: aggregated,
          option: buildChartOption(
            chartOptionInputOf(
              { ...lookInput, title: undefined },
              aggregated,
              getChartTheme(currentTheme),
              { isSmall, ...(optionWidth > 0 && { width: optionWidth }) }
            )
          )
        };
      } catch (error) {
        logger.error('Failed to build the chart', error, { chartType: lookInput.chartType });
        return { ok: false };
      }
    }, [aggregated, lookInput, isSmall, currentTheme, optionWidth]);

    const chartData = chart.ok ? chart.data : NO_CHART_DATA;
    const title = config.title || chartTitleWords(config);
    const line = useMemo(() => {
      const distinctX = profile?.fields.find((f) => f.path === config.xAxisField)?.distinctCount;
      return chartHeaderLine(config, chartData, {
        titleFromFields: !config.title,
        ...(distinctX !== undefined && { distinctX }),
        total: chartTotal(chartData, config, getYFields(config).length)
      });
    }, [chartData, config, profile]);
    const pieNote = pieSeriesNote(chartData, config.chartType);

    useEffect(() => {
      const container = chartContainerRef.current;
      if (!container) return;
      const observer = new ResizeObserver((entries) => {
        chartRef.current?.getEchartsInstance()?.resize({ width: 'auto', height: 'auto' });
        // To 10px, so a drag of the panel does not build the option at every pixel.
        const width = entries?.[0]?.contentRect.width;
        if (width) setPanelWidth(Math.round(width / 10) * 10);
      });
      observer.observe(container);
      return () => observer.disconnect();
    }, []);

    const handleSaveImage = useCallback(async () => {
      const instance = chartRef.current?.getEchartsInstance();
      if (!instance || !chart.ok) return;
      try {
        const theme = getChartTheme(currentTheme);
        // The image carries the title, which the header shows on screen, and a rounded chart's
        // note: the image leaves the app. Both are drawn with no animation, so
        // the capture is the finished frame, and the screen's option comes back after it.
        const titled = buildChartOption(
          chartOptionInputOf({ ...config, title }, chart.data, theme, { isSmall: false })
        );
        instance.setOption(
          {
            ...titled,
            animation: false,
            ...(rounding !== null && {
              graphic: [
                {
                  id: ROUNDING_NOTE_GRAPHIC,
                  type: 'text',
                  left: 8,
                  bottom: 4,
                  style: { text: rounding.note, fill: theme.foregroundTertiary, fontSize: 10 }
                }
              ]
            })
          },
          true
        );
        let dataURL: string;
        try {
          dataURL = instance.getDataURL({
            type: 'png',
            pixelRatio: 4,
            backgroundColor: theme.background
          });
        } finally {
          instance.setOption({ ...(chart.option as object), animation: false }, true);
        }
        if (!dataURL || dataURL === 'data:,') return;
        const base64 = dataURL.split(',')[1];
        if (!base64) return;

        // The write takes the dialog's grant, not its path. The type
        // appends `.png`.
        const defaultName = `chart-${title.replace(/[^a-z0-9]/gi, '-').toLowerCase() || 'export'}-${new Date().toISOString().split('T')[0]}`;
        const picked = await dialogService.saveFileGrant('png', defaultName);
        if (!picked) return;

        await trpcClient.system.writeBinaryFile.mutate({ grant: picked.grant, base64 });
      } catch (error) {
        // A CANCEL has already returned above (`!picked`), so anything that lands here is a real
        // failure — a disk that is full, a path that cannot be written. Swallowing it would look
        // exactly like cancelling.
        toast.error('Failed to save chart image', {
          detail: error instanceof Error ? error.message : 'Unknown error'
        });
      }
    }, [chart, config, title, toast, currentTheme, rounding]);

    const header = (
      <div className="flex items-start justify-between gap-3 px-3 py-1.5 border-b border-border shrink-0 bg-background-secondary">
        <div className="min-w-0 flex flex-col">
          <h3
            className="text-12 font-medium text-foreground truncate"
            title={title}
            data-testid="chart-title"
          >
            {title}
          </h3>
          {line && (
            <p
              className="text-11 text-foreground-tertiary truncate"
              title={line}
              data-testid="chart-summary"
            >
              {line}
            </p>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0 pt-px">
          {/* "Export chart", because the result header's Export beside it saves the data. */}
          <ToolbarButton onClick={handleSaveImage} title="Export chart as high-resolution PNG">
            <MdImage size={14} />
            {!isSmall && <span className="text-11 font-medium">Export chart</span>}
          </ToolbarButton>
          <ToolbarButton onClick={onEdit} title="Edit chart" data-testid="chart-edit">
            <MdEdit size={14} />
            {!isSmall && <span className="text-11 font-medium">Edit</span>}
          </ToolbarButton>
        </div>
      </div>
    );

    // `chart-display` marks a RENDERED chart, which is a different claim from the Chart tab
    // existing. The tab button (`result-view-chart`) is present whenever the result COULD be
    // charted, so waiting on it proves nothing about what is on screen.
    return (
      <div className="h-full flex flex-col min-h-0 overflow-hidden" data-testid="chart-display">
        {header}
        {(rounding !== null || (chartData.notes?.length ?? 0) > 0) && (
          <div className="px-3 py-1 shrink-0 border-b border-border flex flex-col gap-0.5">
            {rounding !== null && <RoundingLine rounding={rounding} testId="chart-rounded" />}
            <ChartNotes notes={chartData.notes} testId="chart-notes" />
          </div>
        )}
        {pieNote !== null && <PieNote message={pieNote} />}

        <div ref={chartContainerRef} className="flex-1 min-h-0 overflow-hidden relative">
          <div className="absolute inset-0 p-2">
            <ErrorBoundary fallback={<ChartErrorFallback onEdit={onEdit} />}>
              {chart.ok ? (
                <ReactECharts
                  ref={chartRef}
                  option={chartOptionForMotion(chart.option)}
                  notMerge
                  style={{ height: '100%', width: '100%' }}
                  opts={{ renderer: 'canvas' }}
                />
              ) : (
                <ChartErrorFallback onEdit={onEdit} />
              )}
            </ErrorBoundary>
          </div>
        </div>
      </div>
    );
  }
);

ChartDisplay.displayName = 'ChartDisplay';
