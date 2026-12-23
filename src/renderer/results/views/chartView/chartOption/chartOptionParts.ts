/**
 * The parts of an ECharts option that `buildChartOption` makes once and every chart kind uses:
 * the theme's colours, the title and the tooltip, and the axis styles. A chart kind with an
 * option module of its own (`chartKpiOption.ts`, `chartHistogramOption.ts`, …) gets them here,
 * so it draws with the same look as the other charts.
 */
import type { DateInterval } from '@shared/types';
import type { EChartsOption } from 'echarts';
import type { ChartTheme } from './chartTheme';

export interface ChartOptionParts {
  t: ChartTheme;
  /** The series colours: the configuration's own, or the theme's chart colours. */
  colors: string[];
  isSmall: boolean;
  /** The width of the chart's panel in pixels, when the caller measured it. */
  width?: number;
  title?: string;
  showLabels?: boolean;
  /** The option every chart starts from: the title, the tooltip, the legend and the grid. */
  base: EChartsOption;
  /** The tooltip's surface, border and text, without a trigger or a formatter. */
  tooltipStyle: Record<string, unknown>;
  axisLabel: { color: string; fontSize: number };
  /** The interval of the date buckets on the X axis, when the X field is bucketed. */
  dateInterval?: DateInterval;
  /** A value axis with no line and no ticks, its split lines in the theme's divider colour. */
  valueAxis: Record<string, unknown> & { axisLabel: Record<string, unknown> };
}
