/**
 * Unwraps `chartEditorController`'s signals into the plain-value `ChartEditorController` the view
 * expects. The editor reads its inputs as signals its parent handed it, so nothing is pushed here.
 *
 * Two things are React's and stay on this side of the seam: the DEFERRAL of the chart, so a
 * change in the strip answers at once and the chart follows (`isComputing` dims it meanwhile),
 * and the editor's own width, which decides the rail or the row of chips (`narrow`, under 720px).
 */
import { useValue } from '@kontsedal/olas-react';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import type { ChartEditorApi } from '@renderer/results/views/chartView/components/chartEditor.controller';
import type { ChartEditorController } from '@renderer/results/views/chartView/components/chartEditor.types';
import { useDeferredValue, useLayoutEffect, useMemo } from 'react';

/** Under this width the suggestions leave the rail for a row of chips. */
const NARROW_EDITOR = 720;
/** The width of the suggestions rail (`w-60`). */
const SUGGESTION_RAIL = 240;

export function useChartEditorBridge(api: ChartEditorApi): ChartEditorController {
  const { isSmall: narrow, width, containerRef } = useContainerWidth(NARROW_EDITOR);
  // The chart area's width: the editor's, less the suggestions rail on a wide panel. To 10px, so
  // a drag of the panel does not build a single number's option at every pixel.
  useLayoutEffect(() => {
    const chartArea = narrow ? width : width - SUGGESTION_RAIL;
    api.setChartWidth(Math.max(0, Math.round(chartArea / 10) * 10));
  }, [api, narrow, width]);

  const draft = useValue(api.draft);
  const config = useValue(api.config);
  const invalid = useValue(api.invalid);
  const appliedIndex = useValue(api.appliedIndex);
  const rowCount = useValue(api.rowCount);
  const isDateX = useValue(api.isDateX);
  const xOptions = useValue(api.xOptions);
  const valueOptions = useValue(api.valueOptions);
  const splitOptions = useValue(api.splitOptions);
  const warnings = useValue(api.warnings);
  const unsaved = useValue(api.unsaved);
  const rounding = useValue(api.rounding);
  const liveChart = useValue(api.chart);
  const chart = useDeferredValue(liveChart);
  const optionsOpen = useValue(api.optionsOpen);
  const undoAvailable = useValue(api.undoAvailable);
  const recommendations = useValue(api.recommendations);
  const kind = useValue(api.kind);
  const yCategoryOptions = useValue(api.yCategoryOptions);
  const stripShown = useValue(api.stripShown);

  return useMemo<ChartEditorController>(
    () => ({
      ...api,
      draft,
      config,
      invalid,
      appliedIndex,
      rowCount,
      isDateX,
      xOptions,
      valueOptions,
      splitOptions,
      warnings,
      unsaved,
      rounding,
      chart,
      isComputing: chart !== liveChart,
      optionsOpen,
      undoAvailable,
      recommendations,
      kind,
      yCategoryOptions,
      stripShown,
      narrow,
      containerRef
    }),
    [
      api,
      draft,
      config,
      invalid,
      appliedIndex,
      rowCount,
      isDateX,
      xOptions,
      valueOptions,
      splitOptions,
      warnings,
      unsaved,
      rounding,
      chart,
      liveChart,
      optionsOpen,
      undoAvailable,
      recommendations,
      kind,
      yCategoryOptions,
      stripShown,
      narrow,
      containerRef
    ]
  );
}
