/**
 * Seed to theme. The form collects a seed and the controller calls `buildThemeFromSeed`: one build
 * site, one suite.
 *
 * What this file does NOT own: the colour derivation itself. `palette.client.test.ts` and
 * `themeContrast.client.test.ts` hold `derivePaletteColors` to its contrast floors for every style.
 */
import { colorToHsl } from '@renderer/theme/colorMath';
import { contrastRatio, relativeLuminance } from '@renderer/theme/colors';
import {
  BASE_LUMINANCE,
  BRAND_SWATCHES,
  buildThemeFromSeed,
  deriveMonacoRules,
  deriveSeedTheme,
  nearestBase,
  resolveSeedSurface,
  surpriseSeed,
  type ThemeSeed
} from '@renderer/theme/generate';
import { derivePaletteColors } from '@renderer/theme/palette';
import type { ThemeBase, ThemeConfig } from '@renderer/theme/types';
import { describe, expect, it } from 'vitest';

const SEED: ThemeSeed = {
  brand: '#2cba7a',
  base: 'dark',
  style: 'balanced',
  harmony: 'auto',
  temperature: 'brand',
  highContrast: false,
  background: '',
  foreground: '',
  accent: ''
};

/** What a generated theme inherits: the type, and nothing else. */
const INHERIT: Pick<ThemeConfig, 'fonts' | 'monaco'> = {
  fonts: {
    family: 'Fira Code',
    sizes: { xs: '11px', sm: '12px', base: '13px', lg: '14px', xl: '16px' }
  },
  monaco: {
    source: 'custom',
    custom: { base: 'vs-dark', font: { family: 'Consolas', size: 13 } }
  }
};

/** One brand per quadrant of the wheel, because a rule that holds for one hue proves little. */
const QUADRANT_BRANDS = ['#2cba7a', '#e45858', '#4d86e2', '#f5c518'];
const BASES: ThemeBase[] = ['light', 'dim', 'dark', 'black'];

/** Circular distance between two hues, in degrees. */
const hueGap = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

describe('resolveSeedSurface', () => {
  it.each(BASES)('puts the %s background at its luminance, whatever the brand hue', (base) => {
    for (const brand of QUADRANT_BRANDS) {
      const { background } = resolveSeedSurface({ ...SEED, brand, base });
      /*
       * Within one byte of the target. The solve is exact and the hex is not: on Black one step of
       * a near-black channel moves the luminance by about 15%, so the dark tolerance is relative
       * and the light one absolute.
       */
      const target = BASE_LUMINANCE[base];
      expect(Math.abs(relativeLuminance(background) - target)).toBeLessThan(
        Math.max(0.01, target * 0.2)
      );
    }
  });

  it('solves the auto text to its contrast target, on every base', () => {
    for (const base of BASES) {
      const { background, foreground } = resolveSeedSurface({ ...SEED, base });
      const target = base === 'light' ? 13.5 : 12;
      // Dim cannot reach 12 behind anything but near-white, so it gets the best there is.
      expect(contrastRatio(foreground, background)).toBeGreaterThanOrEqual(
        base === 'dim' ? 11 : target
      );
    }
  });

  it('raises the auto text under high contrast', () => {
    const standard = resolveSeedSurface(SEED);
    const high = resolveSeedSurface({ ...SEED, highContrast: true });
    expect(contrastRatio(high.foreground, high.background)).toBeGreaterThan(
      contrastRatio(standard.foreground, standard.background)
    );
  });

  it('keeps the brand hue on a brand-tinted surface, and takes its own on warm and cool', () => {
    const hue = (color: string) => colorToHsl(color)?.h ?? Number.NaN;
    // Light, where the saturation is high enough for the hue to survive the hex rounding.
    const brand = resolveSeedSurface({ ...SEED, base: 'light', style: 'tonal' });
    expect(hueGap(hue(brand.background), hue(SEED.brand))).toBeLessThan(15);
    const warm = resolveSeedSurface({ ...SEED, base: 'light', temperature: 'warm' });
    expect(hueGap(hue(warm.background), 35)).toBeLessThan(15);
    const cool = resolveSeedSurface({ ...SEED, base: 'light', temperature: 'cool' });
    expect(hueGap(hue(cool.background), 220)).toBeLessThan(15);
  });

  it('gives a neutral surface no saturation, and a mono style none either', () => {
    for (const seed of [
      { ...SEED, temperature: 'neutral' as const },
      { ...SEED, style: 'mono' as const }
    ]) {
      const { background } = resolveSeedSurface(seed);
      expect(colorToHsl(background)?.s).toBe(0);
    }
  });

  it('keeps a warm lean under mono, because the user asked for it', () => {
    const { background } = resolveSeedSurface({
      ...SEED,
      style: 'mono',
      temperature: 'warm',
      base: 'light'
    });
    expect(colorToHsl(background)?.s).toBeGreaterThan(20);
  });

  it('keeps a hand-picked surface exactly as picked, and solves auto text against it', () => {
    const picked = resolveSeedSurface({ ...SEED, background: '#fdf6e3' });
    expect(picked.background).toBe('#fdf6e3');
    // A light background picked under a dark base still gets DARK text.
    expect(contrastRatio(picked.foreground, picked.background)).toBeGreaterThanOrEqual(13.5);
    expect(colorToHsl(picked.foreground)?.l).toBeLessThan(30);
  });
});

describe('nearestBase', () => {
  it('names the base each base solves to', () => {
    for (const base of BASES) {
      expect(nearestBase(resolveSeedSurface({ ...SEED, base }).background)).toBe(base);
    }
  });

  /*
   * Light is whatever the palette calls light. A plain nearest-luminance match would call
   * luminance 0.3 Dim (it is nearer 0.03 than 0.94 on a log scale) while `derivePaletteColors`
   * paints it as a light theme, and the Base group would then describe a theme it is not.
   */
  it('calls a mid grey that the palette paints light Light', () => {
    const midGrey = '#959595';
    expect(relativeLuminance(midGrey)).toBeGreaterThan(0.25);
    expect(nearestBase(midGrey)).toBe('light');
  });

  /*
   * The form reads the base off the FITTED ground: a mid grey that the palette paints light moves
   * darker, to the side of the line the theme will really be on.
   */
  it('names the base of a moved mid grey after where it moved', () => {
    const moved = resolveSeedSurface({ ...SEED, background: '#7a7a7a' }).background;
    expect(moved).not.toBe('#7a7a7a');
    expect(nearestBase(moved)).toBe(relativeLuminance(moved) < 0.179 ? 'dim' : 'light');
  });

  it('matches the dark bases in log luminance', () => {
    expect(nearestBase('#000000')).toBe('black');
    expect(nearestBase('#18181c')).toBe('dark');
    expect(nearestBase('#2e3440')).toBe('dim');
  });
});

describe('deriveSeedTheme', () => {
  it('leaves every default out of the palette, so it reads like one written before them', () => {
    const { palette } = deriveSeedTheme(SEED);
    expect(Object.keys(palette).sort()).toEqual(['background', 'brand', 'foreground', 'style']);
  });

  it('writes each non-default choice', () => {
    const { palette } = deriveSeedTheme({
      ...SEED,
      harmony: 'triadic',
      temperature: 'cool',
      highContrast: true,
      accent: '#ff00aa'
    });
    expect(palette).toMatchObject({
      harmony: 'triadic',
      temperature: 'cool',
      highContrast: true,
      accent: '#ff00aa'
    });
  });

  /*
   * Surfaces → Custom colour opens the picker on the colour Auto was showing. That must change
   * NOTHING until the user edits it. A temperature dropped for a custom background would switch the
   * brand tints back on: a Neutral theme's `#262626` surfaces would go reddish.
   */
  it('keeps the temperature under a hand-picked background, so Custom colour changes nothing', () => {
    const auto = deriveSeedTheme({ ...SEED, temperature: 'neutral' });
    const custom = deriveSeedTheme({
      ...SEED,
      temperature: 'neutral',
      background: auto.palette.background
    });
    expect(custom.palette.temperature).toBe('neutral');
    for (const token of ['backgroundSecondary', 'backgroundTertiary', 'border', 'hover'] as const) {
      expect(custom.colors[token]).toBe(auto.colors[token]);
    }
  });

  /*
   * A grey has no hue. HSL calls every exact grey hue 0, and taking that as the brand's hue gave a
   * `#808080` brand red surfaces (`#1c1717`) and reddish text.
   */
  it('gives a grey brand neutral surfaces and neutral text', () => {
    for (const brand of ['#808080', '#1a1a1a', '#e0e0e0']) {
      for (const base of BASES) {
        const { background, foreground } = resolveSeedSurface({ ...SEED, brand, base });
        expect({ brand, base, s: colorToHsl(background)?.s }).toEqual({ brand, base, s: 0 });
        expect(colorToHsl(foreground)?.s).toBe(0);
      }
    }
  });

  /*
   * A mid grey cannot carry text: `#777777` gives white 4.49:1 and black 4.68:1 against itself.
   * The ground is moved to the nearest lightness that can, the palette stores the MOVED value,
   * and Regenerate from that palette gives the same theme back.
   */
  it('moves a mid-grey background, stores where it went, and regenerates identically', () => {
    const { palette, colors } = deriveSeedTheme({ ...SEED, background: '#777777' });
    expect(palette.background).not.toBe('#777777');
    expect(palette.background).toBe(colors.background);
    expect(derivePaletteColors(palette)).toEqual(colors);
    for (const token of ['foreground', 'foregroundSecondary', 'foregroundTertiary'] as const) {
      expect(contrastRatio(colors[token] as string, colors.background as string)).toBeGreaterThan(
        4.5
      );
    }
  });

  it('leaves every automatic background exactly where the base put it', () => {
    for (const brand of QUADRANT_BRANDS) {
      for (const base of BASES) {
        for (const highContrast of [false, true]) {
          const seed = { ...SEED, brand, base, highContrast };
          expect(deriveSeedTheme(seed).palette.background).toBe(
            resolveSeedSurface({ ...seed, background: '' }).background
          );
        }
      }
    }
  });

  /*
   * The palette stores the FITTED text colour. The raw one would be lifted again by every
   * Regenerate, and the neutral is mixed from the text colour, so the second derive would not
   * give the theme the user saw.
   */
  it('stores a lifted text colour, so Regenerate gives the same theme back', () => {
    const { palette, colors } = deriveSeedTheme({ ...SEED, foreground: '#333333' });
    expect(palette.foreground).not.toBe('#333333');
    expect(palette.foreground).toBe(colors.foreground);
    expect(derivePaletteColors(palette)).toEqual(colors);
  });
});

describe('deriveMonacoRules', () => {
  it('writes the fifteen tokens the built-ins write, hash-less', () => {
    const rules = deriveMonacoRules(deriveSeedTheme(SEED).colors);
    expect(rules.map((rule) => rule.token).sort()).toEqual(
      [
        'class',
        'comment',
        'constant',
        'function',
        'keyword',
        'keyword.json',
        'number',
        'number.json',
        'operator',
        'regexp',
        'string',
        'string.key.json',
        'string.value.json',
        'type',
        'variable'
      ].sort()
    );
    for (const rule of rules) expect(rule.foreground).toMatch(/^[0-9a-f]{6}$/i);
  });

  it('puts every token at 4.5:1 or more on the editor background, on every base', () => {
    for (const base of BASES) {
      const { colors } = deriveSeedTheme({ ...SEED, base });
      for (const rule of deriveMonacoRules(colors)) {
        expect({
          base,
          token: rule.token,
          ratio: contrastRatio(`#${rule.foreground}`, colors.background as string)
        }).toMatchObject({ ratio: expect.any(Number) });
        expect(contrastRatio(`#${rule.foreground}`, colors.background as string)).toBeGreaterThan(
          4.5
        );
      }
    }
  });
});

describe('buildThemeFromSeed', () => {
  it('returns an id-LESS custom theme named for a draft', () => {
    const theme = buildThemeFromSeed(SEED, INHERIT);

    // The id is a persisted primary key. `makeNewThemeId` in the controller is its only source.
    expect('id' in theme).toBe(false);
    expect(theme.name).toBe('My Theme');
    expect(theme.isBuiltIn).toBe(false);
  });

  it('keeps the seed as the palette, with the surfaces it left empty filled in', () => {
    const theme = buildThemeFromSeed({ ...SEED, style: 'mono' }, INHERIT);
    const surface = resolveSeedSurface({ ...SEED, style: 'mono' });

    // The palette rides along so Regenerate from Palette can re-derive from the same seed.
    expect(theme.palette).toEqual({
      brand: SEED.brand,
      background: surface.background,
      foreground: surface.foreground,
      style: 'mono'
    });
  });

  it('keeps a hand-picked surface exactly as picked when it is readable', () => {
    const theme = buildThemeFromSeed(
      { ...SEED, background: '#101820', foreground: '#fafafa' },
      INHERIT
    );

    expect(theme.palette?.background).toBe('#101820');
    expect(theme.palette?.foreground).toBe('#fafafa');
  });

  it('derives the colours from the palette', () => {
    const theme = buildThemeFromSeed(SEED, INHERIT);

    expect(theme.colors.primary).toBeTruthy();
    expect(theme.colors.background).toBe(theme.palette?.background);
    expect(theme.colors.foreground).toBe(theme.palette?.foreground);
    // A different style produces a different theme from the same brand.
    const mono = buildThemeFromSeed({ ...SEED, style: 'mono' }, INHERIT);
    expect(mono.colors).not.toEqual(theme.colors);
  });

  it('matches the Monaco base to the background, and paints the editor surfaces', () => {
    const dark = buildThemeFromSeed(SEED, INHERIT);
    expect(dark.monaco.custom?.base).toBe('vs-dark');
    expect(dark.monaco.custom?.colors?.['editor.background']).toBe(dark.palette?.background);
    expect(dark.monaco.custom?.colors?.['editor.foreground']).toBe(dark.palette?.foreground);
    // The current line is `registerMonacoTheme`'s to derive. `backgroundSecondary` is the tab
    // toolbar's ground, and a band in that colour read as more toolbar.
    expect(dark.monaco.custom?.colors).not.toHaveProperty('editor.lineHighlightBackground');
    expect(dark.monaco.custom?.rules?.length).toBe(15);

    const light = buildThemeFromSeed({ ...SEED, base: 'light' }, INHERIT);
    expect(light.monaco.custom?.base).toBe('vs');
    expect(light.monaco.custom?.colors?.['editor.background']).toBe(light.palette?.background);
  });

  /*
   * The bug this replaced: the base came from the form's Dark/Light toggle while the palette
   * read the background, so a white background picked under Dark put vs-dark's light tokens on
   * a white editor.
   */
  it('reads light or dark off the background, not off the base', () => {
    const theme = buildThemeFromSeed({ ...SEED, base: 'dark', background: '#ffffff' }, INHERIT);
    expect(theme.monaco.custom?.base).toBe('vs');
  });

  it('inherits the type of the theme in use, by value', () => {
    const theme = buildThemeFromSeed(SEED, INHERIT);

    expect(theme.fonts).toEqual(INHERIT.fonts);
    // Copied, not shared: the caller keeps rendering from its own object.
    expect(theme.fonts).not.toBe(INHERIT.fonts);
    expect(theme.monaco.custom?.font).toEqual({ family: 'Consolas', size: 13 });
    // The editor's own colours come from the SEED, never from the inherited theme.
    expect(theme.monaco.source).toBe('custom');
  });

  it('is pure: the same seed builds the same theme', () => {
    expect(buildThemeFromSeed(SEED, INHERIT)).toEqual(buildThemeFromSeed({ ...SEED }, INHERIT));
  });
});

describe('surpriseSeed', () => {
  /** A fixed sequence, so the test names the seed it gets. */
  const sequence = (values: number[]) => {
    let i = 0;
    return () => values[i++ % values.length] as number;
  };

  it('keeps the base and high contrast, and clears the hand-picked colours', () => {
    const current: ThemeSeed = {
      ...SEED,
      base: 'black',
      highContrast: true,
      background: '#101010',
      foreground: '#eeeeee',
      accent: '#ff0000'
    };
    const next = surpriseSeed(current, sequence([0.5, 0.2, 0.9, 0.1, 0.4, 0.7, 0.3]));
    expect(next.base).toBe('black');
    expect(next.highContrast).toBe(true);
    expect([next.background, next.foreground, next.accent]).toEqual(['', '', '']);
  });

  it('draws a clear, mid-light brand', () => {
    for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
      const hsl = colorToHsl(surpriseSeed(SEED, () => r).brand);
      expect(hsl?.s).toBeGreaterThanOrEqual(50);
      expect(hsl?.l).toBeGreaterThanOrEqual(40);
      expect(hsl?.l).toBeLessThanOrEqual(65);
    }
  });

  it('picks a style, a harmony and a temperature from their own sets', () => {
    const next = surpriseSeed(SEED, () => 0.999);
    expect(next.style).toBe('mono');
    expect(next.harmony).toBe('triadic');
    expect(next.temperature).toBe('neutral');
  });
});

describe('BRAND_SWATCHES', () => {
  it('starts with the product brand and holds ten distinct colours', () => {
    expect(BRAND_SWATCHES[0]).toBe('#2cba7a');
    expect(new Set(BRAND_SWATCHES).size).toBe(10);
  });
});
