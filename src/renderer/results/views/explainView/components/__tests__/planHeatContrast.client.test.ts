/**
 * The heat levels in every built-in theme: quiet, warm and the top level are true neutrals of the
 * theme's ground and text, with no hue. A red bar under "No warning found" reads as an alarm on a
 * healthy plan, so the error colour is not in the plan view. The test mixes the tokens as CSS
 * `color-mix(in srgb, …)` does, with the shares of `heatMixOf`, on both grounds a plan sits on.
 */
import {
  HEAT_FILL,
  heatMixOf,
  ROLE_TOKENS
} from '@renderer/results/views/explainView/components/planTones';
import { getBuiltInThemes } from '@shared/theme/defaults';
import { describe, expect, it } from 'vitest';

type Rgb = [number, number, number];

const rgbOf = (hex: string): Rgb => {
  const h = hex.replace('#', '').slice(0, 6);
  return [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16)) as Rgb;
};
const mix = (a: Rgb, b: Rgb, p: number): Rgb =>
  [0, 1, 2].map((i) => (a[i] ?? 0) * p + (b[i] ?? 0) * (1 - p)) as Rgb;
const lum = ([r, g, b]: Rgb) => {
  const f = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const ratio = (a: Rgb, b: Rgb) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

describe('the heat levels, in every built-in theme', () => {
  it('builds every level from the ground and the text only: no hue, no error colour', () => {
    for (const fill of [ROLE_TOKENS.cool, ROLE_TOKENS.cool2, ROLE_TOKENS.warm, ROLE_TOKENS.hot]) {
      expect(fill).not.toMatch(/--color-(primary|accent|warning|error|success)/);
    }
    for (const fill of Object.values(HEAT_FILL)) expect(fill).not.toMatch(/--color-error/);
  });

  for (const theme of getBuiltInThemes()) {
    it(`holds its steps and labels in ${theme.id}`, () => {
      const c = theme.colors as unknown as Record<string, string>;
      const fg = rgbOf(c['foreground'] as string);
      const shares = heatMixOf({
        foreground: c['foreground'] as string,
        background: c['background'] as string,
        backgroundSecondary: c['backgroundSecondary'] as string
      });
      for (const groundToken of ['background', 'backgroundSecondary']) {
        const ground = rgbOf(c[groundToken] as string);
        const quiet = mix(fg, ground, shares.quietText / 100);
        const quiet2 = mix(fg, ground, shares.quiet2Text / 100);
        const warm = mix(fg, ground, shares.warmText / 100);
        const hot = mix(fg, ground, shares.hotText / 100);
        const on = `on ${groundToken}`;
        expect(
          Math.min(ratio(quiet, ground), ratio(quiet2, ground)),
          `quiet/ground ${on}`
        ).toBeGreaterThanOrEqual(1.1);
        expect(
          Math.min(ratio(warm, quiet), ratio(warm, quiet2)),
          `warm/quiet ${on}`
        ).toBeGreaterThanOrEqual(1.5);
        expect(ratio(fg, warm), `text/warm ${on}`).toBeGreaterThanOrEqual(4.5);
        expect(ratio(fg, quiet), `text/quiet ${on}`).toBeGreaterThanOrEqual(4.5);
        // The top level: 3:1 from warm and from the ground, and its label, the ground colour,
        // at 4.5:1 on it.
        expect(ratio(hot, warm), `hot/warm ${on}`).toBeGreaterThanOrEqual(3);
        expect(ratio(hot, ground), `hot label/hot ${on}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});
