/**
 * Tests for @renderer/theme/palette
 *
 * colorToRgba uses getComputedStyle → stub it to parse hex directly.
 */

import { colorToHsl, compositeOver, fitToFloors, hslToHex } from '@renderer/theme/colorMath';
import { contrastRatio, isDarkColor } from '@renderer/theme/colors';
import { deriveChartColors, derivePaletteColors, groundHolds } from '@renderer/theme/palette';
import type { ThemeColors } from '@renderer/theme/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Where a colour sits on the perceptual wheel, in degrees, as OKLab reads it.
 *
 * The palette works in HSL, whose hue is an angle through a cylinder fitted to the RGB cube —
 * and that cube is not perceptually even. Asserting on HSL degrees would re-state what the code
 * does; asserting on OKLab degrees asks the question a reader's eye asks.
 */
const toLinear = (channel: number): number =>
  channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

const perceivedHue = (hex: string): number => {
  const r = toLinear(parseInt(hex.slice(1, 3), 16) / 255);
  const g = toLinear(parseInt(hex.slice(3, 5), 16) / 255);
  const b = toLinear(parseInt(hex.slice(5, 7), 16) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const okA = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const okB = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return ((Math.atan2(okB, okA) * 180) / Math.PI + 360) % 360;
};

/** The gaps between neighbours once the hues are sorted, including the wrap from last to first. */
const hueGaps = (hexes: string[]): number[] => {
  const hues = hexes.map(perceivedHue).sort((a, b) => a - b);
  return hues.map((hue, i) =>
    i === 0 ? hue + 360 - (hues[hues.length - 1] as number) : hue - (hues[i - 1] as number)
  );
};

// getComputedStyle stub — parse hex → rgb() so colorToRgba works

function hexToRgbStr(hex: string): string {
  const c = hex.replace('#', '');
  if (c.length === 3) {
    const r = parseInt(c[0]! + c[0]!, 16);
    const g = parseInt(c[1]! + c[1]!, 16);
    const b = parseInt(c[2]! + c[2]!, 16);
    return `rgb(${r}, ${g}, ${b})`;
  }
  if (c.length >= 6) {
    const r = parseInt(c.slice(0, 2), 16);
    const g = parseInt(c.slice(2, 4), 16);
    const b = parseInt(c.slice(4, 6), 16);
    if (c.length === 8) {
      const a = parseInt(c.slice(6, 8), 16) / 255;
      return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
    }
    return `rgb(${r}, ${g}, ${b})`;
  }
  return '';
}

function stubComputedStyle() {
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
    const color = (el as HTMLElement).style?.color ?? '';
    return {
      color: color.startsWith('#') ? hexToRgbStr(color) : color,
      getPropertyValue: () => ''
    } as unknown as CSSStyleDeclaration;
  });
}

stubComputedStyle();

afterEach(() => {
  // Re-stub after vi.restoreAllMocks if any test calls it
  stubComputedStyle();
});

// hslToHex

describe('hslToHex', () => {
  it('converts pure red', () => {
    expect(hslToHex(0, 100, 50)).toBe('#ff0000');
  });

  it('converts pure green', () => {
    expect(hslToHex(120, 100, 50)).toBe('#00ff00');
  });

  it('converts pure blue', () => {
    expect(hslToHex(240, 100, 50)).toBe('#0000ff');
  });

  it('converts white', () => {
    expect(hslToHex(0, 0, 100)).toBe('#ffffff');
  });

  it('converts black', () => {
    expect(hslToHex(0, 0, 0)).toBe('#000000');
  });

  it('handles negative hue (wraps around)', () => {
    expect(hslToHex(-60, 100, 50)).toBe(hslToHex(300, 100, 50));
  });

  it('clamps saturation above 100', () => {
    expect(hslToHex(0, 150, 50)).toBe(hslToHex(0, 100, 50));
  });

  it('clamps lightness above 100', () => {
    expect(hslToHex(0, 50, 150)).toBe(hslToHex(0, 50, 100));
  });
});

// colorToHsl

describe('colorToHsl', () => {
  it('converts red hex to HSL', () => {
    const hsl = colorToHsl('#ff0000');
    expect(hsl).not.toBeNull();
    expect(hsl!.h).toBeCloseTo(0, 0);
    expect(hsl!.s).toBeCloseTo(100, 0);
    expect(hsl!.l).toBeCloseTo(50, 0);
  });

  it('converts black hex', () => {
    const hsl = colorToHsl('#000000');
    expect(hsl).not.toBeNull();
    expect(hsl!.l).toBeCloseTo(0, 0);
  });

  it('converts white hex', () => {
    const hsl = colorToHsl('#ffffff');
    expect(hsl).not.toBeNull();
    expect(hsl!.l).toBeCloseTo(100, 0);
  });

  it('returns null for invalid color', () => {
    expect(colorToHsl('not-a-color')).toBeNull();
  });

  it('handles green channel max', () => {
    const hsl = colorToHsl('#00ff00');
    expect(hsl).not.toBeNull();
    expect(hsl!.h).toBeCloseTo(120, 0);
  });

  it('handles blue channel max', () => {
    const hsl = colorToHsl('#0000ff');
    expect(hsl).not.toBeNull();
    expect(hsl!.h).toBeCloseTo(240, 0);
  });

  it('handles gray (no saturation)', () => {
    const hsl = colorToHsl('#808080');
    expect(hsl).not.toBeNull();
    expect(hsl!.s).toBeCloseTo(0, 0);
  });
});

// deriveChartColors

describe('deriveChartColors', () => {
  const DARK_SURFACES = ['#18181c', '#1f1f25'];
  const LIGHT_SURFACES = ['#fafaf8', '#f1f3ef'];

  it('returns 12 colors for valid brand', () => {
    const colors = deriveChartColors('#2cba7a', true, DARK_SURFACES);
    expect(colors).toHaveLength(12);
  });

  it('all colors are hex strings', () => {
    const colors = deriveChartColors('#3b82f6', false, LIGHT_SURFACES);
    for (const c of colors) {
      expect(c).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('returns empty array for invalid brand', () => {
    expect(deriveChartColors('invalid', true, DARK_SURFACES)).toEqual([]);
  });

  it('produces different colors for dark vs light', () => {
    const dark = deriveChartColors('#2cba7a', true, DARK_SURFACES);
    const light = deriveChartColors('#2cba7a', false, LIGHT_SURFACES);
    const diffs = dark.filter((c, i) => c !== light[i]);
    expect(diffs.length).toBeGreaterThan(0);
  });

  /**
   * The regression this signature exists for. The offset table it replaced applied a yellow's
   * lightness cut to whatever hue the offset happened to land on, which for a green brand was
   * indigo at 2.48:1 against `#18181c` — below 1.4.11's 3:1 floor, in every custom theme.
   *
   * It is asserted at four brand hues because the old table passed for a red brand and failed
   * for the other three, so a single-brand case is what let it stand.
   */
  it.each(['#2cba7a', '#e45858', '#4d86e2', '#c99336'])(
    'clears the 3:1 non-text floor for every series, from brand %s',
    (brand) => {
      for (const surfaces of [DARK_SURFACES, LIGHT_SURFACES]) {
        const series = deriveChartColors(brand, surfaces === DARK_SURFACES, surfaces);
        for (const [i, hex] of series.entries()) {
          for (const surface of surfaces) {
            const ratio = Math.round(contrastRatio(hex, surface) * 100) / 100;
            expect({ i, hex, surface, ratio }).toMatchObject({ ratio: expect.any(Number) });
            expect(ratio).toBeGreaterThanOrEqual(3);
          }
        }
      }
    }
  );

  it('keeps all 12 series distinct', () => {
    const series = deriveChartColors('#2cba7a', true, DARK_SURFACES);
    expect(new Set(series.map((c) => c.toLowerCase())).size).toBe(12);
  });
});

// derivePaletteColors

describe('derivePaletteColors', () => {
  it('derives a full color set from minimal palette', () => {
    const result = derivePaletteColors({
      background: '#18181c',
      foreground: '#e1e4e8',
      brand: '#00D474'
    });

    expect(result.primary).toBe('#00D474');
    expect(result.background).toBe('#18181c');
    expect(result.foreground).toBe('#e1e4e8');
    expect(result.backgroundSecondary).toBeTruthy();
    expect(result.border).toBeTruthy();
    expect(result.error).toBeTruthy();
    expect(result.mongoTypes).toBeTruthy();
    expect(result.chartColors).toBeTruthy();
    expect(result.sections).toBeTruthy();
  });

  /**
   * A semantic colour does not arrive verbatim: every status token is fitted to the 4.5 text floor
   * against the surfaces this function derives (fixed hexes measured 4.11:1 for `error` and 4.20:1
   * for `info` on its own `backgroundSecondary`). So the assertion is about the HUE surviving and
   * the floor being met, which is what the fitting promises.
   */
  const hueOf = (hex: string) => Math.round(colorToHsl(hex)!.h);
  const clearsTextFloor = (color: unknown, result: Partial<ThemeColors>) =>
    Math.min(
      contrastRatio(String(color), String(result.background)),
      contrastRatio(String(color), String(result.backgroundSecondary))
    ) >= 4.5;

  it('uses dark semantics for dark backgrounds, at the text floor', () => {
    const result = derivePaletteColors({ background: '#18181c' });
    expect(hueOf(String(result.error))).toBe(hueOf('#ef4444'));
    expect(clearsTextFloor(result.error, result)).toBe(true);
  });

  it('uses light semantics for light backgrounds, at the text floor', () => {
    const result = derivePaletteColors({ background: '#ffffff', foreground: '#1a1a1a' });
    expect(hueOf(String(result.error))).toBe(hueOf('#dc2626'));
    expect(clearsTextFloor(result.error, result)).toBe(true);
  });

  it('keeps an overridden semantic hue, and lifts it to the text floor', () => {
    const result = derivePaletteColors({ background: '#18181c', error: '#ff0000' });
    expect(hueOf(String(result.error))).toBe(0);
    expect(clearsTextFloor(result.error, result)).toBe(true);
    // #ff0000 is 4.06:1 on #1f1f25, so it cannot come back untouched.
    expect(result.error).not.toBe('#ff0000');
  });

  it('leaves a semantic colour that already clears the floor exactly as given', () => {
    const result = derivePaletteColors({ background: '#18181c', error: '#f59e0b' });
    expect(result.error).toBe('#f59e0b');
  });

  it('derives mongoTypes with all expected keys', () => {
    const result = derivePaletteColors({ background: '#18181c', brand: '#00D474' });
    const types = result.mongoTypes!;
    expect(types.string).toBeTruthy();
    expect(types.number).toBeTruthy();
    expect(types.boolean).toBeTruthy();
    expect(types.objectId).toBeTruthy();
    expect(types.date).toBeTruthy();
    expect(types.null).toBeTruthy();
  });

  it('derives chartColors as array of 12', () => {
    const result = derivePaletteColors({ brand: '#3b82f6' });
    expect(result.chartColors).toHaveLength(12);
  });

  /**
   * The twelve series are spread evenly by PERCEPTION, not by HSL degree.
   *
   * HSL's wheel is an angle through a cylinder fitted to the RGB cube, and that cube is not
   * perceptually even. Twelve steps of 30 HSL degrees from a green brand put three series at
   * perceived 137, 143 and 158 — 21 degrees holding three colours, which is what "four of them
   * read as green" was — while a 52-degree hole sat between 158 and 210. Measured gaps ran from
   * 6 to 52 degrees.
   *
   * This asserts the property rather than the twelve hex values, because the hexes also move
   * with `fitLightness` and a colour list in a test tells nobody why it is that list.
   */
  it('spreads the twelve series evenly around the perceptual wheel', () => {
    // Four brands, because the old table's failure depended on where the brand sat: it was
    // written for a red one and crowded the greens for everything else.
    for (const brand of ['#2cba7a', '#e5484d', '#3b82f6', '#a7671a']) {
      const series = deriveChartColors(brand, true, ['#18181c', '#1e1e23']);
      expect(series).toHaveLength(12);

      const gaps = hueGaps(series);

      // Twelve even steps would be 30 apart. The band is generous because a perceived hue is
      // reached by scanning integer HSL hues, so a step lands a degree or two off its target and
      // the error accumulates across neighbours. What it rules out is the old shape: a 6-degree
      // gap next to a 52-degree one.
      expect({ brand, min: Math.min(...gaps), max: Math.max(...gaps) }).toMatchObject({
        min: expect.any(Number)
      });
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(20);
      expect(Math.max(...gaps)).toBeLessThanOrEqual(42);
    }
  });

  /**
   * The same property for the BSON type colours.
   *
   * 22 type names share fourteen hues: three groups take one colour on purpose. Spaced by HSL
   * degree those hues bunch, and WHICH of them bunch depends on the brand: from the product's own
   * green, `binary`, `array`, `code`, `string` and `dbRef` sat inside 36 perceived degrees while a
   * 123-degree stretch of the wheel held nothing; a red brand crowded a different five. A type
   * label is small text in a dense table, so two types that read alike is the whole failure.
   *
   * The count is asserted rather than the step, because the count is what a shared slot changes: a
   * group added or removed moves it, and the gap band below then says whether the wheel absorbed
   * it.
   */
  it('spreads the BSON type hues evenly around the perceptual wheel', () => {
    for (const brand of ['#2cba7a', '#e5484d', '#3b82f6', '#a7671a']) {
      const types = derivePaletteColors({
        brand,
        background: '#18181c',
        foreground: '#e1e4e8'
      }).mongoTypes as Record<string, string>;

      // The near-grey the four absence types share carries almost no hue, so its angle is noise
      // and it does not belong in a spacing measurement.
      const chromatic = [...new Set(Object.values(types))].filter((hex) => {
        const r = parseInt(hex.slice(1, 3), 16) / 255;
        const g = parseInt(hex.slice(3, 5), 16) / 255;
        const b = parseInt(hex.slice(5, 7), 16) / 255;
        return Math.max(r, g, b) - Math.min(r, g, b) > 0.12;
      });

      expect({ brand, count: chromatic.length }).toMatchObject({ count: 14 });

      // Fourteen even steps would be 25.7 apart. The band is generous for the same reason the
      // chart one is: a perceived hue is reached by scanning integer HSL hues.
      const gaps = hueGaps(chromatic);
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(17);
      expect(Math.max(...gaps)).toBeLessThanOrEqual(37);
    }
  });

  /**
   * `fitLightness` exists to give every series the SAME contrast, on a light theme too.
   *
   * A walk of lightness up from 15 is right on a dark ground: 15 is nearly black and fails, so the
   * walk stops at the first lightness that reads. On a white ground 15 clears 4.5:1 on the first
   * try, so every colour would return lightness 15: all 12 series measured from 11.8:1 to 18.0:1
   * against a 4.5 target, while the same call on a dark ground held every series inside 6.9 to 7.0.
   *
   * Near-black mud clears a contrast FLOOR and stays distinct, so a floor is the wrong test for a
   * function whose promise is equality. This one bounds the contrast from above as well.
   */
  it('fits every chart series to nearly the same contrast, on a light ground as on a dark one', () => {
    const ratios = (dark: boolean, surfaces: string[]) =>
      deriveChartColors('#2cba7a', dark, surfaces).map((hex) =>
        contrastRatio(hex, surfaces[0] as string)
      );

    for (const [ground, dark, surfaces] of [
      ['light', false, ['#ffffff', '#f5f5f7']],
      ['dark', true, ['#18181c', '#1e1e23']]
    ] as const) {
      const measured = ratios(dark, [...surfaces]);
      const lowest = Math.min(...measured);
      const highest = Math.max(...measured);

      expect({ ground, lowest, highest }).toMatchObject({ lowest: expect.any(Number) });
      // Above the floor the derivation targets: 4.5 on light, 6 on dark.
      expect(lowest).toBeGreaterThanOrEqual(dark ? 6 : 4.5);
      // And no series more than a ratio point above the least visible one. The old light-ground
      // spread was 6.2 points, which is what "equally visible" cannot mean.
      expect(highest - lowest).toBeLessThan(1);
    }
  });

  it('derives section colors for resultViewer and indexes', () => {
    const result = derivePaletteColors({
      background: '#18181c',
      foreground: '#e1e4e8',
      brand: '#00D474'
    });
    expect(result.sections?.resultViewer).toBeTruthy();
    expect(result.sections?.indexes).toBeTruthy();
  });

  it('uses defaults when palette is empty', () => {
    const result = derivePaletteColors({});
    expect(result.primary).toBeTruthy();
    expect(result.background).toBeTruthy();
    expect(result.foreground).toBeTruthy();
  });

  /**
   * A brand too dark to read as text is lifted to the floor first, so by the time `actionText`
   * is computed the fill is light and the label is black. Asserting white here would be
   * asserting that the button keeps a background nothing on it could be read against.
   */
  it('lifts a brand too dark to read, and labels the lifted fill', () => {
    const result = derivePaletteColors({ brand: '#1a1a2e' });
    expect(colorToHsl(String(result.primary))!.l).toBeGreaterThan(colorToHsl('#1a1a2e')!.l);
    expect(clearsTextFloor(result.primary, result)).toBe(true);
    expect(result.actionText).toBe('#000000');
    expect(contrastRatio(String(result.actionText), String(result.action))).toBeGreaterThanOrEqual(
      4.5
    );
  });

  it('computes actionText as contrast color for light brand', () => {
    const result = derivePaletteColors({ brand: '#f0f0f0' });
    expect(result.actionText).toBe('#000000');
  });

  it('derives selection as brand with alpha', () => {
    const result = derivePaletteColors({ brand: '#00D474' });
    expect(result.selection).toMatch(/^#/);
  });
});

// Generation styles — the recipes in theme/styles.ts, through derivePaletteColors

describe('generation styles', () => {
  const SEED = { brand: '#2cba7a', background: '#18181c', foreground: '#e1e4e8' };
  const sat = (hex: unknown): number => colorToHsl(hex as string)?.s ?? -1;

  it('an absent style IS balanced, byte for byte', () => {
    // Every palette saved before styles existed has no `style` field, and it must derive the
    // same theme as one that names `balanced`.
    expect(derivePaletteColors(SEED)).toEqual(derivePaletteColors({ ...SEED, style: 'balanced' }));
  });

  it('the new palette fields, absent, are their defaults', () => {
    // A palette written before harmony, temperature and high contrast existed reads as auto,
    // brand and standard, so it derives exactly what it did the day those fields arrived.
    expect(derivePaletteColors(SEED)).toEqual(
      derivePaletteColors({ ...SEED, harmony: 'auto', temperature: 'brand' })
    );
  });

  it('an unknown style falls back to balanced rather than throwing', () => {
    const withGarbage = { ...SEED, style: 'neon' as never };
    expect(derivePaletteColors(withGarbage)).toEqual(derivePaletteColors(SEED));
  });

  it('vibrant lands the accent groups in their saturation windows', () => {
    const derived = derivePaletteColors({ ...SEED, style: 'vibrant' });
    // `fitLightness` moves lightness only, so the produced saturation IS the window's clamp.
    const string = sat(derived.mongoTypes?.string);
    expect(string).toBeGreaterThanOrEqual(59);
    expect(string).toBeLessThanOrEqual(77);
    for (const series of derived.chartColors ?? []) {
      expect(sat(series)).toBeGreaterThanOrEqual(63);
      expect(sat(series)).toBeLessThanOrEqual(81);
    }
  });

  it('soft mutes the syntax more than the charts', () => {
    const derived = derivePaletteColors({ ...SEED, style: 'soft' });
    const mongo = sat(derived.mongoTypes?.string);
    expect(mongo).toBeGreaterThanOrEqual(27);
    expect(mongo).toBeLessThanOrEqual(41);
    // Twelve categories need more separation than four token roles, so charts keep a register.
    const chart = sat(derived.chartColors?.[0]);
    expect(chart).toBeGreaterThan(mongo);
  });

  it('tonal tints the surfaces harder than balanced does', () => {
    const balanced = derivePaletteColors(SEED);
    const tonal = derivePaletteColors({ ...SEED, style: 'tonal' });
    // A stronger brand tint shows up as more saturation in the surface it colours.
    expect(sat(tonal.backgroundSecondary)).toBeGreaterThan(sat(balanced.backgroundSecondary));
    // And its companion colour is a TURN off the brand, not a dimmed copy of it.
    const brandHue = perceivedHue(tonal.primary as string);
    const altHue = perceivedHue(tonal.secondary as string);
    const distance = Math.abs(((altHue - brandHue + 540) % 360) - 180);
    expect(180 - distance).toBeGreaterThan(12);
  });

  it('mono greys every derived accent and keeps the brand and semantics coloured', () => {
    const derived = derivePaletteColors({ ...SEED, style: 'mono' });
    for (const [type, value] of Object.entries(derived.mongoTypes ?? {})) {
      expect({ type, sat: sat(value) }).toMatchObject({ sat: expect.any(Number) });
      expect(sat(value)).toBeLessThanOrEqual(1);
    }
    for (const series of derived.chartColors ?? []) {
      expect(sat(series)).toBeLessThanOrEqual(1);
    }
    // Colour survives only where it acts or warns.
    expect(sat(derived.primary)).toBeGreaterThan(30);
    expect(sat(derived.error)).toBeGreaterThan(30);
    // Selection washes from the foreground, not the brand.
    expect((derived.selection as string).toLowerCase().startsWith('#e1e4e8')).toBe(true);
  });

  it('mono charts are a ladder: twelve distinct greys, every rung above the floor', () => {
    for (const seed of [
      { ...SEED, style: 'mono' as const },
      {
        brand: '#a7671a',
        background: '#fafaf8',
        foreground: '#1c2421',
        style: 'mono' as const
      }
    ]) {
      const derived = derivePaletteColors(seed);
      const series = (derived.chartColors ?? []) as string[];
      expect(new Set(series.map((c) => c.toLowerCase())).size).toBe(12);
      for (const hex of series) {
        expect(contrastRatio(hex, seed.background)).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(hex, derived.backgroundSecondary as string)).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('mono ladder rungs stay distinct on a mid-grey background', () => {
    // The floor-clearing band on `#5d5d5d` is about 25 BYTES wide; an HSL-spaced ladder rounded
    // two rungs onto one grey there. The rungs are spaced in bytes now.
    const derived = derivePaletteColors({
      brand: '#2cba7a',
      background: '#5d5d5d',
      foreground: '#f2f2f2',
      style: 'mono'
    });
    const series = (derived.chartColors ?? []) as string[];
    expect(new Set(series.map((c) => c.toLowerCase())).size).toBe(12);
    for (const hex of series) {
      expect(contrastRatio(hex, '#5d5d5d')).toBeGreaterThanOrEqual(3);
    }
  });

  it('deriveChartColors takes the style directly, defaulting to balanced', () => {
    const surfaces = ['#18181c', '#1f1f24'];
    expect(deriveChartColors('#2cba7a', true, surfaces)).toEqual(
      deriveChartColors('#2cba7a', true, surfaces, 'balanced')
    );
    const mono = deriveChartColors('#2cba7a', true, surfaces, 'mono');
    expect(mono.every((hex) => sat(hex) <= 1)).toBe(true);
  });
});

// The New theme form's options — harmony, temperature, high contrast

describe('palette options', () => {
  const SEED = { brand: '#2cba7a', background: '#18181c', foreground: '#e1e4e8' };
  const gap = (a: string, b: string) =>
    Math.abs(((perceivedHue(a) - perceivedHue(b) + 540) % 360) - 180);

  it.each([
    ['analogous', 30],
    ['complementary', 180],
    ['triadic', 120]
  ] as const)('%s turns the accent %i perceptual degrees off the brand', (harmony, degrees) => {
    const derived = derivePaletteColors({ ...SEED, harmony });
    // 8 degrees of slack: the turn is solved on a 360-entry table and then fitted for lightness.
    expect(gap(derived.accent as string, derived.primary as string)).toBeGreaterThan(degrees - 8);
    expect(gap(derived.accent as string, derived.primary as string)).toBeLessThan(degrees + 8);
  });

  /*
   * `secondary` is the primary button's hover. A complementary `secondary` would flip the button
   * to the other side of the wheel under the pointer, so the harmony stops at `accent`.
   */
  it('turns the accent only, never the button hover', () => {
    const auto = derivePaletteColors(SEED);
    const turned = derivePaletteColors({ ...SEED, harmony: 'complementary' });
    expect(turned.secondary).toBe(auto.secondary);
    expect(turned.accent).not.toBe(auto.accent);
    expect(auto.accent).toBe(auto.secondary);
  });

  it('lets a hand-picked accent beat the harmony, lifted to the floor', () => {
    const derived = derivePaletteColors({ ...SEED, harmony: 'triadic', accent: '#ff66cc' });
    expect(derived.accent).toBe('#ff66cc');
    const dim = derivePaletteColors({ ...SEED, accent: '#402030' });
    expect(contrastRatio(dim.accent as string, SEED.background)).toBeGreaterThanOrEqual(4.5);
  });

  it('a temperature other than brand takes the brand tint off the surfaces', () => {
    const grey = { ...SEED, background: '#1a1a1a' };
    const tinted = derivePaletteColors(grey);
    const neutral = derivePaletteColors({ ...grey, temperature: 'neutral' });
    const sat = (hex: unknown) => colorToHsl(hex as string)?.s ?? -1;
    expect(sat(tinted.backgroundSecondary)).toBeGreaterThan(0);
    expect(sat(neutral.backgroundSecondary)).toBe(0);
    expect(sat(neutral.border)).toBe(0);
  });

  it('high contrast holds every text tier to 7:1 on the two main surfaces', () => {
    const derived = derivePaletteColors({ ...SEED, highContrast: true });
    for (const token of ['foreground', 'foregroundSecondary', 'foregroundTertiary'] as const) {
      for (const surface of ['background', 'backgroundSecondary'] as const) {
        expect(
          contrastRatio(derived[token] as string, derived[surface] as string)
        ).toBeGreaterThanOrEqual(7);
      }
    }
  });

  /*
   * The series are not byte-equal: they turn off the brand, and high contrast lifts the brand,
   * which moves its hue by a rounding step. Their TARGET is what high contrast leaves alone.
   */
  it('high contrast keeps the style: the same surfaces, and charts at the same contrast', () => {
    const standard = derivePaletteColors({ ...SEED, style: 'vibrant' });
    const high = derivePaletteColors({ ...SEED, style: 'vibrant', highContrast: true });
    expect(high.backgroundSecondary).toBe(standard.backgroundSecondary);
    const ratios = (colors: typeof standard) =>
      (colors.chartColors ?? []).map((hex) => contrastRatio(hex, SEED.background));
    for (const [i, ratio] of ratios(high).entries()) {
      expect(Math.abs(ratio - (ratios(standard)[i] as number))).toBeLessThan(0.3);
    }
  });

  it('lifts a hand-picked text colour to the floor on all three surfaces', () => {
    const derived = derivePaletteColors({ ...SEED, foreground: '#303036' });
    for (const surface of ['background', 'backgroundSecondary', 'backgroundTertiary'] as const) {
      expect(
        contrastRatio(derived.foreground as string, derived[surface] as string)
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  /*
   * The 2026-09-23 codex review: a `#777777` background left the text at 3.59:1 and a BSON type
   * at 2.82:1. Two fits chained on one colour walked opposite ways near the light/dark line, and
   * no text colour can reach 4.5 on a mid grey and its two surfaces anyway. The ground moves.
   */
  it.each(['#6a6a6a', '#777777', '#858585', '#909090'])(
    'moves a %s background until text and syntax read on it',
    (background) => {
      const derived = derivePaletteColors({ ...SEED, background });
      expect(derived.background).not.toBe(background);
      const surfaces = [derived.background, derived.backgroundSecondary] as string[];
      const tokens = [
        derived.foreground,
        derived.foregroundSecondary,
        derived.foregroundTertiary,
        ...Object.values(derived.mongoTypes ?? {})
      ] as string[];
      for (const token of tokens) {
        for (const surface of surfaces) {
          expect(contrastRatio(token, surface)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  );

  /*
   * The second codex review: `#777777` fitted to light `#9f9f9f` in standard mode and to dark
   * `#353535` under high contrast, because the search took the nearest lightness on either side.
   * The Base control then said Light over a dark theme.
   */
  it('keeps a moved ground on its own side of the light/dark line', () => {
    const ramp = Array.from({ length: 16 }, (_, i) => {
      const byte = (8 + i * 16).toString(16).padStart(2, '0');
      return `#${byte}${byte}${byte}`;
    });
    for (const background of ramp) {
      for (const style of ['balanced', 'soft', 'mono'] as const) {
        for (const highContrast of [undefined, true] as const) {
          const fitted = derivePaletteColors({ ...SEED, background, style, highContrast })
            .background as string;
          expect({ background, style, highContrast, dark: isDarkColor(fitted) }).toEqual({
            background,
            style,
            highContrast,
            dark: isDarkColor(background)
          });
        }
      }
    }
    // Dozens of fits of failing grounds; slow under the parallel suite.
  }, 20_000);

  /*
   * It moves only a ground that fails, and as little as it can. A room test alone moved a Soft
   * `#555555` to `#515151` although every floor already held. What moves it now is a real
   * collapse: Soft's string and number JSON colours sit 3 bytes apart there.
   */
  it('moves a failing ground by the smallest step that holds', () => {
    const ramp = Array.from({ length: 16 }, (_, i) => {
      const byte = (8 + i * 16).toString(16).padStart(2, '0');
      return `#${byte}${byte}${byte}`;
    });
    for (const style of ['balanced', 'soft', 'mono'] as const) {
      const palette = { ...SEED, style };
      for (const background of ramp) {
        const fitted = derivePaletteColors({ ...palette, background }).background as string;
        if (fitted === background) continue;
        expect(groundHolds(palette, background)).toBe(false);
        expect(groundHolds(palette, fitted)).toBe(true);
        /*
         * No ground much nearer holds. An exhaustive half-point scan finds the nearest one that
         * does, and the fit lands within its own 2-point scan step of it. Holding can flicker by
         * a single byte near the edge (Mono on `#686868` holds at `#5c5c5c` and fails either side
         * of it), so "the exact nearest" is not the claim; "nothing a step nearer" is.
         */
        const from = colorToHsl(background)?.l ?? 0;
        const to = colorToHsl(fitted)?.l ?? 0;
        const direction = Math.sign(to - from);
        let nearest = from;
        while (!groundHolds(palette, hslToHex(0, 0, nearest))) nearest += direction * 0.5;
        expect({
          background,
          fitted,
          extra: Math.abs(to - from) - Math.abs(nearest - from)
        }).toEqual({
          background,
          fitted,
          extra: expect.any(Number)
        });
        expect(Math.abs(to - from) - Math.abs(nearest - from)).toBeLessThanOrEqual(2.5);
      }
    }
    // Dozens of fits of failing grounds; slow under the parallel suite.
  }, 20_000);

  it('leaves Soft on #555555 within a byte of where it was', () => {
    const fitted = derivePaletteColors({ ...SEED, style: 'soft', background: '#555555' })
      .background as string;
    expect(['#555555', '#545454']).toContain(fitted);
  });

  it('leaves a background with room exactly as given', () => {
    for (const background of ['#18181c', '#fafaf8', '#000000', '#2e3440']) {
      expect(derivePaletteColors({ ...SEED, background }).background).toBe(background);
    }
  });

  /*
   * Mono tells its tokens apart by contrast alone. On a tight ground the fixed ladder asked for
   * rungs out of reach, so the four JSON tokens all came back `#080808`, and so did `regexp` and
   * `object`. The rungs now spread over the contrast the ground has.
   */
  it('keeps every Mono rung its own grey on a fitted mid-grey ground', () => {
    for (const highContrast of [undefined, true] as const) {
      const derived = derivePaletteColors({
        ...SEED,
        style: 'mono',
        background: '#777777',
        highContrast
      });
      const viewer = derived.sections?.resultViewer as Record<string, string>;
      const json = ['jsonKeyColor', 'jsonStringColor', 'jsonNumberColor', 'jsonBooleanColor'].map(
        (key) => viewer[key]
      );
      const types = derived.mongoTypes as Record<string, string>;
      const rungs = [types['string'], types['dbRef'], types['regexp'], types['object']];
      expect(new Set(json).size).toBe(4);
      expect(new Set(rungs).size).toBe(4);
    }
  });

  /*
   * A near-black `#080000` counted as grey in the seed but still tinted the derived surfaces
   * toward red (`#282424`), because the palette's own tint did not ask whether the brand is grey.
   */
  it('never tints the surfaces toward a grey brand, near-black included', () => {
    for (const brand of ['#080000', '#808080', '#fffcff']) {
      const derived = derivePaletteColors({ ...SEED, brand, background: '#191919' });
      for (const token of ['backgroundSecondary', 'backgroundTertiary', 'border'] as const) {
        expect({ brand, token, s: colorToHsl(derived[token] as string)?.s }).toEqual({
          brand,
          token,
          s: 0
        });
      }
    }
  });

  it('falls back to the defaults for colours that do not parse', () => {
    const derived = derivePaletteColors({ brand: 'garbage', background: 'nope', foreground: 'x' });
    expect(derived.primary).toBe('#2cba7a');
    expect(derived.background).toBe('#18181c');
    expect(Object.keys(derived.mongoTypes ?? {}).length).toBeGreaterThanOrEqual(22);
    expect(derived.chartColors).toHaveLength(12);
  });

  /*
   * The unique badge's fill is the brand at 15% alpha, so its literal hex is never on screen. The
   * text is fitted against the real, composited fill; fitted against the page it measured 4.35:1.
   */
  it('fits the unique badge text against its composited fill', () => {
    for (const highContrast of [false, true]) {
      const derived = derivePaletteColors({ ...SEED, highContrast: highContrast || undefined });
      const indexes = derived.sections?.indexes as Record<string, string>;
      const fill = compositeOver(derived.primary as string, 0.15, derived.background as string);
      expect(contrastRatio(indexes['uniqueBadgeText'] as string, fill)).toBeGreaterThanOrEqual(
        highContrast ? 7 : 5.5
      );
    }
  });

  /*
   * The third codex review: Vibrant on a hand-picked `#c9731d` left the unique badge's text at
   * 4.40:1 on its composited fill, because the fit could not reach its target there and nothing
   * checked the result. Plain black or white is the fallback, and `groundHolds` holds the badges
   * to the text floor, so the ground moves if even that falls short.
   */
  it('keeps every index badge readable on a tight hand-picked ground', () => {
    for (const style of ['vibrant', 'balanced', 'mono'] as const) {
      for (const highContrast of [undefined, true] as const) {
        const derived = derivePaletteColors({
          ...SEED,
          style,
          background: '#c9731d',
          highContrast
        });
        const indexes = derived.sections?.indexes as Record<string, string>;
        const floor = highContrast ? 7 : 4.5;
        const pairs: Array<[string, string]> = [
          [
            indexes['uniqueBadgeText'] as string,
            compositeOver(derived.primary as string, 0.15, derived.background as string)
          ],
          ...['sparse', 'background', 'partial', 'size'].map(
            (kind) =>
              [
                indexes[`${kind}BadgeText`] as string,
                indexes[`${kind}BadgeBackground`] as string
              ] as [string, string]
          )
        ];
        for (const [text, fill] of pairs) {
          expect({
            style,
            highContrast,
            text,
            fill,
            ratio: contrastRatio(text, fill)
          }).toMatchObject({ ratio: expect.any(Number) });
          expect(contrastRatio(text, fill)).toBeGreaterThanOrEqual(floor);
        }
      }
    }
  });

  it('keeps the disabled colour dimmer than the tertiary text', () => {
    // Disabled text has to look disabled, so it keeps the raw neutral.
    const derived = derivePaletteColors(SEED);
    const on = (token: 'disabled' | 'foregroundTertiary') =>
      contrastRatio(derived[token] as string, SEED.background);
    expect(on('disabled')).toBeLessThan(on('foregroundTertiary'));
  });
});

// fitToFloors — one walk against every floor

describe('fitToFloors', () => {
  it('returns a colour that already clears every floor untouched', () => {
    expect(fitToFloors('#ffffff', [['#18181c', 4.5]], '#18181c')).toBe('#ffffff');
  });

  it('walks away from the ground until EVERY floor clears, not just the first', () => {
    const floors = [
      ['#18181c', 4.5],
      ['#303038', 7]
    ] as const;
    const fitted = fitToFloors('#404048', floors, '#18181c');
    expect(contrastRatio(fitted, '#18181c')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(fitted, '#303038')).toBeGreaterThanOrEqual(7);
  });

  /*
   * No lightness reaches 7:1 on a mid grey. The best candidate is the one with the highest
   * worst-case share of its target, and it is still better than where the colour started.
   */
  it('returns the best it passed when nothing clears', () => {
    const start = '#7a7a7a';
    const fitted = fitToFloors(start, [['#777777', 7]], '#777777');
    expect(contrastRatio(fitted, '#777777')).toBeGreaterThan(contrastRatio(start, '#777777'));
  });
});
