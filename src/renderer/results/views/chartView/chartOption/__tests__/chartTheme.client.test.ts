/**
 * The colour spellings a theme can write its background in, and what each means for the
 * chart's `isDark` verdict — which is what decides the tooltip background and every other
 * contrast-sensitive part of the option.
 *
 * These were integration cases in `tests/clientIntegration/chartView.client.integration.test.ts`, driven by
 * writing CSS variables into a fake `getComputedStyle`. They belong here now for two reasons:
 * `getChartTheme` takes a `ThemeConfig` rather than reading the document, so there is nothing
 * left to fake; and the theme resolver validates a colour through `isValidColor`, which asks
 * the DOM about anything that is not hex/rgb/hsl — so a spelling like `oklch()` only behaves
 * the way it does in the app when a DOM is present, which is true here (happy-dom) and false
 * in the `node` integration runner.
 *
 * Each case is a bug that shipped: the length test that read `#fff` as dark, and the `rgb()`
 * parse that produced NaN and made every triple light, a black one included.
 */
import { getChartTheme } from '@renderer/results/views/chartView/chartOption/chartTheme';
import { DEFAULT_THEME_VALUES } from '@renderer/theme/defaults';
import type { ThemeConfig } from '@shared/theme/types';
import { describe, expect, it } from 'vitest';

const withBackground = (background: string): ThemeConfig => ({
  ...DEFAULT_THEME_VALUES,
  colors: { ...DEFAULT_THEME_VALUES.colors, background }
});

const isDark = (background: string): boolean => getChartTheme(withBackground(background)).isDark;

describe('getChartTheme', () => {
  it('reads three-digit hex as the colour it abbreviates', () => {
    // The length test answered 0 for anything under six characters, so a white chart in
    // shorthand got dark tooltips.
    expect(isDark('#fff')).toBe(false);
    expect(isDark('#111')).toBe(true);
  });

  it('reads an rgb() triple', () => {
    // A parse that gave NaN would fail the comparison and make every triple light, a black
    // background included.
    expect(isDark('rgb(0, 0, 0)')).toBe(true);
    expect(isDark('rgb(255, 255, 255)')).toBe(false);
  });

  it('reads six and eight digit hex, including the near-black linear arm', () => {
    expect(isDark('#050505')).toBe(true);
    expect(isDark('#ffffffcc')).toBe(false);
  });

  it('treats a spelling it cannot read as dark rather than guessing', () => {
    // `oklch()` survives the resolver (the DOM accepts it) and reaches the luminance test,
    // which cannot parse it. Dark is the default palette's own answer, so the chart stays
    // consistent with the rest of it instead of contradicting it.
    expect(isDark('oklch(0.98 0.01 250)')).toBe(true);
  });

  it('falls back to the built-in palette for a theme that names no chart colours', () => {
    const theme = getChartTheme(DEFAULT_THEME_VALUES);
    expect(theme.chartColors).toHaveLength(12);
    expect(theme.chartColors.every((c) => c.length > 0)).toBe(true);
  });
});
