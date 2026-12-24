/**
 * The chart editor. A wide panel puts the suggestions in a rail at the
 * left; a panel under 720px puts them in one row of chips above the strip. The main area is the
 * strip, "More options", the notes, and then the chart at full size: the chart is the preview.
 * The narrow editor folds the strip behind one line that says the chart in words.
 */

import { Button } from '@renderer/primitives/form/button';
import { Disclosure } from '@renderer/primitives/layout/disclosure';
import {
  chartSentenceWords,
  invalidDetailWords
} from '@renderer/results/views/chartView/chartWords';
import type { ChartEditorController } from '@renderer/results/views/chartView/components/chartEditor.types';
import type { AggregatedChartData } from '@renderer/results/views/chartView/types';
import { cn } from '@renderer/utils/cn';
import { memo } from 'react';
import { MdBarChart, MdExpandMore, MdTune, MdWarningAmber } from 'react-icons/md';
import { ChartCanvas } from './chartCanvas';
import { MoreOptions } from './chartEditorOptions';
import {
  ChartNotes,
  RoundingLine,
  SuggestionChips,
  SuggestionRail,
  WarningLines
} from './chartEditorParts';
import { ChartEditorActions, ChartEditorControls, ChartEditorStrip } from './chartEditorStrip';

/** The chart data has something to draw: labels, points, numbers, bins, boxes or cells. */
const hasDrawing = (data: AggregatedChartData): boolean =>
  data.labels.length > 0 ||
  data.series.some((s) => s.points && s.points.length > 0) ||
  (data.kpis?.length ?? 0) > 0 ||
  (data.bins?.length ?? 0) > 0 ||
  (data.boxes?.length ?? 0) > 0 ||
  (data.heatmap?.cells.length ?? 0) > 0;

/** The words of the chart area when it has no chart to show. */
function emptyWords(controller: ChartEditorController): { title: string; detail: string } | null {
  const { chart, invalid } = controller;
  if (invalid !== null) return { title: invalid, detail: invalidDetailWords(invalid) };
  if (chart && !chart.ok) {
    return {
      title: 'This chart could not be drawn',
      detail: 'Pick another chart type or other fields.'
    };
  }
  if (chart?.ok && !hasDrawing(chart.data)) {
    return {
      title: 'Nothing to draw for these fields',
      detail: 'Pick Row count, or a value that holds numbers.'
    };
  }
  return null;
}

/** What the chart area shows when ECharts itself fails to draw the option. */
const DrawFailed = () => (
  <div className="h-full flex items-center justify-center text-12 text-foreground-tertiary">
    This chart could not be drawn. Pick another chart type or other fields.
  </div>
);

export const ChartEditorView = memo(function ChartEditorView({
  controller
}: {
  controller: ChartEditorController;
}) {
  const {
    narrow,
    containerRef,
    recommendations,
    appliedIndex,
    undoAvailable,
    applySuggestion,
    undo,
    optionsOpen,
    setOptionsOpen,
    rounding,
    warnings,
    chart,
    isComputing,
    stripShown,
    setStripOpen,
    kind,
    draft
  } = controller;
  const empty = emptyWords(controller);
  const suggestions = {
    recommendations,
    appliedIndex,
    undoAvailable,
    onApply: applySuggestion,
    onUndo: undo
  };

  return (
    <div ref={containerRef} className="h-full min-h-0 flex" data-testid="chart-editor">
      {!narrow && recommendations.length > 0 && <SuggestionRail {...suggestions} />}
      <div className="flex-1 min-w-0 flex flex-col min-h-0">
        <div className="shrink-0 flex flex-col gap-2 px-3 pt-2.5 pb-2 border-b border-border">
          {narrow && <SuggestionChips {...suggestions} />}
          {narrow ? (
            <>
              {/* The narrow editor folds its strip behind the chart in words, and keeps Save on
                  that line. A suggestion folds it; an incomplete draft keeps it open. */}
              <div className="flex items-center gap-2 min-w-0">
                <Button
                  variant="ghost"
                  size="sm"
                  className="min-w-0 justify-start px-1 text-foreground"
                  aria-expanded={stripShown}
                  title={stripShown ? 'Hide the fields' : 'Show the fields'}
                  onClick={() => setStripOpen(!stripShown)}
                  data-testid="chart-strip-toggle"
                >
                  <MdTune size={14} aria-hidden className="shrink-0" />
                  <span className="truncate" title={chartSentenceWords(draft, kind.label)}>
                    {chartSentenceWords(draft, kind.label)}
                  </span>
                  <MdExpandMore
                    size={14}
                    aria-hidden
                    className={cn('shrink-0 transition-transform', stripShown && 'rotate-180')}
                  />
                </Button>
                <ChartEditorActions controller={controller} compact />
              </div>
              {stripShown && <ChartEditorControls controller={controller} />}
            </>
          ) : (
            <ChartEditorStrip controller={controller} />
          )}
          {(!narrow || stripShown) && (
            <Disclosure
              variant="inline"
              summary="More options"
              open={optionsOpen}
              onOpenChange={setOptionsOpen}
              data-testid="chart-more-options"
            >
              <MoreOptions controller={controller} />
            </Disclosure>
          )}
          {rounding !== null && <RoundingLine rounding={rounding} testId="chart-preview-rounded" />}
          <ChartNotes notes={chart?.ok ? chart.data.notes : undefined} testId="chart-notes" />
          <WarningLines warnings={warnings} onShowTop={() => controller.setLimit(10)} />
        </div>
        <div
          className={cn('flex-1 min-h-0 relative transition-opacity', isComputing && 'opacity-60')}
        >
          {empty ? (
            <div className="absolute inset-0 flex items-center justify-center p-4">
              <div className="text-center max-w-xs" data-testid="chart-editor-empty">
                {chart && !chart.ok ? (
                  <MdWarningAmber className="mx-auto mb-2 text-warning" size={32} aria-hidden />
                ) : (
                  <MdBarChart
                    className="mx-auto mb-2 text-foreground-tertiary"
                    size={32}
                    aria-hidden
                  />
                )}
                <h3 className="text-12 font-medium mb-1 text-foreground-secondary">
                  {empty.title}
                </h3>
                <p className="text-12 text-foreground-tertiary">{empty.detail}</p>
              </div>
            </div>
          ) : (
            chart?.ok && <ChartCanvas option={chart.option} fallback={<DrawFailed />} />
          )}
        </div>
      </div>
    </div>
  );
});
