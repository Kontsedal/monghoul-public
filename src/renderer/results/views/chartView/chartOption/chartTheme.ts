/**
 * The ECharts view of a theme: the eight chart colours and the dark or light verdict for the
 * tooltip background. Derived from the `ThemeConfig` through `themeToCSSVariables` (the map the
 * provider writes to the document, computed purely), not read with `getComputedStyle`, which would
 * throw outside a DOM and hide the theme from every memo; so the editor's `chart` computed rebuilds
 * on a theme switch by itself.
 */
import { colorToRgba, rgbaToHex } from '@renderer/theme/colors';
import { themeToCSSVariables } from '@renderer/theme/resolver';
import type { ThemeConfig } from '@shared/theme/types';

export interface ChartTheme {
  foreground: string;
  foregroundSecondary: string;
  foregroundTertiary: string;
  background: string;
  backgroundSecondary: string;
  backgroundTertiary: string;
  border: string;
  primary: string;
  isDark: boolean;
  chartColors: string[];
}

/**
 * The colour spellings a theme actually uses: `#rgb` / `#rgba` shorthand, `#rrggbb` /
 * `#rrggbbaa`, and an `rgb()` / `rgba()` triple. Anything else answers `null`, and the caller
 * treats that like a missing variable rather than guessing — reading `#fff` as a dark
 * background (which a length test does) renders a light theme with dark tooltips.
 */
const parseColorChannels = (color: string): [number, number, number] | null => {
  const value = color.trim();
  const rgb = value.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];

  const c = value.replace('#', '');
  if (/^[0-9a-f]{3,4}$/i.test(c)) {
    // Shorthand doubles each digit: `#1a2` is `#11aa22`.
    return [
      parseInt(`${c[0]}${c[0]}`, 16),
      parseInt(`${c[1]}${c[1]}`, 16),
      parseInt(`${c[2]}${c[2]}`, 16)
    ];
  }
  if (/^[0-9a-f]{6,8}$/i.test(c)) {
    return [parseInt(c.slice(0, 2), 16), parseInt(c.slice(2, 4), 16), parseInt(c.slice(4, 6), 16)];
  }
  return null;
};

/** Relative luminance in [0, 1], or `null` for a colour this cannot read. */
export const luminance = (color: string): number | null => {
  const channels = parseColorChannels(color);
  if (!channels) return null;
  const toLinear = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = channels;
  return 0.2126 * toLinear(r / 255) + 0.7152 * toLinear(g / 255) + 0.0722 * toLinear(b / 255);
};

const CHART_COLOR_COUNT = 12;

/**
 * The chart colours for a theme that sets no `chartColors`: such a theme emits no
 * `--color-chart-N` at all. The eight core colours always have a variable, because
 * `themeToCSSVariables` falls back to `DEFAULT_THEME_VALUES` for each of them.
 */
const FALLBACK_CHART_COLORS = [
  '#30b378',
  '#9496e3',
  '#c99336',
  '#dd80af',
  '#33acc1',
  '#de8484',
  '#b68ae0',
  '#d48e5c',
  '#789edb',
  '#de8291',
  '#30b360',
  '#d07edd'
];

/**
 * The split lines of a value axis: solid, in the theme's divider colour, as the Cluster Monitor
 * trend charts draw theirs. A light theme's divider is darker against its surface than a dark
 * theme's is, so it gets a lower opacity to stay as quiet. A colour mixed for one mode would
 * leave the lines all but invisible.
 */
export const chartGridLine = (t: ChartTheme) => ({
  lineStyle: { color: t.border, opacity: t.isDark ? 1 : 0.8, type: 'solid' as const }
});

/**
 * The colour `share` of the way from `from` to `to`, as hex. A heatmap's lowest value takes a
 * little of the chart colour over the theme's background, so the scale starts from the surface
 * in a light theme and in a dark one. A colour this cannot read gives `to`.
 */
export const mixColors = (from: string, to: string, share: number): string => {
  const a = colorToRgba(from);
  const b = colorToRgba(to);
  if (!a || !b) return to;
  const mix = (x: number, y: number) => x + (y - x) * share;
  return rgbaToHex(mix(a.r, b.r), mix(a.g, b.g), mix(a.b, b.b));
};

export const getChartTheme = (theme: ThemeConfig): ChartTheme => {
  const vars = themeToCSSVariables(theme);
  const cssVar = (name: string): string => vars[name]?.trim() || '';

  const foreground = cssVar('--color-foreground');
  const foregroundSecondary = cssVar('--color-foreground-secondary');
  const foregroundTertiary = cssVar('--color-foreground-tertiary');
  const background = cssVar('--color-background');
  const backgroundSecondary = cssVar('--color-background-secondary');
  const backgroundTertiary = cssVar('--color-background-tertiary');
  const border = cssVar('--color-border');
  const primary = cssVar('--color-primary');
  // A colour in a spelling `luminance` cannot read is treated like a variable that is not set
  // at all: dark, which is the default theme and the palette every fallback above belongs to.
  const isDark = (luminance(background) ?? 0) < 0.179;

  const chartColors: string[] = [];
  for (let i = 1; i <= CHART_COLOR_COUNT; i++) {
    chartColors.push(cssVar(`--color-chart-${i}`) || FALLBACK_CHART_COLORS[i - 1]!);
  }

  return {
    foreground,
    foregroundSecondary,
    foregroundTertiary,
    background,
    backgroundSecondary,
    backgroundTertiary,
    border,
    primary,
    isDark,
    chartColors
  };
};
