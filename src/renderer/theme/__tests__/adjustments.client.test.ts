/**
 * The global adjustments transform. Pure math, no controller: the compounding guard and the
 * gesture boundaries live in `themeEditorPanel.controller.client.test.ts`; this file owns the claims
 * about what one application of the transform does to one theme.
 *
 * The contrast-preservation cases follow the lesson of
 * `.wiki/pitfalls/a-hue-offset-cannot-know-the-hue-it-landed-on.md`: a single seed hue is
 * precisely what would miss a rotation that only fails in one quadrant, so the sweep runs one
 * brand per quadrant.
 */
import {
  applyThemeAdjustments,
  hasAdjustments,
  type ThemeAdjustments,
  textContrastWarning,
  ZERO_ADJUSTMENTS
} from '@renderer/theme/adjustments';
import { colorToHsl, compositeOver } from '@renderer/theme/colorMath';
import { contrastRatio } from '@renderer/theme/colors';
import { deriveSeedTheme } from '@renderer/theme/generate';
import { validateTheme } from '@renderer/theme/resolver';
import type { ThemeConfig } from '@renderer/theme/types';
import { describe, expect, it } from 'vitest';

const adj = (patch: Partial<ThemeAdjustments>): ThemeAdjustments => ({
  ...ZERO_ADJUSTMENTS,
  ...patch
});

const THEME: ThemeConfig = {
  id: 'test-theme',
  name: 'Test Theme',
  isBuiltIn: false,
  version: 2,
  palette: { brand: '#2cba7a', background: '#18181c', foreground: '#e1e4e8' },
  colors: {
    primary: '#2cba7a',
    secondary: '#259d67',
    background: '#18181c',
    foreground: '#e1e4e8',
    backgroundSecondary: '#1f1f24',
    error: '#e45858',
    selection: '#2a354880',
    hover: 'rgba(44, 186, 122, 0.15)',
    mongoTypes: {
      string: '#31aa82',
      number: '#4a9fd8',
      null: { ref: '$root.foregroundTertiary', opacity: 60 }
    },
    chartColors: ['#2cba7a', '#d85858', '#584ad8'],
    sections: {
      resultViewer: { jsonKeyColor: '#b6a7e2' },
      indexes: { sparseBadgeText: '#8fd8b8', sparseBadgeBackground: '#1d2a24' }
    }
  },
  fonts: {
    family: 'Inter',
    sizes: { xs: '10px', sm: '12px', base: '14px', lg: '16px', xl: '18px' }
  },
  monaco: {
    source: 'custom',
    custom: {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'keyword', foreground: '47C588' },
        { token: 'string', foreground: '31AA82', background: '18181C' }
      ],
      colors: { 'editor.background': '#18181c', 'editor.foreground': '#e1e4e8' }
    }
  }
};

describe('hasAdjustments', () => {
  it('is false at zero and true for any non-zero slider', () => {
    expect(hasAdjustments(ZERO_ADJUSTMENTS)).toBe(false);
    expect(hasAdjustments(adj({ hue: 1 }))).toBe(true);
    expect(hasAdjustments(adj({ saturation: -1 }))).toBe(true);
    expect(hasAdjustments(adj({ lightness: 1 }))).toBe(true);
    expect(hasAdjustments(adj({ contrast: -1 }))).toBe(true);
  });
});

describe('applyThemeAdjustments — identity and structure', () => {
  it('returns the SAME object at all-zero, so no-adjustment renders are free', () => {
    expect(applyThemeAdjustments(THEME, ZERO_ADJUSTMENTS)).toBe(THEME);
  });

  it('does not mutate the input theme', () => {
    const snapshot = JSON.parse(JSON.stringify(THEME));
    applyThemeAdjustments(THEME, adj({ hue: 90, saturation: -30, lightness: 5, contrast: 10 }));
    expect(THEME).toEqual(snapshot);
  });

  it('leaves identity, fonts and non-colour fields untouched', () => {
    const out = applyThemeAdjustments(THEME, adj({ hue: 45 }));
    expect(out.id).toBe(THEME.id);
    expect(out.name).toBe(THEME.name);
    expect(out.fonts).toBe(THEME.fonts);
    expect(out.monaco.source).toBe('custom');
  });
});

describe('applyThemeAdjustments — what the walk reaches', () => {
  const rotated = applyThemeAdjustments(THEME, adj({ hue: 120 }));

  it('rotates the plain colour tokens', () => {
    expect(rotated.colors.primary).not.toBe(THEME.colors.primary);
    const before = colorToHsl(THEME.colors.primary as string);
    const after = colorToHsl(rotated.colors.primary as string);
    // 120 degrees, modulo the wheel; hslToHex rounding gives it a small tolerance.
    const shift = (((after?.h ?? 0) - (before?.h ?? 0) + 360) % 360) - 120;
    expect(Math.abs(shift)).toBeLessThanOrEqual(2);
  });

  it('rotates mongo types, chart colours and section colours', () => {
    expect(rotated.colors.mongoTypes?.string).not.toBe(THEME.colors.mongoTypes?.string);
    expect(rotated.colors.chartColors?.[1]).not.toBe(THEME.colors.chartColors?.[1]);
    expect(rotated.colors.sections?.resultViewer?.jsonKeyColor).not.toBe(
      THEME.colors.sections?.resultViewer?.jsonKeyColor
    );
    expect(rotated.colors.sections?.indexes?.sparseBadgeText).not.toBe(
      THEME.colors.sections?.indexes?.sparseBadgeText
    );
  });

  it('rotates the palette seed, so unset keys derive from the rotated world', () => {
    // The resolver fills every UNSET key from `palette`; an untransformed seed would leak
    // the old hue through any key the theme does not write.
    expect(rotated.palette?.brand).not.toBe(THEME.palette?.brand);
  });

  it('leaves the palette word entries alone, and rotates a hand-picked accent', () => {
    const withOptions: ThemeConfig = {
      ...THEME,
      palette: {
        ...(THEME.palette as NonNullable<ThemeConfig['palette']>),
        style: 'tonal',
        harmony: 'triadic',
        temperature: 'warm',
        highContrast: true,
        accent: '#ff66cc'
      }
    };
    const out = applyThemeAdjustments(withOptions, adj({ hue: 90 }));
    expect(out.palette).toMatchObject({
      style: 'tonal',
      harmony: 'triadic',
      temperature: 'warm',
      highContrast: true
    });
    expect(out.palette?.accent).not.toBe('#ff66cc');
  });

  it('rotates monaco custom colours, and rules in their hash-less form', () => {
    expect(rotated.monaco.custom?.colors?.['editor.background']).not.toBe('#18181c');
    const keyword = rotated.monaco.custom?.rules?.[0]?.foreground as string;
    expect(keyword).not.toBe('47C588');
    // The form is the contract: Monaco rule values carry no '#'.
    expect(keyword.startsWith('#')).toBe(false);
    expect(keyword).toMatch(/^[0-9a-f]{6}$/i);
  });

  it('passes ref objects through untouched — they re-resolve against transformed targets', () => {
    expect(rotated.colors.mongoTypes?.null).toBe(THEME.colors.mongoTypes?.null);
  });

  it('preserves alpha through #rrggbbaa and rgba() forms', () => {
    const out = applyThemeAdjustments(THEME, adj({ hue: 90 }));
    // '#2a354880' carries 0x80 ≈ 0.502; the transform re-emits an 8-digit hex.
    expect(out.colors.selection).toMatch(/^#[0-9a-f]{8}$/i);
    expect((out.colors.selection as string).slice(7)).toBe('80');
    // rgba( … 0.15) survives as an alpha channel too.
    expect(out.colors.hover).toMatch(/^#[0-9a-f]{8}$/i);
  });

  it('returns unparseable values unchanged', () => {
    const theme: ThemeConfig = {
      ...THEME,
      colors: { ...THEME.colors, accent: 'var(--anything)' }
    };
    const out = applyThemeAdjustments(theme, adj({ hue: 90 }));
    expect(out.colors.accent).toBe('var(--anything)');
  });
});

describe('applyThemeAdjustments — the slider semantics', () => {
  it('saturation -100 is grayscale', () => {
    const out = applyThemeAdjustments(THEME, adj({ saturation: -100 }));
    const hsl = colorToHsl(out.colors.primary as string);
    expect(hsl?.s ?? 99).toBeLessThanOrEqual(1);
  });

  it('lightness shifts every colour, background included', () => {
    const out = applyThemeAdjustments(THEME, adj({ lightness: 20 }));
    const before = colorToHsl(THEME.colors.background as string);
    const after = colorToHsl(out.colors.background as string);
    expect((after?.l ?? 0) - (before?.l ?? 0)).toBeCloseTo(20, 0);
  });

  it('contrast spreads lightness around the background and leaves the background alone', () => {
    const out = applyThemeAdjustments(THEME, adj({ contrast: 40 }));
    const bgBefore = colorToHsl(THEME.colors.background as string);
    const bgAfter = colorToHsl(out.colors.background as string);
    // The background is its own anchor: distance zero, so the term cannot move it.
    expect(bgAfter?.l).toBeCloseTo(bgBefore?.l ?? 0, 0);

    const fgBefore = colorToHsl(THEME.colors.foreground as string);
    const fgAfter = colorToHsl(out.colors.foreground as string);
    // The foreground moves AWAY from the background's lightness.
    expect((fgAfter?.l ?? 0) - (bgAfter?.l ?? 0)).toBeGreaterThan(
      (fgBefore?.l ?? 0) - (bgBefore?.l ?? 0)
    );
  });
});

describe('applyThemeAdjustments — the contrast guarantee for hue and saturation', () => {
  /**
   * One brand per perceptual quadrant, per the pitfall page: the old offset table passed for a
   * red brand and failed for a green one, so a single-seed case proves nothing.
   */
  const brands = ['#e45858', '#2cba7a', '#4a9fd8', '#d8d84a'];
  const rotations = [-120, -90, 60, 90, 180];

  it('keeps every ink token at (or above) the contrast it had, at 4 hues x 5 rotations', () => {
    for (const brand of brands) {
      const theme: ThemeConfig = {
        ...THEME,
        colors: { ...THEME.colors, primary: brand }
      };
      const surfacesBefore = [
        theme.colors.background as string,
        theme.colors.backgroundSecondary as string
      ];
      for (const hue of rotations) {
        const out = applyThemeAdjustments(theme, adj({ hue }));
        const surfacesAfter = [
          out.colors.background as string,
          out.colors.backgroundSecondary as string
        ];
        for (const key of ['primary', 'secondary', 'foreground', 'error'] as const) {
          const before = Math.min(
            ...surfacesBefore.map((s) => contrastRatio(theme.colors[key] as string, s))
          );
          const after = Math.min(
            ...surfacesAfter.map((s) => contrastRatio(out.colors[key] as string, s))
          );
          // The fit walks lightness in 0.5 steps, so allow the rounding it costs.
          expect(after).toBeGreaterThanOrEqual(before - 0.15);
        }
      }
    }
  });

  it('keeps the chart series at their floor through a rotation', () => {
    const out = applyThemeAdjustments(THEME, adj({ hue: 150 }));
    const surfaces = [out.colors.background as string, out.colors.backgroundSecondary as string];
    out.colors.chartColors?.forEach((series, i) => {
      const before = Math.min(
        ...surfaces.map((s) => contrastRatio(THEME.colors.chartColors?.[i] as string, s))
      );
      const after = Math.min(...surfaces.map((s) => contrastRatio(series, s)));
      expect(after).toBeGreaterThanOrEqual(Math.min(before, 3) - 0.15);
    });
  });

  it('does not re-fit under the lightness and contrast sliders', () => {
    // Those sliders are explicit requests to move lightness; the editor warns instead.
    const crushed = applyThemeAdjustments(THEME, adj({ contrast: -50 }));
    const ratio = contrastRatio(
      crushed.colors.foreground as string,
      crushed.colors.background as string
    );
    expect(ratio).toBeLessThan(
      contrastRatio(THEME.colors.foreground as string, THEME.colors.background as string)
    );
  });
});

describe('applyThemeAdjustments — the refit reaches everything a person reads', () => {
  it('holds the JSON syntax tokens through a half turn', () => {
    // The refit protects the section colours too, not only the root ink: without that, a +180 turn
    // on the generated seed sinks the JSON key from 8.36:1 to 2.79:1 while `textContrastWarning`
    // stays silent.
    const out = applyThemeAdjustments(THEME, adj({ hue: 180 }));
    const surfaces = [out.colors.background as string, out.colors.backgroundSecondary as string];
    const viewer = out.colors.sections?.resultViewer as Record<string, string>;
    const originalViewer = THEME.colors.sections?.resultViewer as Record<string, string>;
    for (const token of ['jsonKeyColor'] as const) {
      const before = Math.min(
        ...['#18181c', '#1f1f24'].map((ground) => contrastRatio(originalViewer[token]!, ground))
      );
      const after = Math.min(...surfaces.map((ground) => contrastRatio(viewer[token]!, ground)));
      expect(after).toBeGreaterThanOrEqual(before - 0.15);
    }
  });

  it('holds badge text against its OWN rotated fill', () => {
    const out = applyThemeAdjustments(THEME, adj({ hue: 180 }));
    const indexes = out.colors.sections?.indexes as Record<string, string>;
    const originalIndexes = THEME.colors.sections?.indexes as Record<string, string>;
    const before = contrastRatio(
      originalIndexes['sparseBadgeText']!,
      originalIndexes['sparseBadgeBackground']!
    );
    const after = contrastRatio(indexes['sparseBadgeText']!, indexes['sparseBadgeBackground']!);
    expect(after).toBeGreaterThanOrEqual(before - 0.15);
  });

  it('holds unique-index badge text against its translucent fill as the eye sees it', () => {
    // `uniqueBadgeBackground` is the brand at 15% alpha. The refit measured the text against
    // the raw fill, which `contrastRatio` reads as opaque, so it never ran and the text fell
    // to 2.21:1 after a turn. The ground is the fill composited over the background.
    const seen = (indexes: Record<string, string>, background: string) =>
      contrastRatio(
        indexes['uniqueBadgeText']!,
        compositeOver(indexes['uniqueBadgeBackground']!, 0.15, background)
      );
    let checked = 0;
    for (const brand of ['#2cba7a', '#e0457b', '#3b82f6', '#eab308']) {
      for (const base of ['dark', 'light'] as const) {
        const { colors } = deriveSeedTheme({
          brand,
          base,
          style: 'balanced',
          harmony: 'auto',
          temperature: 'brand',
          highContrast: false,
          background: '',
          foreground: '',
          accent: ''
        });
        const theme = { ...THEME, colors: colors as ThemeConfig['colors'] };
        const before = seen(
          theme.colors.sections?.indexes as Record<string, string>,
          theme.colors.background as string
        );
        for (const hue of [60, 120, 180, 240, 300]) {
          const out = applyThemeAdjustments(theme, adj({ hue }));
          const after = seen(
            out.colors.sections?.indexes as Record<string, string>,
            out.colors.background as string
          );
          expect(after).toBeGreaterThanOrEqual(Math.min(before, 4.5) - 0.15);
          checked++;
        }
      }
    }
    expect(checked).toBe(40);
  });

  /*
   * The ground the eye sees, by hand: each ENCODED sRGB channel mixed by alpha, then rounded,
   * with luminance taken only after. Mixing in linear light would make white at 50% over black
   * #bcbcbc; the browser and `compositeOver` give #808080. The oracle pins that order.
   */
  const composite = (top: string, alpha: number, ground: string): string => {
    const ch = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
    const mix = (i: number) =>
      Math.round(alpha * ch(top, i) + (1 - alpha) * ch(ground, i))
        .toString(16)
        .padStart(2, '0');
    return `#${mix(0)}${mix(1)}${mix(2)}`;
  };

  it('composites a badge fill in encoded sRGB, as the oracle does', () => {
    expect(compositeOver('#ffffff', 0.5, '#000000')).toBe(composite('#ffffff', 0.5, '#000000'));
    expect(composite('#ffffff', 0.5, '#000000')).toBe('#808080');
    expect(compositeOver('#2cba7a', 0.15, '#18181c')).toBe(composite('#2cba7a', 0.15, '#18181c'));
  });

  /** A theme whose unique badge fill has the given alpha, over THEME's background. */
  const withUniqueFill = (alphaHex: string): ThemeConfig => ({
    ...THEME,
    colors: {
      ...THEME.colors,
      sections: {
        ...THEME.colors.sections,
        indexes: {
          ...THEME.colors.sections?.indexes,
          uniqueBadgeBackground: `#2cba7a${alphaHex}`,
          // 5.71:1 on the background. Fitted against the raw fill, a half turn leaves 3.78:1.
          uniqueBadgeText: '#5aa080'
        }
      }
    } as ThemeConfig['colors']
  });

  it('at alpha 0 fits the badge text against the background, which is all the eye sees', () => {
    const theme = withUniqueFill('00');
    const before = contrastRatio('#5aa080', '#18181c');
    const out = applyThemeAdjustments(theme, adj({ hue: 180 }));
    const indexes = out.colors.sections?.indexes as Record<string, string>;
    const after = contrastRatio(indexes['uniqueBadgeText']!, out.colors.background as string);
    expect(after).toBeGreaterThanOrEqual(Math.min(before, 4.5) - 0.15);
  });

  it('at alpha 1 fits the badge text against the fill itself', () => {
    const theme = withUniqueFill('ff');
    const before = contrastRatio('#5aa080', '#2cba7a');
    const out = applyThemeAdjustments(theme, adj({ hue: 180 }));
    const indexes = out.colors.sections?.indexes as Record<string, string>;
    const fill = indexes['uniqueBadgeBackground']!.slice(0, 7);
    const after = contrastRatio(indexes['uniqueBadgeText']!, fill);
    expect(after).toBeGreaterThanOrEqual(before - 0.15);
  });

  it('holds custom Monaco rule foregrounds against the rotated editor background', () => {
    const out = applyThemeAdjustments(THEME, adj({ hue: 180 }));
    const bg = out.monaco.custom?.colors?.['editor.background'] as string;
    const originalBg = THEME.monaco.custom?.colors?.['editor.background'] as string;
    const rules = out.monaco.custom?.rules ?? [];
    const originalRules = THEME.monaco.custom?.rules ?? [];
    expect(rules.length).toBeGreaterThan(0);
    for (const [i, rule] of rules.entries()) {
      const originalFg = originalRules[i]?.foreground;
      if (!rule.foreground || !originalFg) continue;
      // Still hash-less: the form is Monaco's contract.
      expect(rule.foreground).toMatch(/^[0-9a-f]{6}$/i);
      const before = contrastRatio(`#${originalFg}`, originalBg);
      const after = contrastRatio(`#${rule.foreground}`, bg);
      expect(after).toBeGreaterThanOrEqual(before - 0.15);
    }
  });

  it("the refit keeps an ink token's alpha instead of returning it opaque", () => {
    // `fitToContrast` emits opaque hex; a semi-transparent primary went in at 50% and came out
    // solid white after a half turn.
    const theme: ThemeConfig = {
      ...THEME,
      colors: { ...THEME.colors, primary: '#ffff0080' }
    };
    const out = applyThemeAdjustments(theme, adj({ hue: 180 }));
    expect(out.colors.primary).toMatch(/^#[0-9a-f]{8}$/i);
    expect((out.colors.primary as string).slice(7).toLowerCase()).toBe('80');
  });
});

describe('textContrastWarning', () => {
  it('is null for a compliant theme', () => {
    expect(textContrastWarning(THEME)).toBeNull();
  });

  it('names the worst failing pair with its measured ratio', () => {
    const dim: ThemeConfig = {
      ...THEME,
      colors: { ...THEME.colors, foreground: '#4a4a52', foregroundSecondary: '#3a3a40' }
    };
    const warning = textContrastWarning(dim);
    expect(warning).not.toBeNull();
    expect(warning?.ratio).toBeLessThan(4.5);
    expect(typeof warning?.label).toBe('string');
  });
});

describe('applyThemeAdjustments — import round-trip', () => {
  it('an adjusted theme survives validateTheme without losing its colours', () => {
    // Baked adjustments are ordinary colours, so export -> import must round-trip. This is
    // the claim behind the "baked on save" decision: no field for `validateTheme` to strip.
    const out = applyThemeAdjustments(THEME, adj({ hue: 60, saturation: 20 }));
    const revalidated = validateTheme(JSON.parse(JSON.stringify(out)));
    expect(revalidated.colors.primary).toBe(out.colors.primary);
    expect(revalidated.colors.mongoTypes).toEqual(out.colors.mongoTypes);
    expect(revalidated.colors.chartColors).toEqual(out.colors.chartColors);
  });
});
