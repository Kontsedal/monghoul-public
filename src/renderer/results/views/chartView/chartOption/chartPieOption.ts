/**
 * The option of a pie chart: one ring of slices, with the legend at its right when it shows.
 *
 * A pie label goes inside the ring once the legend takes the outside room; in a small panel an
 * outside label has no space.
 */
import { isDarkColor } from '@renderer/theme/colors';
import type { EChartsOption } from 'echarts';
import type { AggregatedChartData } from '../types';
import type { ChartOptionParts } from './chartOptionParts';

export function pieOption(
  chartData: AggregatedChartData,
  parts: ChartOptionParts,
  legendVisible: boolean
): EChartsOption {
  const { labels, series } = chartData;
  const { t, colors, isSmall, showLabels } = parts;
  const labelsInside = isSmall;
  const pieLabelFormatter = labelsInside || legendVisible !== false ? '{d}%' : '{b}: {d}%';
  const sliceValues = labels.map((_, i) => series[0]?.values[i] || 0);
  let pieTotal = 0;
  for (const value of sliceValues) pieTotal += Math.max(0, value);
  return {
    ...parts.base,
    legend:
      legendVisible !== false
        ? {
            type: 'scroll' as const,
            orient: 'vertical' as const,
            right: isSmall ? '2%' : '4%',
            top: 'middle',
            textStyle: { color: t.foregroundSecondary, fontSize: isSmall ? 10 : 11 },
            itemWidth: isSmall ? 10 : 12,
            itemHeight: isSmall ? 10 : 12,
            itemGap: isSmall ? 4 : 6,
            pageIconColor: t.foregroundSecondary,
            pageIconInactiveColor: t.border,
            pageTextStyle: { color: t.foregroundSecondary }
          }
        : undefined,
    series: [
      {
        type: 'pie' as const,
        radius: isSmall ? ['35%', '60%'] : ['40%', '70%'],
        center:
          legendVisible !== false ? (isSmall ? ['35%', '50%'] : ['40%', '50%']) : ['50%', '50%'],
        avoidLabelOverlap: true,
        itemStyle: {
          borderRadius: 4,
          // The gap between slices reads as the surface behind them, so it asks the theme for
          // that colour rather than hardcoding one per mode.
          borderColor: t.background,
          borderWidth: 2
        },
        label: showLabels
          ? {
              show: true,
              position: labelsInside ? ('inside' as const) : ('outside' as const),
              fontSize: isSmall ? 10 : 11,
              // An inside label sits on the SLICE, so its colour comes per slice from the
              // `data` map below rather than from the theme's surface foreground.
              color: labelsInside ? undefined : t.foregroundSecondary,
              formatter: pieLabelFormatter
            }
          : { show: false },
        emphasis: {
          label: {
            show: true,
            position: 'inside' as const,
            fontSize: isSmall ? 12 : 14,
            fontWeight: 'bold' as const,
            /*
             * No colour: an inside label sits on the slice, so the per-slice pair below
             * decides.
             */
            formatter: '{b}\n{d}%'
          },
          scaleSize: 6
        },
        labelLine: { show: !!showLabels && !labelsInside },
        /* `hideOverlap` drops colliding outside labels; the tooltip still names them. */
        labelLayout: { hideOverlap: true },
        data: labels.map((label, i) => {
          const slice = colors[i % colors.length] as string;
          /* Black or white by the slice, with the opposite as a halo; both clear 4.5:1. */
          const onDarkSlice = isDarkColor(slice);
          const sliceLabel = {
            color: onDarkSlice ? '#ffffff' : '#000000',
            textBorderColor: onDarkSlice ? '#000000' : '#ffffff',
            textBorderWidth: 2
          };
          const value = sliceValues[i] ?? 0;
          /* Under 4% no label, or the collision pass would drop one at random. */
          const tooThin = pieTotal > 0 && Math.max(0, value) / pieTotal < 0.04;
          return {
            name: label,
            value,
            itemStyle: { color: slice },
            /*
             * Picked by luminance: the two inks cross at 0.179 at 4.58:1, so either clears the
             * floor.
             */
            label: tooThin ? { show: false } : labelsInside ? sliceLabel : undefined,
            labelLine: tooThin ? { show: false } : undefined,
            // The hover label is drawn inside whatever the plain one does, so it always needs
            // the pair.
            emphasis: { label: sliceLabel }
          };
        })
      }
    ]
  };
}
