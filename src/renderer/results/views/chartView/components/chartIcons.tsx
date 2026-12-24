import type { ChartType } from '@shared/types';
import type { IconType } from 'react-icons';
import {
  MdAlignHorizontalLeft,
  MdAreaChart,
  MdBarChart,
  MdCandlestickChart,
  MdEqualizer,
  MdGridOn,
  MdInsertChartOutlined,
  MdPieChart,
  MdPin,
  MdScatterPlot,
  MdShowChart,
  MdStackedBarChart
} from 'react-icons/md';

/**
 * The icon of each chart type, in the filled Material set the app uses. The record is typed over
 * every `ChartType`, so a new type with no icon fails the typecheck.
 */
const CHART_ICONS: Record<ChartType, IconType> = {
  bar: MdBarChart,
  hbar: MdAlignHorizontalLeft,
  line: MdShowChart,
  pie: MdPieChart,
  scatter: MdScatterPlot,
  area: MdAreaChart,
  stackedBar: MdStackedBarChart,
  stackedArea: MdAreaChart,
  kpi: MdPin,
  histogram: MdEqualizer,
  heatmap: MdGridOn,
  boxplot: MdCandlestickChart
};

/** The icon of a chart type. A type this build does not know draws a plain chart icon. */
export function chartTypeIcon(type: string): IconType {
  return (CHART_ICONS as Record<string, IconType>)[type] ?? MdInsertChartOutlined;
}
