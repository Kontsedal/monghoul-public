/**
 * The zoom of a chart with a category axis: the wheel always, and a slider once the axis holds more
 * labels than fit.
 */
import type { EChartsOption } from 'echarts';
import type { ChartTheme } from './chartTheme';

/** Past this many labels the category axis gets a slider. */
export const MAX_LABELS_WITHOUT_SLIDER = 30;

/** The slider under a chart whose categories run along the bottom. */
export const bottomZoom = (
  t: ChartTheme,
  labelCount: number,
  legendVisible: boolean
): EChartsOption['dataZoom'] =>
  labelCount > MAX_LABELS_WITHOUT_SLIDER
    ? [
        {
          type: 'slider',
          show: true,
          bottom: legendVisible ? 24 : 0,
          height: 18,
          borderColor: t.border,
          backgroundColor: t.backgroundSecondary,
          fillerColor: `${t.primary}25`,
          handleStyle: { color: t.primary, borderColor: t.primary },
          textStyle: { color: t.foregroundSecondary, fontSize: 10 },
          dataBackground: {
            lineStyle: { color: t.border },
            areaStyle: { color: t.backgroundSecondary }
          },
          selectedDataBackground: {
            lineStyle: { color: t.primary },
            areaStyle: { color: `${t.primary}1A` }
          },
          start: 0,
          end: Math.min(100, (50 / labelCount) * 100)
        },
        { type: 'inside' }
      ]
    : [{ type: 'inside' }];

/** The slider at the right of a horizontal bar chart. */
export const sideZoom = (t: ChartTheme, labelCount: number): EChartsOption['dataZoom'] =>
  labelCount > MAX_LABELS_WITHOUT_SLIDER
    ? [
        {
          type: 'slider',
          show: true,
          yAxisIndex: 0,
          right: 0,
          width: 18,
          borderColor: t.border,
          backgroundColor: t.backgroundSecondary,
          fillerColor: `${t.primary}25`,
          handleStyle: { color: t.primary, borderColor: t.primary },
          textStyle: { color: t.foregroundSecondary, fontSize: 10 },
          start: 0,
          end: Math.min(100, (30 / labelCount) * 100)
        },
        { type: 'inside' }
      ]
    : [{ type: 'inside' }];
